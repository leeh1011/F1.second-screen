"""AI 해설 API: 배틀 한 장면을 사람이 읽는 1~2문장 해설로 바꾼다.

- 모델 입력(특징값)에서 해설 근거(간격 추세, 타이어, 페이스 등)를 뽑는다.
- GEMINI_API_KEY 가 있으면 Gemini 가 근거만 써서 문장을 만든다 (근거에 없는 말은 하지 않도록 지시).
- 키가 없거나 호출이 실패·제한에 걸리면 같은 근거로 규칙 기반 문장을 만든다.
- 같은 배틀·같은 랩은 한 번만 만들어 캐시한다 (무료 사용량 보호).
"""
import json
import logging
import threading
import time
from collections import OrderedDict
from urllib.request import Request, urlopen

import pandas as pd
from fastapi import APIRouter, HTTPException, Request as FastRequest
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.core.config import settings
from app.services.replay_service import candidates, predict

logger = logging.getLogger(__name__)
router = APIRouter(prefix='/api', tags=['commentary'])

GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}'
_cache: OrderedDict = OrderedDict()
_lock = threading.Lock()
_last_call = 0.0


class CommentaryRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    battle_id: str = Field(pattern=r'^[1-9][0-9]*-[1-9][0-9]*-[1-9][0-9]*$', max_length=80)
    prediction_time: AwareDatetime
    attacker_code: str = Field(default='', max_length=8)   # 화면에 보이는 이름 (없으면 차 번호)
    defender_code: str = Field(default='', max_length=8)


def _num(v):
    return None if v is None or pd.isna(v) else float(v)


def build_facts(row, a: str, d: str, probability: float) -> list[str]:
    """특징값 → 해설 근거 문장들 (모두 실제 입력값에서 나온다)"""
    pos = int(row.attacker_position)
    facts = [f'{a}({pos}위)가 바로 앞 {d}({pos - 1}위)를 {_num(row.gap):.1f}초 차로 추격 중, '
             f'모델의 3랩 내 추월 확률 {round(probability * 100)}%']
    trend = _num(row.gap_trend_last_lap)
    window = _num(row.gap_history_window_seconds)
    if trend is not None and window:
        change = trend * window
        if abs(change) >= 0.1:
            facts.append(f'최근 한 랩 동안 간격이 {abs(change):.1f}초 {"줄었어요" if change < 0 else "벌어졌어요"}')
        else:
            facts.append('최근 한 랩 동안 간격이 거의 그대로예요')
    within = _num(row.time_within_1_sec)
    if within and within >= 10:
        facts.append(f'1초 안에 붙은 지 {int(within)}초째')
    age_a, age_d = _num(row.attacker_tyre_age), _num(row.defender_tyre_age)
    ca, cd = row.attacker_compound, row.defender_compound
    if age_a is not None and age_d is not None and isinstance(ca, str) and isinstance(cd, str):
        diff = age_d - age_a
        ko = {'SOFT': '소프트', 'MEDIUM': '미디엄', 'HARD': '하드'}
        tyre = f'타이어 {a} {ko.get(ca, ca)} {int(age_a)}랩째 vs {d} {ko.get(cd, cd)} {int(age_d)}랩째'
        if diff >= 5:
            tyre += f' ({a}가 {int(diff)}랩 더 새 타이어)'
        elif diff <= -5:
            tyre += f' ({d}가 {int(-diff)}랩 더 새 타이어)'
        facts.append(tyre)
    pace = _num(row.recent_race_pace_diff)
    if pace is not None and abs(pace) >= 0.15:
        faster = a if pace < 0 else d
        facts.append(f'최근 랩 페이스는 {faster}가 랩당 {abs(pace):.2f}초 빠름')
    if _num(row.defender_in_train) == 1:
        facts.append(f'{d}도 앞차와 1초 안이라 줄지어 달리는 중 (DRS 트레인)')
    if bool(row.defender_is_leader):
        facts.append(f'{d}는 선두')
    return facts


def rule_text(facts: list[str], probability: float) -> str:
    level = '높게' if probability >= 0.6 else '중간 정도로' if probability >= 0.3 else '낮게'
    head = facts[0].split(',')[0]
    reasons = [f for f in facts[1:3]]
    tail = f' {" · ".join(reasons)}.' if reasons else ''
    return f'{head}. 모델은 3랩 안 추월 가능성을 {level} 보고 있어요.{tail}'


def gemini_text(facts: list[str], a: str, d: str) -> str | None:
    global _last_call
    key = settings.GEMINI_API_KEY
    if not key:
        return None
    with _lock:  # 무료 사용량 보호: 호출 사이 최소 간격
        if time.time() - _last_call < settings.COMMENTARY_MIN_INTERVAL:
            return None
        _last_call = time.time()
    prompt = (
        'F1 중계를 보는 입문자에게 지금 배틀을 설명하는 한국어 해설 1~2문장을 써 줘.\n'
        '규칙: 아래 사실만 사용하고 없는 내용(DRS 작동, 코너, 무전 등)은 지어내지 마. '
        f'드라이버는 반드시 {a}, {d} 같은 3글자 코드 그대로 쓰고 이름이나 다른 말로 바꾸지 마. '
        '확률은 "모델 예측"이라고 표현하고 단정하지 마. 60자~110자, 존댓말, 이모지 없이.\n\n'
        '사실:\n- ' + '\n- '.join(facts)
    )
    body = json.dumps({'contents': [{'parts': [{'text': prompt}]}],
                       'generationConfig': {'temperature': 0.6, 'maxOutputTokens': 600}}).encode()
    req = Request(GEMINI_URL.format(model=settings.GEMINI_MODEL, key=key), data=body,
                  headers={'Content-Type': 'application/json'})
    try:
        with urlopen(req, timeout=12) as r:
            data = json.loads(r.read().decode())
        parts = data.get('candidates', [{}])[0].get('content', {}).get('parts', [])
        text = ''.join(p.get('text', '') for p in parts if not p.get('thought')).strip()
        return text or None
    except Exception as exc:  # 제한·네트워크 오류면 규칙 기반으로
        logger.warning('Gemini 해설 실패: %s', str(exc)[:200])
        return None


@router.post('/commentary')
def commentary(body: CommentaryRequest, request: FastRequest):
    predictor = getattr(request.app.state, 'overtake_predictor', None)
    if predictor is None:
        raise HTTPException(503, '학습된 모델이 준비되지 않았습니다.')
    session_key = int(body.battle_id.split('-')[0])
    data = candidates(session_key)
    selected = data.loc[data.battle_id.eq(body.battle_id)
                        & data.prediction_time.eq(pd.Timestamp(body.prediction_time))]
    if selected.empty:
        raise HTTPException(404, '배틀 또는 관측 시각을 찾을 수 없습니다.')
    row = selected.iloc[0]
    cache_key = (body.battle_id, int(row.attacker_lap))  # 같은 배틀은 랩마다 한 번
    with _lock:
        if cache_key in _cache:
            _cache.move_to_end(cache_key)
            return _cache[cache_key]
    probability = predict(selected, predictor)
    a = body.attacker_code or f'#{int(row.attacker_number)}'
    d = body.defender_code or f'#{int(row.defender_number)}'
    facts = build_facts(row, a, d, probability)
    text = gemini_text(facts, a, d)
    result = {
        'battle_id': body.battle_id,
        'lap': int(row.attacker_lap),
        'text': text or rule_text(facts, probability),
        'source': 'gemini' if text else 'rules',
        'facts': facts,
        'probability': probability,
    }
    with _lock:
        _cache[cache_key] = result
        while len(_cache) > 500:
            _cache.popitem(last=False)
    return result
