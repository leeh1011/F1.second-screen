// 백엔드에 저장된 실제 경기 관측 → 화면용 장면(LiveState[]) 변환
//
// 백엔드 GET /api/races/{id}/battles 는 몇 초 간격의 관측(경기당 1만~2만 개)을 준다.
// 화면은 "랩 단위 장면"으로 보여 주므로 여기서 랩마다 묶는다.
//  - 배틀: 그 랩에서 예측 가능한(battle_ready) 관측 중 마지막 것 1개 (확률은 나중에 따로 요청)
//  - 순위표: 그 랩에서 마지막으로 관측된 각 차의 순위·간격·타이어
//  - 트랙 상태: 그 랩 관측의 절반 이상이 neutralized(SC/VSC)·yellow_active 인지로 판단
//  - 이벤트: 배틀하던 두 차의 순위가 다음 랩에 뒤바뀌면 "추월", 트랙 상태 변화
//  - 관측이 없는 랩 구간(백엔드가 세이프티카 등 중립화 구간을 저장하지 않음)은 "관측 없음" 장면 1개로 표시
import type { Battle, LiveEvent, LiveState, ReplayData, Standing, Tyre } from "@/types";
import { codeOfNumber } from "@/lib/teams";

// 백엔드 응답 한 줄 (backend/app/api/replay.py list_battles)
export type ApiObservation = {
  battle_id: string | null;           // 예측 대상이 아닌 관측은 null
  prediction_time: string;            // 예측 요청에 원문 그대로 다시 보내야 함
  attacker_number: number;
  defender_number: number;
  attacker_position: number | null;
  defender_position: number | null;
  attacker_lap: number | null;
  defender_lap: number | null;
  gap: number | null;
  attacker_compound: string | null;
  defender_compound: string | null;
  attacker_tyre_age: number | null;
  defender_tyre_age: number | null;
  battle_ready: boolean;
  neutralized: boolean;
  yellow_active: boolean;
  pit_related_lap: boolean;
};

type CarState = { position: number; gap_ahead: number | null; tyre: Tyre; seen: number };

function toTyre(compound: string | null, age: number | null): Tyre {
  if (compound === "SOFT" || compound === "MEDIUM" || compound === "HARD") {
    return { compound, age: age ?? 0 };
  }
  return { compound: "UNKNOWN", age: 0 };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

// 한 장면이 담는 시간 (초). 랩(약 80초)마다 5~6번 갱신된다.
export const STEP_SECONDS = 15;

export function buildRealReplay(
  raceName: string, season: number, rows: ApiObservation[], stepSeconds = STEP_SECONDS,
): ReplayData {
  // 1) 시간 순으로 정렬해 stepSeconds 단위 장면으로 나누기
  const sorted = [...rows]
    .filter((r) => r.attacker_lap !== null)
    .sort((a, b) => a.prediction_time.localeCompare(b.prediction_time));
  const chunks: { lap: number; obs: ApiObservation[] }[] = [];
  let chunkStart = -Infinity;
  for (const r of sorted) {
    const t = Date.parse(r.prediction_time);
    if (t - chunkStart >= stepSeconds * 1000 || chunks.length === 0) {
      chunks.push({ lap: 0, obs: [] });
      chunkStart = t;
    }
    chunks[chunks.length - 1].obs.push(r);
  }
  // 장면의 랩 = 그 장면에서 관측된 가장 앞선 랩 (앞 장면보다 작아지지 않게)
  let maxLap = 0;
  for (const c of chunks) {
    for (const r of c.obs) maxLap = Math.max(maxLap, r.attacker_lap!);
    c.lap = maxLap;
  }
  const totalLaps = maxLap;
  const code = (n: number) => codeOfNumber(n, season);

  const frames: LiveState[] = [];
  const events: LiveEvent[] = [];          // 누적 (최신이 앞)
  const cars = new Map<number, CarState>(); // 차 번호 → 마지막 상태 (랩이 바뀌어도 이어짐)
  let seenCounter = 0;
  let prevStatus: LiveState["track_status"] = "GREEN";
  let prevBattles: Battle[] = [];

  let prevLap: number | null = null;
  // 같은 두 차의 추월을 연속 랩에 중복으로 알리지 않기 위해 (관측 시점 차이로 순위가 흔들릴 수 있음)
  const lastOvertakeLap = new Map<string, number>();
  let prevStandings: Standing[] = [];
  let prevTime: string | null = null;

  for (const { lap, obs } of chunks) {

    // 0) 앞 랩과 사이가 비어 있으면 "관측 없음" 장면을 하나 넣는다
    if (prevLap !== null && lap - prevLap > 1) {
      const from = prevLap + 1;
      const to = lap - 1;
      const range = from === to ? `${from}랩` : `${from}~${to}랩`;
      events.unshift({ lap: from, message: `${range} 관측 없음 (세이프티카 등 중립화 구간일 수 있어요), 예측 일시 중지` });
      frames.push({
        race_name: raceName,
        lap: from,
        total_laps: totalLaps,
        track_status: "NO_DATA",
        battles: [],
        standings: prevStandings,
        events: events.slice(0, 8),
        // 관측이 없으니 앞 장면 바로 뒤 시각으로 둔다 (다음 장면까지 실제 시간만큼 머문다)
        time: prevTime ? new Date(Date.parse(prevTime) + 1000).toISOString() : undefined,
      });
      prevStatus = "NO_DATA";
      prevBattles = [];
    }

    // 2) 순위표: 이 랩 관측으로 각 차 상태를 덮어쓴다 (seen: 몇 번째 관측에서 본 값인지)
    for (const r of obs) {
      seenCounter += 1;
      if (r.attacker_position !== null) {
        cars.set(r.attacker_number, {
          position: r.attacker_position,
          gap_ahead: r.gap === null ? null : round3(r.gap),
          tyre: toTyre(r.attacker_compound, r.attacker_tyre_age),
          seen: seenCounter,
        });
      }
      if (r.defender_position !== null) {
        const before = cars.get(r.defender_number);
        cars.set(r.defender_number, {
          position: r.defender_position,
          // 앞차 입장의 간격은 이 관측에 없으므로 이전 값을 유지 (선두는 없음)
          gap_ahead: r.defender_position === 1 ? null : before?.gap_ahead ?? null,
          tyre: toTyre(r.defender_compound, r.defender_tyre_age),
          seen: seenCounter,
        });
      }
    }
    // 같은 순위가 겹치면 (오래 관측되지 않은 차가 옛 순위를 갖고 있을 때) 가장 최근에 본 차만 남긴다
    const seen = new Set<number>();
    const standings: Standing[] = [...cars.entries()]
      .sort((a, b) => a[1].position - b[1].position || b[1].seen - a[1].seen)
      .filter(([, c]) => (seen.has(c.position) ? false : (seen.add(c.position), true)))
      .map(([num, c]) => ({ position: c.position, code: code(num), gap_ahead: c.gap_ahead, tyre: c.tyre }));

    // 3) 트랙 상태
    const neutral = obs.filter((r) => r.neutralized).length / obs.length;
    const yellow = obs.filter((r) => r.yellow_active).length / obs.length;
    const status: LiveState["track_status"] = neutral >= 0.5 ? "SC" : yellow >= 0.5 ? "YELLOW" : "GREEN";

    // 4) 배틀: 같은 두 차(추격차-앞차) 조합마다 마지막 예측 가능 관측 1개
    //    (한 랩 안에서 배틀이 끊겼다 다시 붙으면 battle_id 가 여러 개 생길 수 있어 조합으로 묶는다)
    const lastReady = new Map<string, ApiObservation>();
    for (const r of obs) {
      if (r.battle_ready && r.battle_id && r.gap !== null && r.attacker_position !== null) {
        lastReady.set(`${r.attacker_number}-${r.defender_number}`, r);
      }
    }
    const battles: Battle[] = [...lastReady.values()].map((r) => ({
      battle_id: r.battle_id!,
      prediction_time: r.prediction_time,
      lap,
      attacker_code: code(r.attacker_number),
      defender_code: code(r.defender_number),
      attacker_position: r.attacker_position!,
      gap: round3(r.gap!),
      attacker_tyre: toTyre(r.attacker_compound, r.attacker_tyre_age),
      defender_tyre: toTyre(r.defender_compound, r.defender_tyre_age),
      probability: null,
      pending: true, // 확률은 화면에서 따로 요청해 채운다
    }));

    // 5) 이벤트
    if (status !== prevStatus) {
      if (status === "SC") events.unshift({ lap, message: "세이프티카/VSC 상황, 예측 일시 중지" });
      else if (status === "YELLOW") events.unshift({ lap, message: "옐로 플래그, 예측 일시 중지" });
      else events.unshift({ lap, message: "트랙 정상화, 예측 재개" });
    }
    // 직전 장면에 배틀하던 두 차의 순위가 뒤집혔으면 추월 (피트 관련 랩은 제외)
    const pitCars = new Set(
      obs.filter((r) => r.pit_related_lap).flatMap((r) => [r.attacker_number, r.defender_number].map(code)),
    );
    const posOf = new Map(standings.map((s) => [s.code, s.position]));
    const reported = new Set<string>();
    for (const b of prevBattles) {
      const a = posOf.get(b.attacker_code);
      const d = posOf.get(b.defender_code);
      const pair = `${b.attacker_code}-${b.defender_code}`;
      if (a === undefined || d === undefined || a > d || reported.has(pair)) continue;
      if (pitCars.has(b.attacker_code) || pitCars.has(b.defender_code)) continue;
      const last = lastOvertakeLap.get(pair);
      if (last !== undefined && lap - last <= 2) continue;
      reported.add(pair);
      lastOvertakeLap.set(pair, lap);
      events.unshift({ lap, message: `${b.attacker_code} → ${b.defender_code} 추월 성공` });
    }

    frames.push({
      race_name: raceName,
      lap,
      total_laps: totalLaps,
      track_status: status,
      battles,
      standings,
      events: events.slice(0, 8),
      time: obs[obs.length - 1].prediction_time,
    });
    prevStatus = status;
    prevLap = lap;
    prevTime = obs[obs.length - 1].prediction_time;
    prevStandings = standings;
    prevBattles = battles; // 바로 앞 장면의 배틀만 비교 (SC 동안 바뀐 순위는 추월로 보지 않음)
  }

  // 같은 랩 안의 장면에 소수 랩 위치를 붙인다 (그래프 가로축: 22, 22.2, 22.4 ...)
  for (let i = 0; i < frames.length; ) {
    let j = i;
    while (j < frames.length && frames[j].lap === frames[i].lap) j++;
    for (let k = i; k < j; k++) frames[k].lap_pos = frames[i].lap + (k - i) / (j - i);
    i = j;
  }

  return { race_name: raceName, frames };
}

// 확률을 저장해 두는 키 (같은 배틀이라도 관측 시각이 다르면 다른 예측)
export const probKey = (b: Pick<Battle, "battle_id" | "prediction_time">) =>
  `${b.battle_id}|${b.prediction_time}`;

// 받아 둔 확률을 장면에 채워 넣는다. 아직 못 받은 배틀은 pending 으로 남는다.
// keepLast: 실시간 모드에서 새 관측의 확률을 받기 전까지 같은 배틀의 직전 확률을 보여 준다 (화면 깜빡임 방지)
export function withProbabilities(
  replay: ReplayData,
  probs: Map<string, number | null>,
  keepLast = false,
): ReplayData {
  const latest = new Map<string, number | null>();
  if (keepLast) probs.forEach((v, k) => latest.set(k.split("|")[0], v)); // 넣은 순서 = 시간 순서
  return {
    ...replay,
    frames: replay.frames.map((f) => ({
      ...f,
      battles: f.battles.map((b) => {
        if (!b.pending) return b;
        const key = probKey(b);
        if (!probs.has(key)) {
          return keepLast && latest.has(b.battle_id)
            ? { ...b, probability: latest.get(b.battle_id) ?? null, pending: false }
            : b;
        }
        return { ...b, probability: probs.get(key) ?? null, pending: false };
      }),
    })),
  };
}

// 예시 데이터처럼 시각이 없을 때 쓰는 랩 시간 (초)
export const DEFAULT_LAP_SECONDS = 90;

// i번째 장면에서 다음 장면까지 실제 경기에서 흐른 시간 (밀리초)
export function realDelayMs(frames: LiveState[], i: number): number {
  const a = frames[i]?.time;
  const b = frames[i + 1]?.time;
  if (!a || !b) {
    const laps = Math.max(1, (frames[i + 1]?.lap ?? frames[i].lap + 1) - frames[i].lap);
    return laps * DEFAULT_LAP_SECONDS * 1000;
  }
  return Math.max(1000, Date.parse(b) - Date.parse(a));
}

// 경기의 대표 랩 시간 (초): 연속한 두 랩의 첫 장면 사이 시간의 중앙값. 트랙 지도에서 간격(초) → 거리 변환에 쓴다
export function estimateLapSeconds(frames: LiveState[]): number {
  const firstOfLap = new Map<number, number>();
  for (const f of frames) {
    if (f.time && f.track_status !== "NO_DATA" && !firstOfLap.has(f.lap)) firstOfLap.set(f.lap, Date.parse(f.time));
  }
  const laps: number[] = [];
  for (const [lap, t] of firstOfLap) {
    const next = firstOfLap.get(lap + 1);
    if (next !== undefined) laps.push((next - t) / 1000);
  }
  if (laps.length === 0) return DEFAULT_LAP_SECONDS;
  laps.sort((x, y) => x - y);
  return laps[Math.floor(laps.length / 2)];
}

// 시연용 재생: 랩 하나를 5초에 보여 주도록, 그 랩의 장면 수로 나눈 시간 (밀리초)
export const DEMO_LAP_MS = 5000;
export function demoDelayMs(frames: LiveState[], i: number): number {
  const lap = frames[i]?.lap;
  const n = frames.filter((f) => f.lap === lap).length || 1;
  return Math.max(700, DEMO_LAP_MS / n);
}
