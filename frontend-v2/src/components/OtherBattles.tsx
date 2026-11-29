"use client";

import type { CSSProperties } from "react";
import type { Battle } from "@/types";
import { teamOfDriver, themeFor } from "@/lib/teams";

type OtherBattlesProps = {
  battles: Battle[];               // 상위 3개를 뺀 나머지 후보 (확률 높은 순, 계산 불가는 뒤)
  prevProbability: (battleId: string) => number | null;
  season?: number;
  open: boolean;
  onToggle: () => void;
  onSelect: (battleId: string) => void;
};

// 상위 3개 아래에 접어 두는 나머지 배틀 후보 목록 (한 줄씩 간단히)
function OtherBattles({ battles, prevProbability, season, open, onToggle, onSelect }: OtherBattlesProps) {
  if (battles.length === 0) return null;
  return (
    <div className="others">
      <button type="button" className="others-toggle" onClick={onToggle} aria-expanded={open}>
        {open ? "나머지 후보 접기" : `나머지 후보 ${battles.length}개 더 보기`}
        <span aria-hidden="true">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <ol className="others-list" start={4}>
          {battles.map((b, i) => {
            const pct = b.probability === null ? null : Math.round(b.probability * 100);
            const prev = prevProbability(b.battle_id);
            const delta = pct !== null && prev !== null ? pct - Math.round(prev * 100) : 0;
            const color = themeFor(teamOfDriver(b.attacker_code, season)).accent;
            return (
              <li key={b.battle_id}>
                <button
                  type="button"
                  className="others-row"
                  style={{ "--accent": color } as CSSProperties}
                  onClick={() => onSelect(b.battle_id)}
                  aria-label={`${i + 4}위 후보, ${b.attacker_code}가 ${b.defender_code}를 추격, 간격 ${b.gap.toFixed(1)}초, 확률 ${pct ?? "계산 불가"}, 상세 보기`}
                >
                  <span className="others-rank">{i + 4}</span>
                  <span className="others-who">
                    <small>P{b.attacker_position}</small> <b>{b.attacker_code}</b> → {b.defender_code}
                  </span>
                  <span className="others-gap">{b.gap.toFixed(1)}초</span>
                  <span className="others-meter" aria-hidden="true"><i style={{ width: `${pct ?? 0}%` }} /></span>
                  <span className="others-prob">
                    {b.pending ? "계산 중" : pct === null ? "계산 불가" : pct === 0 && (b.probability ?? 0) > 0 ? "<1%" : `${pct}%`}
                    {delta !== 0 && <i className={delta > 0 ? "up" : "down"}>{delta > 0 ? "▲" : "▼"}{Math.abs(delta)}</i>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export default OtherBattles;
