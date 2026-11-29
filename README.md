# RaceIQ Overtake

F1 중계 옆에 띄워 두는 **세컨드 스크린**. 앞차와 붙어 있는 배틀마다 **3랩 안에 추월할 확률**을 모델로 예측해 보여 준다.

- 서비스: https://f1-second-screen.vercel.app
- API: https://f1-second-screen.onrender.com (문서: `/docs`)
- 팀: 이희수 (팀장, 프론트엔드·배포), 홍준표 (백엔드·ML) · 창의공학기초설계

## 구성

```text
F1.second-screen/
├── frontend-v2/   Next.js 16 + React 19 + TypeScript (Vercel 배포)
├── backend/       FastAPI + XGBoost 모델 서빙 (Render 배포)
└── .github/       GitHub Actions: frontend-v2 PR마다 lint + 타입 검사
```

```text
OpenF1 ─▶ backend/app/pipeline (후보 추출·특징 계산) ─▶ XGBoost 학습 (오프라인)
                     │
OpenF1 실시간 ─▶ backend/app/live (같은 추출 코드로 실시간 계산) ─▶ /api/live
저장된 경기 ─────────────────────────────────────────────────▶ /api/races/{id}/battles
                                                              /api/prediction/overtake
                                                                   │
                                                  frontend-v2 (리플레이 · 실시간 화면)
```

## 주요 기능

| 기능 | 설명 |
|---|---|
| 실시간 중계 | `/live?mode=live` · 5초마다 새 관측과 확률 갱신 (OpenF1 실시간 또는 시뮬레이션) |
| 실제 경기 리플레이 | `/live?race=11404` · 실제 경기 속도 재생, 시연용 랩당 5초, 원하는 랩으로 이동 |
| 배틀 카드·상세 | 간격 레인, 타이어, 확률 변화(%p), 랩별 확률·간격 그래프 (Recharts) |
| 트랙 개념도 | 앞차와의 시간 간격으로 차 위치를 그린 2D 트랙 |
| 추월 알림 | 확률이 기준을 넘거나 추월·세이프티카가 나오면 화면 안 알림 + 브라우저 알림 |
| PWA | 홈 화면에 추가 / 앱 설치 |

## 실행

### Backend (Python 3.13)

```bash
cd backend
python -m venv venv && source venv/bin/activate
pip install -r requirements-serving.txt
uvicorn app.main:app --reload          # http://localhost:8000/docs
```

실시간 데이터 소스는 환경변수 `LIVE_SOURCE` 로 고른다.

| 값 | 동작 |
|---|---|
| `simulated` (기본) | 저장된 경기를 서버 시계에 맞춰 흘려보내는 시뮬레이션 |
| `openf1` | OpenF1 실시간 (유료 계정 `OPENF1_USERNAME` / `OPENF1_PASSWORD`, `LIVE_SESSION_KEY`) |
| `file` | `scripts/download_openf1_raw.py` 로 받은 과거 원본으로 실시간 경로 테스트 |

### Frontend

```bash
cd frontend-v2
npm install
echo "NEXT_PUBLIC_API_URL=http://localhost:8000" > .env.local   # 없으면 예시 데이터로 동작
npm run dev                                                    # http://localhost:3000
```

## 협업 규칙

- `main` 에 직접 푸시하지 않고 `feature/기능명` 브랜치 → PR → 리뷰 후 merge
- `.env`, `venv/`, `node_modules/`, `backend/data/openf1/` 는 커밋하지 않는다
- 응답 필드는 snake_case, "계산 불가"는 0이 아니라 `null`
