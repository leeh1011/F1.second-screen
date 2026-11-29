export type Driver = {
  id: number;
  code: string; // 표시용 코드 (VER, NOR 등)
  name: string;
  team: string;
  number: number;
};

// 타이어 정보
export type Tyre = {
  compound: "SOFT" | "MEDIUM" | "HARD" | "UNKNOWN"; // UNKNOWN: 실제 데이터에 타이어 정보가 없을 때
  age: number; // 사용한 랩 수
};

// 배틀 한 개 (한 관측 시점 기준)
export type Battle = {
  battle_id: string;
  prediction_time: string; // 관측 시각
  lap: number;
  attacker_code: string;   // 공격자 (VER, NOR 등)
  defender_code: string;   // 수비자
  attacker_position: number;
  gap: number;             // 공격자-수비자 간격(초)
  attacker_tyre: Tyre;
  defender_tyre: Tyre;
  probability: number | null; // 3랩 이내 추월 확률(0~1), 계산 불가면 null
  pending?: boolean;          // 실제 데이터: 확률을 아직 받아 오는 중
};

// 라이브 화면 한 장면
export type LiveState = {
  race_name: string;
  lap: number;
  total_laps: number;
  track_status: "GREEN" | "SC" | "VSC" | "YELLOW" | "NO_DATA"; // NO_DATA: 실제 데이터에 관측이 없는 구간
  battles: Battle[];
  standings: Standing[];
  events: LiveEvent[];
};

//순위표 한 줄
export type Standing={
  position: number;
  code:string;
  gap_ahead:number|null;
  tyre:Tyre;
};

// 최근 이벤트 한 줄
export type LiveEvent = {
  lap: number;
  message: string;
};

// 리플레이 데이터: 장면(LiveState)을 시간 순서대로 모은 것
export type ReplayData = {
  race_name: string;
  frames: LiveState[];
};

// 시작 화면에 보여 줄 리플레이 경기 목록의 한 줄
export type ReplaySummary = {
  id: string;          // 주소에 쓰는 경기 id (예: 2024-bahrain)
  race_name: string;
  laps: string;        // 재생 구간 (예: 22~27랩)
  summary: string;     // 한 줄 설명
  available: boolean;  // 지금 재생할 수 있는지
  source?: "mock" | "api"; // mock: 예시 데이터, api: 백엔드 실제 데이터
  note?: string;       // 주의 문구 (예: 모델 보정에 쓴 경기)
};
