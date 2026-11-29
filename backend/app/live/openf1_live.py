"""실제 라이브: OpenF1 실시간 데이터 → 학습과 같은 파이프라인(extract_candidates) → 라이브 API

흐름 (백그라운드 스레드 하나)
  1. 원본 수집: 간격·순위는 몇 초마다 새로 들어온 것만, 랩·스틴트·피트·레이스 컨트롤은 30초마다 전체
  2. 후보 계산: 지금까지 모은 원본으로 extract_candidates 를 다시 돌린다
     (학습 데이터를 만든 코드와 같은 코드라 특징값 계산 방식이 같다)
  3. 결과 보관: /api/live/observations 와 예측 API 가 이 결과를 읽는다

데이터 소스
  - OpenF1Source: 실제 경기 (유료 실시간 계정 필요, 환경변수 OPENF1_USERNAME / OPENF1_PASSWORD)
  - FileReplaySource: 내려받은 과거 경기 원본을 시계에 맞춰 조금씩 공개 (실시간 파이프라인 테스트용)
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pandas as pd

from functools import lru_cache

from app.pipeline import extract as _extract
from app.pipeline.extract import extract_candidates


# extract.timestamp 는 pd.to_datetime 으로 문자열을 하나씩 해석해서 느리다 (경기 전체 약 14초).
# 같은 값(UTC Timestamp)을 돌려주는 빠른 해석기로 바꿔 둔다 (약 1초). 학습 파이프라인 동작은 그대로다.
@lru_cache(maxsize=400000)
def _fast_timestamp(value):
    ts = pd.Timestamp(value)
    return ts.tz_localize("UTC") if ts.tzinfo is None else ts.tz_convert("UTC")


_extract.timestamp = _fast_timestamp

logger = logging.getLogger(__name__)

BASE_URL = "https://api.openf1.org/v1"
ENDPOINTS = ("drivers", "intervals", "position", "laps", "stints", "pit", "race_control", "overtakes")
# 요청 수: 5초마다 2개(분당 24) + 30초마다 6개(분당 12) = 분당 약 36회 < 제한 60회
FAST = ("intervals", "position")              # 자주, 새로 들어온 것만
SLOW = ("drivers", "laps", "stints", "pit", "race_control", "overtakes")  # 가끔, 전체


def _parse(value: str) -> datetime:
    return pd.Timestamp(value).tz_convert("UTC").to_pydatetime() if pd.Timestamp(value).tzinfo \
        else pd.Timestamp(value).tz_localize("UTC").to_pydatetime()


class OpenF1Source:
    """OpenF1 REST 실시간 수집 (인증 토큰은 1시간마다 새로 받는다)."""

    def __init__(self, username: str, password: str, session_key: int | None):
        self.username, self.password = username, password
        self.session_key = session_key
        self.token: str | None = None
        self.token_expires = 0.0
        self.meta: dict = {}

    def _auth(self) -> dict:
        if not self.username:
            return {}  # 계정이 없으면 무료(과거 데이터)로만 동작
        if self.token is None or time.time() > self.token_expires - 120:
            body = urlencode({"username": self.username, "password": self.password}).encode()
            req = Request("https://api.openf1.org/token", data=body,
                          headers={"Content-Type": "application/x-www-form-urlencoded"})
            with urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode())
            self.token = data["access_token"]
            self.token_expires = time.time() + float(data.get("expires_in", 3600))
            logger.info("OpenF1 토큰 갱신")
        return {"Authorization": f"Bearer {self.token}"}

    def _get(self, endpoint: str, query: str) -> list:
        req = Request(f"{BASE_URL}/{endpoint}?{query}", headers=self._auth())
        try:
            with urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode())
        except HTTPError as exc:
            if exc.code == 404:
                return []  # OpenF1 은 결과가 없으면 404 를 준다 (경기 시작 전, 새 데이터 없음)
            raise
        if not isinstance(data, list):
            raise ValueError(f"{endpoint}: 예상과 다른 응답 {str(data)[:200]}")
        return data

    def resolve_session(self) -> int:
        if self.session_key:
            rows = self._get("sessions", f"session_key={self.session_key}")
        else:
            rows = self._get("sessions", "meeting_key=latest&session_name=Race")
        if not rows:
            raise ValueError("레이스 세션을 찾지 못했습니다.")
        s = rows[-1]
        self.session_key = int(s["session_key"])
        self.meta = {
            "race_name": f"{str(s.get('date_start', ''))[:4]} {s.get('country_name', '')} GP".strip(),
            "date_start": s.get("date_start"),
        }
        return self.session_key

    def fetch(self, endpoint: str, since: datetime | None) -> list:
        q = f"session_key={self.session_key}"
        if since is not None and endpoint in FAST:
            # 새로 들어온 것만 (OpenF1 형식: date>2026-11-29T16:05:00.000000, UTC)
            q += "&date>" + quote(since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f"))
        time.sleep(0.25)  # 초당 요청 제한 여유
        return self._get(endpoint, q)


class FileReplaySource:
    """내려받은 과거 경기 원본을 서버 시계에 맞춰 조금씩 공개한다 (실시간 파이프라인 테스트용)."""

    def __init__(self, folder: Path, from_lap: int = 1, speed: float = 1.0):
        self.data = {e: json.loads((folder / f"{e}.json").read_text(encoding="utf-8-sig")) for e in ENDPOINTS}
        self.session_key = int(self.data["drivers"][0]["session_key"])
        starts = sorted(_parse(r["date_start"]) for r in self.data["laps"]
                        if r.get("date_start") and int(r["lap_number"]) == from_lap)
        self.clock_start = starts[0] if starts else min(_parse(r["date"]) for r in self.data["intervals"])
        self.real_start = time.time()
        self.speed = speed
        self.meta = {"race_name": f"테스트 재생 {self.session_key}", "date_start": None}

    def resolve_session(self) -> int:
        return self.session_key

    def now(self) -> datetime:
        return self.clock_start + timedelta(seconds=(time.time() - self.real_start) * self.speed)

    def fetch(self, endpoint: str, since: datetime | None) -> list:
        now = self.now()
        rows = self.data[endpoint]
        if endpoint in ("drivers",):
            return rows
        if endpoint == "laps":
            out = []
            for r in rows:
                if r.get("date_start") and _parse(r["date_start"]) <= now:
                    r = dict(r)
                    dur = r.get("lap_duration")
                    if dur and _parse(r["date_start"]) + timedelta(seconds=float(dur)) > now:
                        r["lap_duration"] = None  # 아직 끝나지 않은 랩
                    out.append(r)
            return out
        if endpoint == "stints":
            return rows  # 스틴트는 랩 번호 기준이라 그대로 (미래 스틴트는 lap 조건으로 걸러짐)
        key = "date"
        out = [r for r in rows if r.get(key) and _parse(r[key]) <= now
               and (since is None or endpoint not in FAST or _parse(r[key]) > since)]
        if endpoint == "pit":
            out += [r for r in rows if not r.get(key)]
        return out


class LiveStore:
    """수집 → 후보 계산을 반복하고 최신 결과를 보관한다."""

    def __init__(self, source, fast_seconds: float = 5.0, slow_seconds: float = 30.0, compute_seconds: float = 10.0):
        self.source = source
        self.fast_seconds, self.slow_seconds, self.compute_seconds = fast_seconds, slow_seconds, compute_seconds
        self.raw = {e: [] for e in ENDPOINTS}
        self.seen = {e: set() for e in FAST}
        self.last_fast: datetime | None = None
        self.candidates: pd.DataFrame | None = None
        self.updated_at: float | None = None
        self.error: str | None = None
        self.compute_ms: float | None = None
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True, name="openf1-live")

    def start(self):
        self.thread.start()

    def _merge_fast(self, endpoint: str, rows: list):
        for r in rows:
            k = (r.get("driver_number"), r.get("date"))
            if k in self.seen[endpoint]:
                continue
            self.seen[endpoint].add(k)
            self.raw[endpoint].append(r)

    def _run(self):
        next_slow = next_compute = 0.0
        while not self.stop.is_set():
            try:
                if self.source.session_key is None or not self.raw["drivers"]:
                    self.source.resolve_session()
                now = time.time()
                for e in FAST:
                    rows = self.source.fetch(e, self.last_fast)
                    self._merge_fast(e, rows)
                dates = [r["date"] for r in self.raw["intervals"][-200:] if r.get("date")]
                if dates:
                    self.last_fast = max(_parse(d) for d in dates) - timedelta(seconds=30)
                if now >= next_slow:
                    for e in SLOW:
                        self.raw[e] = self.source.fetch(e, None)
                    next_slow = now + self.slow_seconds
                if now >= next_compute and self.raw["intervals"] and self.raw["laps"]:
                    self._compute()
                    next_compute = now + self.compute_seconds
                self.error = None
            except HTTPError as exc:
                logger.warning("OpenF1 HTTP %s", exc.code)
                self.error = f"OpenF1 HTTP {exc.code}"
                if exc.code == 401:
                    if hasattr(self.source, "token"):
                        self.source.token = None  # 토큰 만료 → 다음 주기에 새로 받기
                if exc.code == 429:
                    # 요청 제한 (초당 6회, 분당 60회) 초과 → 1분 쉬었다가 다시
                    self.stop.wait(60)
                    continue
            except Exception as exc:  # 네트워크·데이터 오류가 나도 다음 주기에 다시 시도
                logger.exception("live loop error")
                self.error = str(exc)[:300]
            self.stop.wait(self.fast_seconds)

    def _compute(self):
        t0 = time.time()
        data = {e: list(self.raw[e]) for e in ENDPOINTS}
        try:
            df, _, _ = extract_candidates(data)
        except ValueError as exc:
            if "후보가 없습니다" in str(exc):  # 경기 시작 직후
                return
            raise
        df["prediction_time"] = pd.to_datetime(df["prediction_time"], utc=True)
        with self.lock:
            self.candidates = df.sort_values(["prediction_time"]).reset_index(drop=True)
            self.updated_at = time.time()
        self.compute_ms = (time.time() - t0) * 1000
        logger.info("live candidates %d rows in %.0f ms", len(df), self.compute_ms)

    def snapshot(self) -> pd.DataFrame | None:
        with self.lock:
            return self.candidates

    def status(self) -> dict:
        df = self.snapshot()
        laps = [int(r["lap_number"]) for r in self.raw["laps"] if r.get("lap_number") is not None]
        return {
            "session_key": self.source.session_key,
            "race_name": self.source.meta.get("race_name"),
            "rows": 0 if df is None else len(df),
            "raw_intervals": len(self.raw["intervals"]),
            "max_lap": max(laps) if laps else None,
            "updated_at": None if self.updated_at is None else datetime.fromtimestamp(self.updated_at, timezone.utc).isoformat(),
            "compute_ms": self.compute_ms,
            "error": self.error,
        }


# 서버 전체에서 하나만 쓰는 실시간 저장소 (LIVE_SOURCE 가 openf1 / file 일 때만 만들어진다)
STORE: LiveStore | None = None


def start_store(settings) -> LiveStore | None:
    global STORE
    if settings.LIVE_SOURCE == "openf1":
        source = OpenF1Source(settings.OPENF1_USERNAME, settings.OPENF1_PASSWORD, settings.LIVE_SESSION_KEY or None)
    elif settings.LIVE_SOURCE == "file":
        folder = Path(settings.LIVE_FILE_DIR)
        if not folder.is_absolute():
            folder = Path(__file__).resolve().parents[2] / folder
        source = FileReplaySource(folder, settings.LIVE_FILE_FROM_LAP, settings.LIVE_FILE_SPEED)
    else:
        return None
    STORE = LiveStore(source, settings.LIVE_FAST_SECONDS, settings.LIVE_SLOW_SECONDS, settings.LIVE_COMPUTE_SECONDS)
    STORE.start()
    logger.info("live store started: %s", settings.LIVE_SOURCE)
    return STORE


def live_candidates(session_key: int) -> pd.DataFrame | None:
    """예측 API 용: 실시간 경기면 지금까지 계산된 배틀 후보 (battle_id 있는 것만)."""
    if STORE is None or STORE.source.session_key != session_key:
        return None
    df = STORE.snapshot()
    if df is None:
        return None
    return df.loc[df.battle_id.notna()].reset_index(drop=True)
