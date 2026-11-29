"""실시간 중계 시뮬레이션 API

실제 실시간 데이터(OpenF1 유료 실시간 피드)를 붙이기 전 단계로, 저장된 경기 관측을
서버 시계에 맞춰 "지금 막 들어온 것처럼" 흘려보낸다.

- 시뮬레이션은 서버 전체에서 하나다. 누가 보든 같은 순간을 본다 (실제 중계와 같음).
- 프론트는 몇 초마다 GET /api/live/observations?since=... 로 새 관측만 받아 간다.
- 추월 확률은 기존 POST /api/prediction/overtake 를 그대로 쓴다.
- 실제 라이브로 바꿀 때는 _source_rows() 와 시계 부분만 실시간 피드로 교체하면 된다.
"""
from datetime import datetime, timezone

import pandas as pd
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.api.replay import observation_items
from app.core.config import settings
from app.live import openf1_live
from app.services.replay_service import candidates

router = APIRouter(prefix='/api/live', tags=['live'])


class LiveStart(BaseModel):
    race_id: int = Field(default_factory=lambda: settings.LIVE_SIM_RACE_ID, gt=0)
    from_lap: int = Field(default=1, ge=1)
    speed: float = Field(default=1.0, gt=0, le=60)  # 1 = 실제 경기 속도


# 서버 메모리에 두는 현재 시뮬레이션 상태 (서버가 다시 켜지면 첫 요청에서 새로 시작)
_state: dict | None = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _source_rows(race_id: int) -> pd.DataFrame:
    return candidates(race_id)


def _start(race_id: int, from_lap: int, speed: float) -> dict:
    global _state
    rows = _source_rows(race_id)
    laps = rows.loc[rows.attacker_lap.ge(from_lap)]
    if laps.empty:
        raise HTTPException(422, f'{from_lap}랩 이후 관측이 없습니다.')
    _state = {
        'race_id': race_id,
        'from_lap': from_lap,
        'speed': speed,
        'started_at': _now(),
        'race_start': laps.prediction_time.min(),   # 시뮬레이션이 시작하는 경기 시각
        'race_end': rows.prediction_time.max(),
        'total_laps': int(rows.attacker_lap.max()),
    }
    return _state


def _sim_time(state: dict) -> pd.Timestamp:
    elapsed = (_now() - state['started_at']).total_seconds() * state['speed']
    return min(state['race_end'], state['race_start'] + pd.Timedelta(seconds=elapsed))


def _status(state: dict) -> dict:
    sim = _sim_time(state)
    return {
        'mode': 'simulated',
        'race_id': state['race_id'],
        'from_lap': state['from_lap'],
        'speed': state['speed'],
        'started_at': state['started_at'].isoformat(),
        'race_start': state['race_start'].isoformat(),
        'sim_time': sim.isoformat(),
        'total_laps': state['total_laps'],
        'finished': sim >= state['race_end'],
    }


def _real_status() -> dict:
    """실제 라이브(OpenF1) 또는 원본 파일 테스트의 상태 (프론트는 시뮬레이션과 같은 형식으로 받는다)"""
    store = openf1_live.STORE
    df = store.snapshot()
    st = store.status()
    first = None if df is None or df.empty else df.prediction_time.min()
    last = None if df is None or df.empty else df.prediction_time.max()
    now = _now().isoformat()
    return {
        'mode': settings.LIVE_SOURCE,
        'race_id': st['session_key'] or 0,
        'race_name': st['race_name'],
        'from_lap': 1,
        'speed': 1.0,
        'started_at': 'live',               # 다시 시작되는 일이 없으므로 고정
        'race_start': (first.isoformat() if first is not None else now),
        'sim_time': (last.isoformat() if last is not None else now),
        'total_laps': settings.LIVE_TOTAL_LAPS or st['max_lap'] or 0,
        'finished': False,
        'source': st,
    }


@router.post('/start')
def start(body: LiveStart):
    """시뮬레이션을 (다시) 시작한다. 시연할 때 원하는 랩부터 시작할 수 있다."""
    if openf1_live.STORE is not None:
        raise HTTPException(409, '실제 라이브 중에는 다시 시작할 수 없습니다.')
    return _status(_start(body.race_id, body.from_lap, body.speed))


@router.get('/status')
def status():
    if openf1_live.STORE is not None:
        return {'running': True, **_real_status()}
    if _state is None:
        return {'mode': 'simulated', 'running': False}
    return {'running': True, **_status(_state)}


@router.get('/observations')
def observations(since: datetime | None = Query(None, description='이 시각 이후 관측만 (직전 응답의 sim_time)')):
    """지금 시뮬레이션 시각까지 들어온 관측. since 를 주면 그 뒤에 새로 들어온 것만."""
    if openf1_live.STORE is not None:
        df = openf1_live.STORE.snapshot()
        meta = _real_status()
        if df is None:
            return {**meta, 'items': []}
        window = df if since is None else df.loc[df.prediction_time.gt(pd.Timestamp(since))]
        return {**meta, 'items': observation_items(window)}
    state = _state or _start(settings.LIVE_SIM_RACE_ID, 1, 1.0)  # 아무도 시작하지 않았으면 자동 시작
    sim = _sim_time(state)
    rows = _source_rows(state['race_id'])
    if since is None:
        window = rows.loc[rows.prediction_time.ge(state['race_start'])]
    else:
        window = rows.loc[rows.prediction_time.gt(max(state['race_start'], pd.Timestamp(since)))]
    window = window.loc[window.prediction_time.le(sim)]
    return {**_status(state), 'items': observation_items(window)}
