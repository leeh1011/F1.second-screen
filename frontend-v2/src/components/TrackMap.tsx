"use client";

import { useEffect, useMemo, useState } from "react";
import type { Standing } from "@/types";
import { teamOfDriver, themeFor } from "@/lib/teams";
import type { TrackShape } from "@/lib/tracks";

type TrackMapProps = {
  standings: Standing[];
  battleCodes: string[];   // 강조할 배틀 중인 차
  labelCodes: string[];    // 이름을 띄울 차 (겹치지 않게 가장 확률 높은 배틀만)
  lapSeconds: number;      // 이 경기의 대표 랩 시간 (초): 간격(초) → 트랙 위 거리
  running: boolean;        // 재생 중이면 차들이 트랙을 따라 돈다
  durationMs: number;      // 한 바퀴 도는 데 걸리는 화면 시간 (밀리초)
  startFraction?: number;  // 이 장면이 랩의 어디쯤인지 (0~1): 선두가 출발선에서 이만큼 지난 곳에서 시작
  season?: number;
  track?: TrackShape | null; // 실제 서킷 모양 (없으면 개념용 모양)
};

const W = 1000;
const PAD = 50;
const UNKNOWN_GAP = 2; // 앞차와의 간격을 모를 때 가정하는 값 (초)

type Geometry = { h: number; d: string; at: (t: number) => { x: number; y: number }; real: boolean };

// 개념용 모양 (실제 서킷 정보가 없는 경기)
function conceptGeometry(): Geometry {
  const H = 520;
  const at = (t: number) => {
    const a = (((t % 1) + 1) % 1) * Math.PI * 2;
    const r = 1 + 0.18 * Math.sin(3 * a) - 0.12 * Math.cos(2 * a);
    return { x: (0.5 + r * 0.4 * Math.cos(a)) * W, y: (0.5 + r * 0.3 * Math.sin(a)) * H };
  };
  const d = Array.from({ length: 161 }, (_, i) => {
    const { x, y } = at(i / 160);
    return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ") + "Z";
  return { h: H, d, at, real: false };
}

// 실제 서킷: 화면 크기에 맞추고(세로로 길면 90도 돌림), 길이 기준으로 진행률 → 위치를 계산
function realGeometry(track: TrackShape): Geometry {
  let pts = track.points;
  const span = (ps: [number, number][]) => {
    const xs = ps.map((p) => p[0]);
    const ys = ps.map((p) => p[1]);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  };
  let b = span(pts);
  if (b.maxY - b.minY > b.maxX - b.minX) {
    pts = pts.map(([x, y]) => [y, -x]);
    b = span(pts);
  }
  const scale = (W - PAD * 2) / (b.maxX - b.minX);
  const h = Math.round((b.maxY - b.minY) * scale + PAD * 2);
  const xy = pts.map(([x, y]) => ({ x: (x - b.minX) * scale + PAD, y: (y - b.minY) * scale + PAD }));
  const closed = [...xy, xy[0]];
  const cum = [0];
  for (let i = 1; i < closed.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(closed[i].x - closed[i - 1].x, closed[i].y - closed[i - 1].y));
  }
  const total = cum[cum.length - 1];
  const at = (t: number) => {
    const dist = ((((t % 1) + 1) % 1) * total);
    let i = 1;
    while (i < cum.length - 1 && cum[i] < dist) i++;
    const f = (dist - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return { x: closed[i - 1].x + (closed[i].x - closed[i - 1].x) * f, y: closed[i - 1].y + (closed[i].y - closed[i - 1].y) * f };
  };
  const d = xy.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") + "Z";
  return { h, d, at, real: true };
}

// 순위표의 "앞차와 간격"을 차례로 더해 선두로부터 몇 초 뒤에 있는지 계산한다
function placeCars(standings: Standing[]) {
  let behind = 0;
  return standings.map((s, i) => {
    const known = i === 0 || s.gap_ahead !== null;
    if (i > 0) behind += s.gap_ahead ?? UNKNOWN_GAP;
    return { ...s, behind, estimated: !known };
  });
}

function TrackMap({
  standings, battleCodes, labelCodes, lapSeconds, running, durationMs, startFraction = 0, season, track,
}: TrackMapProps) {
  // 재생 중에는 0.1초마다 진행률을 올려 차들이 한 바퀴를 돈다 (장면이 바뀌면 key 로 다시 0부터)
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setElapsed((e) => e + 100), 100);
    return () => clearInterval(id);
  }, [running]);
  const lapProgress = startFraction + elapsed / Math.max(1, durationMs);

  const cars = placeCars(standings);
  const unknown = cars.filter((c) => c.estimated).length;
  // 실제 서킷 모양이 있으면 그걸로, 없으면 개념용 모양 (모양 계산은 트랙이 바뀔 때만)
  const geo = useMemo(() => (track ? realGeometry(track) : conceptGeometry()), [track]);
  const finish = geo.at(0);

  return (
    <figure className="track">
      <svg viewBox={`0 0 ${W} ${geo.h}`} className={`track-svg${geo.real ? " track-real" : ""}`} role="img"
        aria-label={`${track ? track.name : "트랙 개념도"}. 선두 ${cars[0]?.code ?? "-"} 기준으로 ${cars.length}대의 위치를 간격으로 표시`}>
        <path d={geo.d} className="track-edge" />
        <path d={geo.d} className="track-road" />
        <circle cx={finish.x} cy={finish.y} r={geo.real ? 9 : 12} className="track-finish-dot" />
        {cars.map((c) => {
          const { x, y } = geo.at(lapProgress - c.behind / lapSeconds);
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
        {track
          ? `${track.name} 실제 모양이에요 (OpenF1 위치 데이터). 차 위치는 좌표가 아니라 앞차와의 시간 간격으로 계산했고, 흰 점이 출발선이에요.`
          : "트랙 개념도예요. 실제 좌표가 아니라 앞차와의 시간 간격으로 위치를 그렸어요."}
        {unknown > 0 && ` 간격을 모르는 ${unknown}대는 ${UNKNOWN_GAP}초 뒤로 가정했어요.`}
      </figcaption>
    </figure>
  );
}

export default TrackMap;
