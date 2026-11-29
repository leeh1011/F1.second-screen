# frontend-v2

RaceIQ Overtake 프론트엔드 (Next.js 16 App Router, React 19, TypeScript, Recharts). Vercel 에 배포된다.

## 실행

```bash
npm install
npm run dev        # http://localhost:3000
```

백엔드와 연결하려면 `.env.local` 에 `NEXT_PUBLIC_API_URL=http://localhost:8000` 을 적는다.
없으면 예시 리플레이(`public/mock/replay.json`)만 동작한다.

## 화면

| 주소 | 화면 |
|---|---|
| `/` | 홈: 사용법, 경기 고르기, 예측 모델 설명 |
| `/live?mode=live` | 실시간 중계 (OpenF1 실시간 또는 시뮬레이션) |
| `/live?race=11404` | 실제 경기 리플레이 (백엔드 필요) |
| `/live?race=2024-bahrain` | 예시 리플레이 (백엔드 없이 동작) |

## 폴더 구조

```text
src/
├── app/
│   ├── layout.tsx         공통 레이아웃 (글꼴, 메뉴, 서비스 워커 등록)
│   ├── page.tsx           홈
│   ├── live/page.tsx      라이브 화면 (리플레이 · 실시간 모드)
│   ├── manifest.ts        PWA 매니페스트
│   └── globals.css        전체 스타일 (방송 그래픽 스타일, 팀 색 테마)
├── components/            BattleCard, BattleDetail, TrackMap, StandingsTable, EventFeed,
│                          LiveHeader, ReplayControls, LiveBar, AlertSettings, AlertToast …
├── lib/
│   ├── api.ts             백엔드 호출 (배틀 목록, 예측, 실시간 관측)
│   ├── realReplay.ts      관측(몇 초 간격) → 랩 단위 장면 변환, 실제 속도 계산
│   ├── alerts.ts          알림 조건 계산
│   ├── notify.ts          브라우저 알림
│   └── teams.ts           팀 색, 차 번호 → 드라이버 코드
└── types.ts
public/
├── mock/                  예시 리플레이, 경기 목록
├── icons/                 PWA 아이콘
└── sw.js                  서비스 워커 (알림 클릭 처리)
docs/api-contract.md       백엔드와 합의한 API 계약
```
