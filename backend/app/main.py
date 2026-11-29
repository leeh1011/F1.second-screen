import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, ConfigDict, Field

from app.api.replay import PredictionRequest, PredictionResponse, predict_observation, router
from app.services.replay_service import candidates, predict as replay_predict
import pandas as pd
from app.core.config import settings
from app.live.live import router as live_router
from app.api.commentary import router as commentary_router
from app.live.openf1_live import start_store
from app.ml.serving import load_model, predict_probability

ROOT = Path(__file__).resolve().parents[1]
logger = logging.getLogger(__name__)


class OvertakeFeatures(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    gap: float | None
    attacker_position: float | None
    defender_position: float | None
    attacker_lap: float | None
    defender_lap: float | None
    seconds_since_lap_start: float | None
    attacker_tyre_age: float | None
    defender_tyre_age: float | None
    tyre_age_diff: float | None
    attacker_recent_pace: float | None
    defender_recent_pace: float | None
    recent_race_pace_diff: float | None
    attacker_pace_lap_count: float | None
    defender_pace_lap_count: float | None
    battle_age_seconds: float | None
    time_within_1_sec: float | None
    gap_mean_last_lap: float | None
    gap_trend_last_lap: float | None
    gap_1_lap_ago: float | None
    gap_history_complete: float | None
    gap_history_window_seconds: float | None
    defender_gap_ahead: float | None
    defender_in_train: float | None
    defender_is_leader: float | None
    attacker_compound: str | None
    defender_compound: str | None


class OvertakeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    features: OvertakeFeatures


class OvertakeResponse(BaseModel):
    probability: float = Field(ge=0, le=1)
    calibrated: bool
    model: str


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.overtake_predictor = None
    app.state.overtake_model = ""
    configured = settings.OVERTAKE_MODEL_PATH
    if configured:
        path = Path(configured).expanduser()
        if not path.is_absolute():
            path = ROOT / path
        try:
            app.state.overtake_predictor = load_model(path, settings.OVERTAKE_MODEL_VARIANT)
            app.state.overtake_model = path.stem
        except Exception:
            logger.exception("Failed to load OVERTAKE_MODEL_PATH; prediction will return 503")
    else:
        logger.warning("OVERTAKE_MODEL_PATH is not set; prediction will return 503")
    # 실제 라이브(OpenF1) 또는 원본 파일 테스트일 때 수집 스레드 시작
    start_store(settings)
    yield
    app.state.overtake_predictor = None


app = FastAPI(title=settings.PROJECT_NAME, version=settings.VERSION, lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 배틀 목록 응답이 커서(경기당 수 MB) 압축해서 보낸다
app.add_middleware(GZipMiddleware, minimum_size=1000)

app.include_router(router)
app.include_router(live_router)
app.include_router(commentary_router)


@app.get("/")
def root():
    return {"service": settings.PROJECT_NAME, "version": settings.VERSION, "docs": "/docs"}


@app.get("/api/health")
def health():
    predictor = getattr(app.state, 'overtake_predictor', None)
    return {"status": "ok", "prediction_ready": predictor is not None,
            "model": getattr(app.state, 'overtake_model', ''),
            "variant": predictor['inference_variant'] if predictor is not None else None}


class BatchItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    battle_id: str = Field(pattern=r'^[1-9][0-9]*-[1-9][0-9]*-[1-9][0-9]*$', max_length=80)
    prediction_time: str = Field(max_length=40)


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[BatchItem] = Field(min_length=1, max_length=60)


@app.post("/api/prediction/batch")
def predict_batch(body: BatchRequest, request: Request):
    """여러 관측의 추월 확률을 한 번에 (화면이 한 랩에 여러 번 갱신되도록 요청 수를 줄인다).
    관측이 없거나(404) 예측 조건이 안 되면(422) 그 항목만 probability=null."""
    predictor = getattr(request.app.state, 'overtake_predictor', None)
    if predictor is None:
        raise HTTPException(503, '학습된 모델이 준비되지 않았습니다.')
    results = []
    tables = {}
    for item in body.items:
        session_key = int(item.battle_id.split('-')[0])
        try:
            if session_key not in tables:
                tables[session_key] = candidates(session_key)
            data = tables[session_key]
            selected = data.loc[data.battle_id.eq(item.battle_id)
                                & data.prediction_time.eq(pd.Timestamp(item.prediction_time))]
            probability = None if selected.empty else replay_predict(selected, predictor)
        except HTTPException:
            probability = None
        results.append({'battle_id': item.battle_id, 'prediction_time': item.prediction_time,
                        'probability': probability})
    return {'results': results}


@app.post("/api/prediction/overtake", response_model=PredictionResponse | OvertakeResponse)
def predict(body: PredictionRequest | OvertakeRequest, request: Request):
    predictor = getattr(request.app.state, 'overtake_predictor', None)
    model_name = getattr(request.app.state, 'overtake_model', '')
    if isinstance(body, PredictionRequest):
        return predict_observation(body, predictor, model_name)
    if predictor is None:
        raise HTTPException(503, '학습된 모델이 준비되지 않았습니다.')
    try:
        probability = predict_probability(predictor, body.features.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        logger.exception('Feature prediction failed')
        raise HTTPException(500, '예측 처리 중 오류가 발생했습니다.') from exc
    return OvertakeResponse(probability=probability, calibrated=predictor['inference_variant'] == 'sigmoid', model=model_name)
