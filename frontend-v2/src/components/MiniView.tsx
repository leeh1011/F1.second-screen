"use client";

import { useState, type CSSProperties } from "react";
import type { Battle, LiveEvent } from "@/types";
import { teamOfDriver, themeFor } from "@/lib/teams";

type MiniViewProps = {
  live: boolean;                 // 실시간 중계인지 (아니면 리플레이)
  raceName: string;
  lap: number;
  totalLaps: number;
  statusLabel: string;           // 정상 주행, 세이프티카 ...
  paused: string | null;         // 예측을 멈춘 이유
  battles: Battle[];             // 확률 높은 순 (최대 3개)
  prevProbability: (battleId: string) => number | null;
  pendingCount: number;
  lastEvent: LiveEvent | null;
  delaySec: number;
  season?: number;
  onSelect: (battleId: string) => void; // 배틀을 누르면 원래 화면에서 상세 열기
  onOpenFull: () => void;               // 원래 화면으로
  transparent?: boolean;                // 데스크톱 오버레이 앱: 창 배경을 투명하게, 투명도 조절
};

// 중계 화면 모서리에 띄워 두는 작은 창: 추월 확률만 간단히
function MiniView({
  live, raceName, lap, totalLaps, statusLabel, paused, battles, prevProbability,
  pendingCount, lastEvent, delaySec, season, onSelect, onOpenFull, transparent = false,
}: MiniViewProps) {
  // 배경 불투명도 (0.2~1). 오버레이 앱에서만 쓰고, 브라우저에 저장해 둔다
  const [alpha, setAlpha] = useState<number>(() => {
    try {
      return Number(window.localStorage.getItem("raceiq-mini-alpha")) || 0.55;
    } catch {
      return 0.55;
    }
  });
  function changeAlpha(v: number) {
    setAlpha(v);
    try {
      window.localStorage.setItem("raceiq-mini-alpha", String(v));
    } catch {
      /* 저장 못 해도 동작에는 문제없음 */
    }
  }

  return (
    <div
      className={`mini${transparent ? " mini-transparent" : ""}`}
      style={transparent ? ({ "--mini-alpha": alpha } as CSSProperties) : undefined}
    >
      <div className="mini-head">
        {live ? <span className="live-badge mini-badge">LIVE</span> : <span className="mini-tag">리플레이</span>}
        <span className="mini-race">{raceName}</span>
        <span className="mini-lap">
          {lap}<small>/{totalLaps}</small>
        </span>
      </div>

      {paused ? (
        <p className="mini-note">{statusLabel} · 예측 일시 중지</p>
      ) : battles.length === 0 ? (
        <p className="mini-note">{pendingCount > 0 ? "확률 계산 중..." : "붙어 있는 배틀이 없어요"}</p>
      ) : (
        <ol className="mini-list">
          {battles.map((b) => {
            const pct = b.probability === null ? null : Math.round(b.probability * 100);
            const prev = prevProbability(b.battle_id);
            const delta = pct !== null && prev !== null ? pct - Math.round(prev * 100) : 0;
            const color = themeFor(teamOfDriver(b.attacker_code, season)).accent;
            return (
              <li key={b.battle_id}>
                <button type="button" className="mini-row" style={{ "--accent": color } as CSSProperties}
                  onClick={() => onSelect(b.battle_id)}
                  aria-label={`${b.attacker_code}가 ${b.defender_code}를 3랩 안에 추월할 확률 ${pct ?? "계산 불가"}%, 상세 보기`}>
                  <span className="mini-who">
                    <span><b>{b.attacker_code}</b> → {b.defender_code}</span>
                    <small>P{b.attacker_position} · {b.gap.toFixed(1)}초</small>
                  </span>
                  <span className="mini-prob">
                    <span>{pct === null ? "–" : pct}<small>%</small></span>
                    {delta !== 0 && <i className={delta > 0 ? "up" : "down"}>{delta > 0 ? "▲" : "▼"}{Math.abs(delta)}</i>}
                  </span>
                  <span className="mini-meter"><i style={{ width: `${pct ?? 0}%` }} /></span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <div className="mini-foot">
        <span className="mini-event">
          {lastEvent ? `${lastEvent.lap}랩 · ${lastEvent.message}` : "3랩 안 추월 확률"}
          {live && delaySec > 0 && ` · 중계 ${delaySec}초 맞춤`}
        </span>
        {transparent && (
          <input
            type="range" min={0.2} max={1} step={0.05} value={alpha}
            onChange={(e) => changeAlpha(Number(e.target.value))}
            className="mini-alpha" aria-label="배경 불투명도"
          />
        )}
        <button type="button" className="mini-open" onClick={onOpenFull}>원래 화면 ↗</button>
      </div>
    </div>
  );
}

export default MiniView;
