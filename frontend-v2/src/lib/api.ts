import type { Battle, ReplayData, ReplaySummary } from "@/types";
import { buildRealReplay, type ApiObservation } from "@/lib/realReplay";
import mockReplay from "../../public/mock/replay.json";
import mockReplayList from "../../public/mock/replays.json";


// 백엔드 주소. 설정하지 않으면 mock 데이터를 사용한다.
// 예) .env.local 에 NEXT_PUBLIC_API_URL=http://localhost:8000
// 끝에 / 가 붙어 있어도 "//api/..." 가 되지 않도록 지운다
const API_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "");

// 백엔드가 설정돼 있는지 (실제 경기를 재생할 수 있는지)
export const HAS_API = Boolean(API_URL);

// 라이브 화면 기본 경기: 백엔드가 있으면 실제 경기, 없으면 예시
export const DEFAULT_RACE = HAS_API ? "11404" : "2024-bahrain";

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

// 여러 관측의 추월 확률을 한 번에: POST /api/prediction/batch (최대 60개)
// 관측이 없거나 예측 조건이 안 되는 항목은 null (계산 불가)
export async function predictBatch(
  items: Pick<Battle, "battle_id" | "prediction_time">[],
): Promise<(number | null)[]> {
  const res = await fetchJson<{ results: { probability: number | null }[] }>("/api/prediction/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: items.map((b) => ({ battle_id: b.battle_id, prediction_time: b.prediction_time })) }),
  });
  return res.results.map((r) => r.probability);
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

// ---------- 실시간 중계 (시뮬레이션) ----------
// 백엔드가 저장된 경기를 서버 시계에 맞춰 흘려보낸다. 실제 라이브 피드로 바꿔도 이 형식은 그대로다.
export type LiveMeta = {
  mode: "simulated" | "openf1" | "file"; // openf1: 실제 라이브, file: 원본 파일로 실시간 파이프라인 테스트
  race_name?: string | null;             // 실제 라이브일 때 서버가 알려 주는 경기 이름
  race_id: number;
  from_lap: number;
  speed: number;        // 1 = 실제 경기 속도
  started_at: string;   // 시뮬레이션을 시작한 서버 시각
  race_start: string;   // 시뮬레이션이 시작된 경기 시각
  sim_time: string;     // 지금 경기 시각 (다음 요청의 since 로 쓴다)
  total_laps: number;
  finished: boolean;
};

// 새로 들어온 관측: GET /api/live/observations?since=...
export async function getLiveObservations(since: string | null): Promise<LiveMeta & { items: ApiObservation[] }> {
  const q = since ? `?since=${encodeURIComponent(since)}` : "";
  return fetchJson(`/api/live/observations${q}`);
}

// 시뮬레이션 (다시) 시작: POST /api/live/start
export async function startLive(fromLap = 1, speed = 1): Promise<LiveMeta> {
  return fetchJson("/api/live/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from_lap: fromLap, speed }),
  });
}

// 경기 id → 화면에 보여 줄 경기 이름
export async function raceNameOf(raceId: number | string): Promise<string> {
  const r = (mockReplayList as ReplaySummary[]).find((x) => x.id === String(raceId));
  return r?.race_name ?? `경기 ${raceId}`;
}

// ---------- AI 해설 ----------
export type Commentary = {
  battle_id: string;
  lap: number;
  text: string;
  source: "gemini" | "rules"; // gemini: 생성형 AI, rules: 같은 근거로 만든 규칙 기반 문장
  facts: string[];            // 해설 근거 (모델 입력값에서 나온 사실)
  probability: number;
};

// POST /api/commentary
export async function getCommentary(
  battle: Pick<Battle, "battle_id" | "prediction_time" | "attacker_code" | "defender_code">,
): Promise<Commentary> {
  return fetchJson("/api/commentary", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      battle_id: battle.battle_id,
      prediction_time: battle.prediction_time,
      attacker_code: battle.attacker_code.slice(0, 8),
      defender_code: battle.defender_code.slice(0, 8),
    }),
  });
}
