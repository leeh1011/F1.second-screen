"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import MiniView from "@/components/MiniView";
import AiComment from "@/components/AiComment";
import OtherBattles from "@/components/OtherBattles";
import { trackFor } from "@/lib/tracks";
import Link from "next/link";
import LiveHeader from "@/components/LiveHeader";
import BattleCard from "@/components/BattleCard";
import StandingsTable from "@/components/StandingsTable";
import EventFeed from "@/components/EventFeed";
import ReplayControls, { type ReplaySpeed } from "@/components/ReplayControls";
import TrackMap from "@/components/TrackMap";
import TeamTheme from "@/components/TeamTheme";
import BattleDetail from "@/components/BattleDetail";
import AlertSettings from "@/components/AlertSettings";
import AlertToast from "@/components/AlertToast";
import { computeAlerts } from "@/lib/alerts";
import { requestNotificationPermission, showSystemNotification } from "@/lib/notify";
import {
  ApiError, DEFAULT_RACE, getLiveObservations, getReplay, predictBatch, raceNameOf, startLive,
  type LiveMeta,
} from "@/lib/api";
import LiveBar from "@/components/LiveBar";
import {
  buildRealReplay, estimateLapSeconds, probKey, realDelayMs, withProbabilities, type ApiObservation,
  demoDelayMs, DEMO_LAP_MS,
} from "@/lib/realReplay";
import { seasonOf, teamOfDriver } from "@/lib/teams";
import type { ReplayData } from "@/types";

export default function LivePage({
  searchParams,
}: {
  searchParams: Promise<{ race?: string; mode?: string; view?: string; transparent?: string }>;
}) {
  // 주소의 ?race=... 값 (없으면 기본 경기), ?mode=live 면 실시간 중계(시뮬레이션)
  const { race = DEFAULT_RACE, mode, view: viewMode, transparent } = use(searchParams);
  const isLive = mode === "live";
  const isMiniPage = viewMode === "mini"; // 작은 창 전용 주소 (작은 창 기능이 없는 브라우저용)

  // 작은 창 (항상 위에 뜨는 Picture-in-Picture 창, 크롬·엣지)
  const [pipWin, setPipWin] = useState<Window | null>(null);
  async function openMini() {
    type DocPip = { requestWindow(o: { width: number; height: number }): Promise<Window> };
    const dpip = (window as unknown as { documentPictureInPicture?: DocPip }).documentPictureInPicture;
    if (!dpip) {
      // 지원하지 않는 브라우저: 작은 팝업 창으로 연다 (직접 모서리로 옮겨 두기)
      if (!isLive) {
        alert("작은 창은 크롬·엣지에서 지원돼요. 실시간 중계 화면에서는 다른 브라우저도 작은 팝업 창으로 열 수 있어요.");
        return;
      }
      window.open(`/live?mode=live&view=mini`, "raceiq-mini", "width=360,height=330");
      return;
    }
    const w = await dpip.requestWindow({ width: 360, height: 330 });
    // 지금 페이지의 스타일·글꼴·팀 색을 작은 창에도 그대로 복사
    document.querySelectorAll("link[rel=stylesheet], style").forEach((node) => {
      if (node instanceof HTMLLinkElement) {
        const link = w.document.createElement("link");
        link.rel = "stylesheet";
        link.href = node.href; // 절대 주소
        w.document.head.appendChild(link);
      } else {
        w.document.head.appendChild(node.cloneNode(true));
      }
    });
    w.document.documentElement.className = document.documentElement.className;
    w.document.documentElement.style.cssText = document.documentElement.style.cssText;
    w.document.body.className = "mini-body";
    w.document.title = "RaceIQ";
    w.addEventListener("pagehide", () => setPipWin(null));
    setPipWin(w);
  }
  // 작은 창에서 "원래 화면" 또는 배틀을 누르면: 작은 창을 닫고 원래 화면으로 돌아와 상세를 연다
  function backToFull(battleId?: string) {
    if (isMiniPage) {
      const url = `/live?mode=live`;
      if (window.opener && !window.opener.closed) {
        window.opener.focus();
      } else {
        window.open(url, "_blank");
      }
      return;
    }
    pipWin?.close();
    setPipWin(null);
    window.focus();
    if (battleId) setSelectedId(battleId);
  }

  const [replay, setReplay] = useState<ReplayData | null>(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  // 세컨드 스크린이라 기본은 실제 경기 속도, 발표·시연할 때는 랩당 5초
  const [speed, setSpeed] = useState<ReplaySpeed>("real");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false); // 나머지 배틀 후보 펼치기
  const [missing, setMissing] = useState(false); // 재생할 수 없는 경기
  const [loadError, setLoadError] = useState<string | null>(null);    // 실제 경기 데이터를 못 받음
  const [predictError, setPredictError] = useState<string | null>(null); // 확률 요청 실패

  // 실제 경기: 배틀별 확률을 받아 두는 곳 (키: battle_id|prediction_time, 값: 확률 또는 계산 불가 null)
  const [probs, setProbs] = useState<Map<string, number | null>>(() => new Map());
  const requested = useRef(new Set<string>()); // 이미 요청한 키 (중복 요청 방지)
  const isReal = isLive || race !== "2024-bahrain";

  // 실시간 중계 상태
  const [liveMeta, setLiveMeta] = useState<LiveMeta | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveRun, setLiveRun] = useState(0); // 다시 시작할 때마다 1씩 늘려 폴링을 새로 시작

  // 추월 알림
  const [alertsOn, setAlertsOn] = useState(false);
  const [threshold, setThreshold] = useState(0.75);       // 이 확률 이상이면 알림
  const [permission, setPermission] =
    useState<NotificationPermission | "unsupported">("default");
  const sentKeys = useRef(new Set<string>());             // 이미 보낸 알림 (중복 방지)

  // 데이터 불러오기 (처음 한 번) - 리플레이
  useEffect(() => {
    if (isLive) return;
    async function load() {
      try {
        const data = await getReplay(race);
        if (data) setReplay(data);
        else setMissing(true);
      } catch (err) {
        setLoadError(err instanceof ApiError ? err.message : "데이터를 불러오지 못했어요.");
      }
    }
    load();
  }, [race, isLive]);

  // 실시간 중계: 5초마다 새로 들어온 관측만 받아 쌓아 둔다 (화면 장면은 아래 싱크 효과에서 만든다)
  const liveRows = useRef<ApiObservation[]>([]);
  const liveName = useRef("");
  const liveReceivedAt = useRef(0); // 마지막 응답을 받은 시각 (싱크 기준 시계용)
  const [rowsVersion, setRowsVersion] = useState(0);
  useEffect(() => {
    if (!isLive) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let since: string | null = null;
    let startedAt: string | null = null;
    const seen = new Set<string>(); // 겹쳐 받은 관측 중복 제거
    liveRows.current = [];
    liveName.current = "";

    async function tick() {
      try {
        // 실제 라이브는 관측이 조금 늦게 도착할 수 있어 1분을 겹쳐서 받고 중복을 지운다
        const overlap = since ? new Date(Date.parse(since) - 60_000).toISOString() : null;
        let res = await getLiveObservations(overlap);
        // 누군가 시뮬레이션을 다시 시작했으면 처음부터 다시 받는다
        if (startedAt !== null && res.started_at !== startedAt) {
          liveRows.current = [];
          seen.clear();
          res = await getLiveObservations(null);
        }
        if (cancelled) return;
        startedAt = res.started_at;
        since = res.sim_time;
        for (const r of res.items) {
          const k = `${r.attacker_number}|${r.prediction_time}`;
          if (seen.has(k)) continue;
          seen.add(k);
          liveRows.current.push(r);
        }
        if (!liveName.current) liveName.current = res.race_name || (await raceNameOf(res.race_id));
        liveReceivedAt.current = Date.now();
        setLiveMeta(res);
        setRowsVersion((v) => v + 1);
        setLastUpdate(Date.now());
        setLiveError(null);
      } catch (err) {
        if (!cancelled) setLiveError(err instanceof ApiError ? err.message : "연결 실패");
      }
      if (!cancelled) timer = setTimeout(tick, 5000);
    }
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isLive, liveRun]);

  // 중계 싱크: TV 중계는 데이터보다 늦게 나온다. 지연(초)만큼 늦춘 시각까지의 관측으로 화면을 만든다.
  // 1초마다 기준 시각을 옮기고, 보여 줄 관측 수가 바뀔 때만 장면을 다시 만든다.
  const [delaySec, setDelaySec] = useState<number>(() => {
    try {
      return Number(window.localStorage.getItem("raceiq-delay")) || 0;
    } catch {
      return 0;
    }
  });
  function changeDelay(next: number) {
    const v = Math.max(0, Math.min(180, Math.round(next)));
    setDelaySec(v);
    try {
      window.localStorage.setItem("raceiq-delay", String(v));
    } catch {
      /* 저장 못 해도 동작에는 문제없음 */
    }
  }
  useEffect(() => {
    if (!isLive || !liveMeta) return;
    let shown = -1;
    function rebuild() {
      const rows = liveRows.current;
      // 지금 데이터 기준 시각 = 마지막으로 받은 관측 시각 + 그 뒤로 흐른 시간
      const now = Date.parse(liveMeta!.sim_time) + (Date.now() - liveReceivedAt.current) * liveMeta!.speed;
      const cutoff = now - delaySec * 1000 * liveMeta!.speed;
      const visible = delaySec > 0 ? rows.filter((r) => Date.parse(r.prediction_time) <= cutoff) : rows;
      if (visible.length === shown) return;
      shown = visible.length;
      const name = liveName.current;
      const season = Number(name.slice(0, 4)) || new Date(liveMeta!.sim_time).getUTCFullYear();
      const data = buildRealReplay(name, season, visible);
      setReplay(data);
      setFrameIndex(Math.max(0, data.frames.length - 1)); // 실시간은 항상 마지막 장면
    }
    rebuild();
    if (delaySec === 0) return;
    const id = setInterval(rebuild, 1000);
    return () => clearInterval(id);
  }, [isLive, liveMeta, rowsVersion, delaySec]);

  // 실시간 시뮬레이션 다시 시작 (시연용)
  async function restartLive(fromLap: number, liveSpeed: number) {
    try {
      await startLive(fromLap, liveSpeed);
      setLiveRun((n) => n + 1);
    } catch (err) {
      setLiveError(err instanceof ApiError ? err.message : "다시 시작하지 못했어요");
    }
  }

  // 실제 경기: 장면들의 확률을 한 번에 묶어서 요청 (POST /api/prediction/batch)
  //  - 리플레이: 지금 장면부터 앞으로 8장면 (재생이 끊기지 않게)
  //  - 실시간: 최근 3장면 (막 끝난 장면의 마지막 관측도 그래프에 남도록)
  useEffect(() => {
    if (!replay) return;
    const from = isLive ? Math.max(0, frameIndex - 2) : frameIndex;
    const to = isLive ? frameIndex + 1 : frameIndex + 8;
    const targets = replay.frames
      .slice(from, to)
      .flatMap((f) => f.battles)
      .filter((b) => b.pending && !requested.current.has(probKey(b)));
    if (targets.length === 0) return;
    targets.forEach((b) => requested.current.add(probKey(b)));

    async function fetchAll() {
      for (let i = 0; i < targets.length; i += 60) {
        const chunk = targets.slice(i, i + 60);
        try {
          const values = await predictBatch(chunk);
          setPredictError(null);
          setProbs((prev) => {
            const next = new Map(prev);
            chunk.forEach((b, k) => next.set(probKey(b), values[k] ?? null));
            return next;
          });
        } catch (err) {
          chunk.forEach((b) => requested.current.delete(probKey(b))); // 실패한 건 다음에 다시 요청
          const status = err instanceof ApiError ? err.status : 0;
          setPredictError(
            status === 503
              ? "백엔드 모델이 준비되지 않아 확률을 계산할 수 없어요."
              : status === 0
                ? "백엔드 서버에 연결하지 못했어요. 잠시 후 다시 시도해요."
                : "확률을 받아 오는 중 오류가 났어요.",
          );
        }
      }
    }
    fetchAll();
  }, [frameIndex, replay, isLive]);

  // 받아 온 확률을 채운 장면들 (예시 데이터는 그대로)
  const view = useMemo(
    () => (replay ? withProbabilities(replay, probs, isLive) : null),
    [replay, probs, isLive],
  );

  // 재생: 지금 장면에서 다음 장면까지 기다렸다가 넘긴다
  //  - 실제 경기 속도: 두 장면의 관측 시각 차이만큼 (랩 하나 약 1분 20초)
  //  - 시연용: 랩당 5초
  useEffect(() => {
    if (!playing || !replay) return;
    const lastIndex = replay.frames.length - 1;
    const delay = speed === "demo" ? demoDelayMs(replay.frames, frameIndex) : realDelayMs(replay.frames, frameIndex);
    const id = setTimeout(() => {
      setFrameIndex((i) => Math.min(i + 1, lastIndex));
      if (frameIndex + 1 >= lastIndex) setPlaying(false); // 마지막 장면이면 멈춤
    }, delay);
    return () => clearTimeout(id);
  }, [playing, replay, frameIndex, speed]);

  // 장면이 바뀔 때마다 알릴 것이 있으면 시스템 알림 보내기
  useEffect(() => {
    if (frameIndex === 0 && !isLive) sentKeys.current.clear(); // 처음으로 돌아가면 다시 알릴 수 있게
    if (!alertsOn || !view) return;

    const prev = frameIndex > 0 ? view.frames[frameIndex - 1] : null;
    const alerts = computeAlerts(prev, view.frames[frameIndex], threshold);
    for (const a of alerts) {
      if (sentKeys.current.has(a.key)) continue;
      sentKeys.current.add(a.key);
      showSystemNotification(a.title, a.body, a.battleId ?? a.key);
    }
  }, [frameIndex, view, alertsOn, threshold, isLive]);

  // 알림 켜기/끄기 (켤 때 브라우저 권한을 물어봄)
  async function toggleAlerts() {
    if (alertsOn) {
      setAlertsOn(false);
      return;
    }
    const result = await requestNotificationPermission();
    setPermission(result);
    setAlertsOn(true); // 권한이 거부돼도 화면 안 알림은 동작
  }

  // 작은 창 전용 주소: 경기 시작 전·불러오는 중에도 작은 창 모양(투명 배경)을 유지한다
  if (isMiniPage && (missing || loadError || !view || view.frames.length === 0)) {
    const msg = missing
      ? "재생할 수 없는 경기예요."
      : loadError || liveError
        ? "서버 연결을 다시 시도하는 중..."
        : view
          ? "경기 시작을 기다리는 중이에요. 첫 관측이 들어오면 추월 확률이 떠요."
          : "불러오는 중...";
    return (
      <div className="mini-page">
        <div className={`mini${transparent === "1" ? " mini-transparent" : ""}`}>
          <div className="mini-head">
            <span className="live-badge mini-badge">LIVE</span>
            <span className="mini-race">RaceIQ Overtake</span>
          </div>
          <p className="mini-note">{msg}</p>
        </div>
      </div>
    );
  }

  if (missing) {
    return (
      <div className="state-block">
        <p className="state-note">이 경기는 아직 리플레이를 준비하지 않았어요.</p>
        <Link href="/" className="btn btn-quiet">경기 다시 고르기</Link>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="state-block">
        <p className="state-note">실제 경기 데이터를 불러오지 못했어요. ({loadError})</p>
        <div className="hero-actions">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            다시 시도
          </button>
          <Link href="/live?race=2024-bahrain" className="btn btn-quiet">예시 리플레이 보기</Link>
        </div>
      </div>
    );
  }

  if (isLive && view && view.frames.length === 0) {
    return <p className="state-note">실시간 중계에 연결됐어요. 첫 관측이 들어오기를 기다리는 중...</p>;
  }

  if (!view) {
    return (
      <p className="state-note">
        {isReal
          ? "실제 경기 데이터를 불러오는 중... 서버가 잠들어 있었다면 최대 1분 정도 걸려요."
          : "불러오는 중..."}
      </p>
    );
  }

  const state = view.frames[frameIndex];

  // 지금 장면까지, 선택된 배틀의 랩별 확률·간격 기록 (아직 재생되지 않은 장면은 제외)
  // 선택된 배틀이 처음 나온 기록 (누가 누구를 쫓았는지: 이후로는 두 차 조합으로 찾는다)
  const selectedOrigin = selectedId
    ? view.frames.flatMap((f) => f.battles).find((b) => b.battle_id === selectedId)
    : undefined;
  const samePair = (b: { attacker_code: string; defender_code: string }) =>
    !!selectedOrigin &&
    b.attacker_code === selectedOrigin.attacker_code &&
    b.defender_code === selectedOrigin.defender_code;

  // 지금 장면까지 선택된 두 차의 확률·간격 기록 (한 랩에 여러 점, 가로축은 랩 안 위치까지)
  const history = selectedOrigin
    ? view.frames.slice(0, frameIndex + 1).flatMap((frame) =>
        frame.battles.filter(samePair).map((b) => ({
          lap: Math.round((frame.lap_pos ?? frame.lap) * 100) / 100,
          probability: b.probability === null ? null : Math.round(b.probability * 100),
          gap: b.gap,
        }))
      )
    : [];

  // 지금 장면에서 선택된 배틀 (추월 등으로 끝났으면 undefined)
  const selectedBattle = state.battles.find(samePair);

  // 배틀이 끝났다면 그 결과 이벤트 (예: "HAM → RUS 추월 성공")
  const selectedOutcome =
    selectedOrigin && !selectedBattle
      ? state.events.find(
          (e) =>
            e.message.startsWith(`${selectedOrigin.attacker_code} → ${selectedOrigin.defender_code}`) &&
            e.message.includes("추월")
        ) ?? null
      : null;

  // SC·VSC·황색기에서는 모델이 예측하지 않는다 (학습에서도 제외한 상황)
  const PAUSE_REASON: Record<string, string> = {
    SC: "세이프티카 상황이라 예측을 잠시 멈췄어요.",
    VSC: "가상 세이프티카 상황이라 예측을 잠시 멈췄어요.",
    YELLOW: "옐로 플래그 구간이라 예측을 잠시 멈췄어요.",
    NO_DATA: "이 구간은 저장된 관측이 없어 예측을 잠시 멈췄어요.",
  };
  // 실시간: 2분 넘게 새 관측이 없으면 (중립화 구간 등) 예측을 멈춘 것으로 표시
  const stale = Boolean(
    isLive && liveMeta && state.time && !liveMeta.finished &&
      Date.parse(liveMeta.sim_time) - Date.parse(state.time) > 120_000,
  );
  const pauseReason = stale
    ? "지금은 관측이 들어오지 않아 예측을 잠시 멈췄어요 (세이프티카 등 중립화 구간일 수 있어요)."
    : PAUSE_REASON[state.track_status] ?? null;
  // 실시간: 아직 안 달린 랩까지 포함한 전체 랩 수는 서버가 알려 준다
  const headerState = {
    ...state,
    total_laps: isLive && liveMeta ? liveMeta.total_laps : state.total_laps,
    track_status: stale ? ("NO_DATA" as const) : state.track_status,
  };

  const prevState = frameIndex > 0 ? view.frames[frameIndex - 1] : null;

  // 다음 장면까지 시간과 이 경기의 대표 랩 시간 (트랙 개념도·남은 시간 표시용)
  const delayMs = speed === "demo" ? demoDelayMs(view.frames, frameIndex) : realDelayMs(view.frames, frameIndex);
  const lapSeconds = estimateLapSeconds(view.frames);

  // 트랙 지도의 경기 시계: 지금 장면의 시각과 선두가 이 랩을 시작한 시각, 흐르는 속도
  const lapMs = lapSeconds * 1000;
  const firstOfLap = view.frames.find((f) => f.lap === state.lap);
  const trackClock = state.time
    ? {
        raceMs: Date.parse(state.time),
        lapStartMs: firstOfLap?.time ? Date.parse(firstOfLap.time) : Date.parse(state.time),
        rate: isLive
          ? (stale || liveMeta?.finished ? 0 : liveMeta?.speed ?? 1)
          : playing ? (speed === "demo" ? lapMs / DEMO_LAP_MS : 1) : 0,
      }
    : {
        // 예시 데이터는 시각이 없어 랩 번호로 시계를 만든다
        raceMs: (state.lap_pos ?? state.lap) * lapMs,
        lapStartMs: state.lap * lapMs,
        rate: playing ? (speed === "demo" ? lapMs / DEMO_LAP_MS : 1) : 0,
      };

  // 이전 장면에서 같은 배틀의 확률 찾기 (없으면 null)
  function prevProbability(battleId: string): number | null {
    const prev = prevState?.battles.find((b) => b.battle_id === battleId);
    return prev?.probability ?? null;
  }

  // 지금 장면에서 새로 생긴 알림 (화면 안 알림용)
  const currentAlerts = alertsOn ? computeAlerts(prevState, state, threshold) : [];

  // 실제 경기: 이 장면의 확률을 아직 다 받지 못했으면 순위를 매기지 않고 기다린다
  const pendingCount = state.battles.filter((b) => b.pending).length;

  const top3 = state.battles
    .filter((b) => b.probability !== null)
    .sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0))
    .slice(0, 3);
  const battleCodes = top3.flatMap((b) => [b.attacker_code, b.defender_code]);
  // 상위 3개를 뺀 나머지 후보: 확률 높은 순, 계산 불가는 뒤에 간격 순
  const topIds = new Set(top3.map((b) => b.battle_id));
  const others = state.battles
    .filter((b) => !topIds.has(b.battle_id))
    .sort((a, b) =>
      a.probability !== null && b.probability !== null
        ? b.probability - a.probability
        : a.probability !== null ? -1 : b.probability !== null ? 1 : a.gap - b.gap,
    );

  // 선두 팀 색이 화면 전체의 테마가 된다
  const season = seasonOf(state.race_name);
  const leaderCode = state.standings[0]?.position === 1 ? state.standings[0].code : "";
  const leaderTeam = teamOfDriver(leaderCode, season);

  // 작은 창 내용 (작은 창 전용 주소와 Picture-in-Picture 창이 같이 쓴다)
  const STATUS_TEXT: Record<string, string> = {
    GREEN: "정상 주행", YELLOW: "옐로 플래그", SC: "세이프티카", VSC: "가상 세이프티카", NO_DATA: "관측 없음",
  };
  const mini = (
    <MiniView
      live={isLive}
      raceName={state.race_name}
      lap={state.lap}
      totalLaps={headerState.total_laps}
      statusLabel={STATUS_TEXT[headerState.track_status] ?? ""}
      paused={pauseReason}
      battles={top3}
      prevProbability={prevProbability}
      pendingCount={pendingCount}
      lastEvent={state.events[0] ?? null}
      delaySec={delaySec}
      season={season}
      onSelect={(id) => backToFull(id)}
      onOpenFull={() => backToFull()}
      transparent={isMiniPage && transparent === "1"}
    />
  );

  if (isMiniPage) {
    return (
      <div className="mini-page">
        <TeamTheme team={leaderTeam} />
        {mini}
      </div>
    );
  }

  return (
    <div className="live">
      <TeamTheme team={leaderTeam} />
      <p className="mode-tag">
        <span className="mode-dot" aria-hidden="true" />
        {isLive
          ? liveMeta?.mode === "openf1"
            ? "실시간 중계 · OpenF1 실시간 데이터를 학습 때와 같은 방식으로 계산해 추월 확률을 보여 줘요"
            : liveMeta?.mode === "file"
              ? "실시간 파이프라인 테스트 · 지난 경기 원본을 실시간처럼 흘려 실제 라이브와 같은 경로로 계산해요"
              : "실시간 중계 (시뮬레이션) · 저장된 실제 경기를 서버 시계에 맞춰 흘려보내요. 데이터 소스만 바꾸면 실제 라이브가 돼요"
          : isReal
          ? "실제 경기 데이터 · 저장된 관측을 랩마다 재생하고, 추월 확률은 백엔드 모델에서 받아 와요"
          : "예시 리플레이 · 저장된 경기 기록을 실시간처럼 재생해요"}
      </p>
      <AlertSettings
        enabled={alertsOn}
        threshold={threshold}
        permission={permission}
        onToggle={toggleAlerts}
        onThresholdChange={setThreshold}
      />
      {/* 상세 패널이 열려 있으면 화면 안 알림이 패널을 가리지 않게 숨긴다 (시스템 알림은 그대로) */}
      {!selectedId && <AlertToast alerts={currentAlerts} onSelect={(id) => setSelectedId(id)} />}
      <LiveHeader liveState={headerState} />
      <div className="live-grid">
        <section aria-labelledby="battles-title">
          <h2 id="battles-title" className="section-title">추월 가능성이 높은 배틀</h2>
          {predictError && (
            <p className="pause-banner" role="alert">{predictError}</p>
          )}
          <p className="section-note">
            간격 게이지는 표시가 왼쪽(공격·DRS 범위)으로 갈수록 앞차에 바짝 붙었다는 뜻이에요. 색은 추격차의 팀 색이에요.
          </p>
          {pauseReason ? (
            <>
              <p className="pause-banner" role="status">
                {pauseReason} 경기가 재개되면 다시 계산해요.
              </p>
              <div className="battle-list">
                {[...state.battles]
                  .sort((a, b) => a.gap - b.gap)
                  .map((b) => (
                    <BattleCard
                      key={b.battle_id}
                      battle={b}
                      prevProbability={null}
                      season={season}
                      onSelect={() => setSelectedId(b.battle_id)}
                      pausedLabel="경기 재개 후 다시 계산"
                    />
                  ))}
              </div>
            </>
          ) : pendingCount > 0 && (!isLive || top3.length === 0) ? (
            // 리플레이는 한 장면의 확률을 다 받은 뒤 보여 주고, 실시간은 받은 것부터 바로 보여 준다
            <p className="state-note" role="status">
              이 랩의 추월 확률을 계산하는 중이에요... ({state.battles.length - pendingCount}/{state.battles.length})
            </p>
          ) : top3.length === 0 ? (
            <p className="state-note">지금은 예측할 수 있는 배틀이 없어요.</p>
          ) : (
            <div className="battle-list">
              {/* 가장 확률 높은 배틀의 AI 해설 (실제 데이터일 때, 랩마다 갱신) */}
              {isReal && top3[0] && (
                <AiComment key={`${top3[0].battle_id}-${top3[0].lap}`} battle={top3[0]} />
              )}
              {top3.map((b, i) => (
                <BattleCard
                  key={b.battle_id}
                  battle={b}
                  prevProbability={prevProbability(b.battle_id)}
                  prevGap={prevState?.battles.find((x) => x.battle_id === b.battle_id)?.gap ?? null}
                  featured={i === 0}
                  season={season}
                  onSelect={() => setSelectedId(b.battle_id)}
                />
              ))}
              <OtherBattles
                battles={others}
                prevProbability={prevProbability}
                season={season}
                open={showOthers}
                onToggle={() => setShowOthers((v) => !v)}
                onSelect={(id) => setSelectedId(id)}
              />
            </div>
          )}
        </section>
        <div className="live-side">
          <section aria-labelledby="track-title">
            <h2 id="track-title" className="section-title">트랙</h2>
            <TrackMap
              standings={state.standings}
              battleCodes={battleCodes}
              labelCodes={top3[0] ? [top3[0].attacker_code, top3[0].defender_code] : []}
              lapSeconds={lapSeconds}
              raceMs={trackClock.raceMs}
              lapStartMs={trackClock.lapStartMs}
              rate={trackClock.rate}
              season={season}
              track={trackFor(isLive ? liveMeta?.race_id : race)}
            />
          </section>
          <section aria-labelledby="standings-title">
            <h2 id="standings-title" className="section-title">순위</h2>
            {isReal && (
              <p className="section-note">
                실제 데이터는 앞뒤 차와 가까이 붙은 차만 관측돼서 일부 순위가 비어 있을 수 있어요.
              </p>
            )}
            <StandingsTable standings={state.standings} battleCodes={battleCodes} season={season} />
          </section>
          <section aria-labelledby="events-title">
            <h2 id="events-title" className="section-title">최근 이벤트</h2>
            <EventFeed events={state.events} />
          </section>
        </div>
      </div>
      {isLive ? (
        <LiveBar
          meta={liveMeta}
          lastUpdate={lastUpdate}
          error={liveError}
          onRestart={restartLive}
          delaySec={delaySec}
          onDelayChange={changeDelay}
          onOpenMini={openMini}
        />
      ) : (
      <ReplayControls
        playing={playing}
        frameIndex={frameIndex}
        totalFrames={view.frames.length}
        laps={view.frames.map((f) => f.lap)}
        speed={speed}
        delayMs={delayMs}
        onSpeedChange={setSpeed}
        onOpenMini={openMini}
        onSeek={(i) => setFrameIndex(Math.max(0, Math.min(view.frames.length - 1, i)))}
        onTogglePlay={() => setPlaying((p) => !p)}
        onReset={() => {
          setPlaying(false);
          setFrameIndex(0);
        }}
      />
      )}
      {selectedId && (
        <BattleDetail
          battleId={selectedId}
          battle={selectedBattle}
          season={season}
          attackerCode={selectedOrigin?.attacker_code ?? ""}
          defenderCode={selectedOrigin?.defender_code ?? ""}
          outcome={selectedOutcome}
          pauseReason={pauseReason}
          history={history}
          lap={state.lap}
          playing={playing}
          atEnd={frameIndex === view.frames.length - 1}
          onTogglePlay={() => setPlaying((p) => !p)}
          onClose={() => setSelectedId(null)}
          live={isLive}
        />
      )}
      {pipWin && createPortal(mini, pipWin.document.body)}
    </div>
  );
}
