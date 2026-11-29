from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    PROJECT_NAME: str = "F1.GG Backend API"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api"

    REPLAY_DATA_DIR: Path = Path(__file__).resolve().parents[2] / "data/rebuild_20261125_v3/processed"
    REPLAY_MODEL_PATH: str = ""
    OVERTAKE_MODEL_PATH: str = "data/rebuild_20261125_v3/forward_reports/20261125T023939Z_2c3ab6/session_11404/latest/models/xgboost.joblib"
    OVERTAKE_MODEL_VARIANT: Literal["raw", "sigmoid"] = "raw"

    # 실시간 중계 시뮬레이션: 아무도 시작하지 않았을 때 자동으로 흘려보낼 경기
    LIVE_SIM_RACE_ID: int = 11404

    # 실시간 데이터 소스: simulated(저장된 경기 시뮬레이션) / openf1(실제 라이브) / file(내려받은 원본으로 테스트)
    LIVE_SOURCE: Literal["simulated", "openf1", "file"] = "simulated"
    OPENF1_USERNAME: str = ""       # OpenF1 실시간 구독 계정 (Render 환경변수로만 넣는다)
    OPENF1_PASSWORD: str = ""
    LIVE_SESSION_KEY: int = 0       # 0 이면 가장 최근 그랑프리의 레이스 세션을 자동으로 찾는다
    LIVE_TOTAL_LAPS: int = 0        # 화면에 보여 줄 전체 랩 수 (0 이면 지금까지 랩 수)
    LIVE_FILE_DIR: str = "data/openf1/raw/11404"
    LIVE_FILE_FROM_LAP: int = 1
    LIVE_FILE_SPEED: float = 1.0
    LIVE_FAST_SECONDS: float = 5.0   # 간격·순위 수집 주기
    LIVE_SLOW_SECONDS: float = 30.0  # 랩·스틴트·피트·레이스 컨트롤 수집 주기
    LIVE_COMPUTE_SECONDS: float = 15.0  # 후보 다시 계산 주기

    DATABASE_URL: str = "sqlite:///./data/f1gg.db"

    OPENF1_BASE_URL: str = "https://api.openf1.org/v1"
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"  # 2.5 모델은 새 키에서 404
    COMMENTARY_MIN_INTERVAL: float = 4.0  # Gemini 호출 사이 최소 간격(초), 무료 사용량 보호

    CORS_ORIGINS: list[str] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )


settings = Settings()