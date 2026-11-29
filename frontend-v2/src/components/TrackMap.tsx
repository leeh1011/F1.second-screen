"use client";

import { useEffect, useState } from "react";
import type { Standing } from "@/types";
import { teamOfDriver, themeFor } from "@/lib/teams";

type TrackMapProps = {
  standings: Standing[];
  battleCodes: string[];   // 강조할 배틀 중인 차
  labelCodes: string[];    // 이름을 띄울 차 (겹치지 않게 가장 확률 높은 배틀만)
  lapSeconds: number;      // 이 경기의 대표 랩 시간 (초): 간격(초) → 트랙 위 거리
  running: boolean;        // 재생 중이면 차들이 트랙을 따라 돈다
  durationMs: number;      // 이 장면이 화면에 머무는 시간 (= 한 바퀴 도는 시간)
  season?: number;
};

const W = 1000;
const H = 520;
const UNKNOWN_GAP = 2; // 앞차와의 간격을 모를 때 가정하는 값 (초)

// 트랙 모양 (개념도): t = 0~1 진행률 → 화면 좌표. 실제 서킷 모양이 아니다.
function pointAt(t: number) {
  const a = ((t % 1) + 1) % 1 * Math.PI * 2;
  const r = 1 + 0.18 * Math.sin(3 * a) - 0.12 * Math.cos(2 * a);
  return { x: (0.5 + r * 0.4 * Math.cos(a)) * W, y: (0.5 + r * 0.3 * Math.sin(a)) * H };
}

const TRACK_D =
  Array.from({ length: 161 }, (_, i) => {
    const { x, y } = pointAt(i / 160);
    return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ") + "Z";

// 순위표의 "앞차와 간격"을 차례로 더해 선두로부터 몇 초 뒤에 있는지 계산한다
function placeCars(standings: Standing[]) {
  let behind = 0;
  return standings.map((s, i) => {
    const known = i === 0 || s.gap_ahead !== null;
    if (i > 0) behind += s.gap_ahead ?? UNKNOWN_GAP;
    return { ...s, behind, estimated: !known };
  });
}

function TrackMap({ standings, battleCodes, labelCodes, lapSeconds, running, durationMs, season }: TrackMapProps) {
  // 재생 중에는 0.1초마다 진행률을 올려 차들이 한 바퀴를 돈다 (장면이 바뀌면 key 로 다시 0부터)
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setElapsed((e) => e + 100), 100);
    return () => clearInterval(id);
  }, [running]);
  const lapProgress = Math.min(1, elapsed / Math.max(1, durationMs));

  const cars = placeCars(standings);
  const unknown = cars.filter((c) => c.estimated).length;
  const finish = pointAt(0);

  return (
    <figure className="track">
      <svg viewBox={`0 0 ${W} ${H}`} className="track-svg" role="img"
        aria-label={`트랙 개념도. 선두 ${cars[0]?.code ?? "-"} 기준으로 ${cars.length}대의 위치를 간격으로 표시`}>
        <path d={TRACK_D} className="track-edge" />
        <path d={TRACK_D} className="track-road" />
        <line x1={finish.x - 26} y1={finish.y} x2={finish.x + 26} y2={finish.y} className="track-finish" />
        {cars.map((c) => {
          const { x, y } = pointAt(lapProgress - c.behind / lapSeconds);
          const battle = battleCodes.includes(c.code);
          const leader = c.position === cars[0].position;
          const color = themeFor(teamOfDriver(c.code, season)).accent;
          return (
            <g key={c.code} className="track-car" style={{ transform: `translate(${x}px, ${y}px)` }}>
              <title>{`P${c.position} ${c.code}${c.estimated ? " (간격 추정)" : ""}`}</title>
              <circle r={battle ? 15 : 10} fill={color}
                className={`${battle ? "track-dot-battle" : ""}${c.estimated ? " track-dot-est" : ""}`} />
              {(labelCodes.includes(c.code) || leader) && (
                <text y={-22} textAnchor="middle" className="track-label">{c.code}</text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="track-note">
        트랙 개념도예요. 실제 좌표가 아니라 앞차와의 시간 간격으로 위치를 그렸어요.
        {unknown > 0 && ` 간격을 모르는 ${unknown}대는 ${UNKNOWN_GAP}초 뒤로 가정했어요.`}
      </figcaption>
    </figure>
  );
}

export default TrackMap;
