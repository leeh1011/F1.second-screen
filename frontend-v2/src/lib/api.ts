import type { Battle, Driver, LiveState, ReplayData, ReplaySummary } from "@/types";
import { buildRealReplay, type ApiObservation } from "@/lib/realReplay";
import mockDrivers from "../../public/drivers.json";
import mockLive from "../../public/mock/live.json";
import mockReplay from "../../public/mock/replay.json";
import mockReplayList from "../../public/mock/replays.json";


// 백엔드 주소. 설정하지 않으면 mock 데이터를 사용한다.
// 예) .env.local 에 NEXT_PUBLIC_API_URL=http://localhost:8000
const API_URL = process.env.NEXT_PUBLIC_API_URL;

async function request<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`);
  if (!res.ok) throw new Error("서버 오류: " + res.status);
  return res.json();
}

// 드라이버 목록: GET /api/drivers
export async function getDrivers(): Promise<Driver[]> {
  if (!API_URL) return mockDrivers as Driver[];
  return request<Driver[]>("/api/drivers");
}

// 드라이버 한 명: 목록에서 id로 찾는다 (상세 API가 생기면 교체)
export async function getDriver(id: number): Promise<Driver | undefined> {
  const drivers = await getDrivers();
  return drivers.find((d) => d.id === id);
}

export async function getLiveState():Promise<LiveState>{
  return mockLive as LiveState;
}

// 리플레이 경기 목록
// source: "api" 경기는 백엔드 주소(NEXT_PUBLIC_API_URL)가 있을 때만 재생할 수 있다.
export async function getReplayList(): Promise<ReplaySummary[]> {
  return (mockReplayList as ReplaySummary[]).map((r) =>
    r.source === "api" ? { ...r, available: Boolean(API_URL) } : r,
  );
}

// 백엔드 오류를 화면에서 구분하기 위한 오류 (status: HTTP 상태, 0이면 서버에 닿지 못함)
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch {
    throw new ApiError(0, "서버에 연결하지 못했어요.");
  }
  if (!res.ok) {
    // 백엔드 오류 형식: {"detail": "..."}
    const body = await res.json().catch(() => null);
    const detail = typeof body?.detail === "string" ? body.detail : `서버 오류 (${res.status})`;
    throw new ApiError(res.status, detail);
  }
  return res.json();
}

// 실제 경기: GET /api/races/{id}/battles 를 끝까지(페이지 단위로) 받아 랩별 장면으로 만든다
async function getRealReplay(summary: ReplaySummary): Promise<ReplayData> {
  const rows: ApiObservation[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: { items: ApiObservation[]; next_offset: number | null } =
      await fetchJson(`/api/races/${summary.id}/battles?offset=${offset}&limit=2000`);
    rows.push(...page.items);
    offset = page.next_offset;
  }
  const season = Number(summary.race_name.slice(0, 4));
  return buildRealReplay(summary.race_name, season, rows);
}

// 리플레이 데이터: 경기 id로 찾는다. 재생할 수 없는 경기면 null
// 실제 경기는 서버 오류가 나면 ApiError 를 던진다.
export async function getReplay(raceId = "2024-bahrain"): Promise<ReplayData | null> {
  if (raceId === "2024-bahrain") return mockReplay as ReplayData;
  const summary = (await getReplayList()).find((r) => r.id === raceId);
  if (!summary || summary.source !== "api" || !summary.available) return null;
  return getRealReplay(summary);
}

// 추월 확률 예측: POST /api/prediction/overtake
// 404(관측 없음)·422(예측 조건 미충족)는 "계산 불가"(null), 그 밖의 오류는 ApiError
export async function predictBattle(battle: Pick<Battle, "battle_id" | "prediction_time">): Promise<number | null> {
  try {
    const res = await fetchJson<{ probability: number }>("/api/prediction/overtake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // prediction_time 은 받은 원문 그대로 보낸다 (소수점 이하 시각 보존)
      body: JSON.stringify({ battle_id: battle.battle_id, prediction_time: battle.prediction_time }),
    });
    return res.probability;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 422)) return null;
    throw err;
  }
}
