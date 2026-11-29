"use client";

import { useEffect, useState } from "react";
import type { LiveMeta } from "@/lib/api";

type LiveBarProps = {
  meta: LiveMeta | null;
  lastUpdate: number | null; // 마지막으로 응답을 받은 시각 (Date.now())
  error: string | null;
  onRestart: (fromLap: number, speed: number) => void;
};

function fmt(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${h > 0 ? `${h}:` : ""}${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

// 실시간 화면 아래 막대: 진행 시간, 갱신 상태, 시연 컨트롤
function LiveBar({ meta, lastUpdate, error, onRestart }: LiveBarProps) {
  // 1초마다 "몇 초 전 갱신"을 다시 그린다
  const [now, setNow] = useState(() => lastUpdate ?? 0);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const elapsed = meta ? (Date.parse(meta.sim_time) - Date.parse(meta.race_start)) / 1000 : 0;
  const simulated = !meta || meta.mode === "simulated";
  const label = meta?.mode === "openf1" ? "OpenF1 실시간" : meta?.mode === "file" ? "파이프라인 테스트" : "시뮬레이션";
  const ago = lastUpdate && now ? Math.max(0, Math.round((now - lastUpdate) / 1000)) : null;

  return (
    <div className="replay live-bar" role="group" aria-label="실시간 중계 상태">
      <div className="replay-row">
        <span className={`live-badge${meta?.finished ? " live-badge-off" : ""}`}>
          {meta?.finished ? "중계 종료" : "LIVE"}
        </span>
        <span className="live-info">
          {label} · {meta ? (simulated ? `${meta.from_lap}랩부터 ${fmt(elapsed)} 진행` : `경기 ${fmt(elapsed)} 진행`) : "연결 중"}
          {meta && meta.speed !== 1 && ` · ${meta.speed}배속`}
        </span>
        <span className="live-info live-ago" role="status">
          {error ? `연결 끊김 · 다시 시도 중 (${error})` : ago === null ? "" : `${ago}초 전 갱신`}
        </span>
      </div>
      {simulated && (
      <div className="replay-row replay-sub">
        <div className="replay-speed">
          <button className="replay-speed-btn" onClick={() => onRestart(1, 1)}>
            처음부터 · 실제 속도
          </button>
          <button className="replay-speed-btn" onClick={() => onRestart(20, 10)}>
            시연용 · 20랩부터 10배속
          </button>
        </div>
        <span className="replay-next">다시 시작하면 지금 보고 있는 모든 사람의 화면이 함께 바뀌어요</span>
      </div>
      )}
    </div>
  );
}

export default LiveBar;
