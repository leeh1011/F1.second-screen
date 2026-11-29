"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Standing } from "@/types";
import { teamOfDriver, themeFor } from "@/lib/teams";
import type { TrackShape } from "@/lib/tracks";

type TrackMapProps = {
  standings: Standing[];
  battleCodes: string[];   // 강조할 배틀 중인 차
  labelCodes: string[];    // 이름을 띄울 차 (겹치지 않게 가장 확률 높은 배틀만)
  lapSeconds: number;      // 이 경기의 대표 랩 시간 (초): 간격(초) → 트랙 위 거리
  // 경기 시계: 장면이 바뀔 때마다 기준점을 새로 주고, 그 사이는 rate 배속으로 흘러간다
  raceMs: number;          // 지금 장면의 경기 시각 (밀리초)
  lapStartMs: number;      // 선두가 지금 랩을 시작한 경기 시각 (밀리초)
  rate: number;            // 화면 1ms 당 경기 시간 (멈춤 0, 실제 속도 1, 시연용은 더 빠르게)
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
  standings, battleCodes, labelCodes, lapSeconds, raceMs, lapStartMs, rate, season, track,
}: TrackMapProps) {
  const lapMs = Math.max(1, lapSeconds * 1000);
  const cars = placeCars(standings);

  // 장면이 바뀔 때 기준점만 갈아 끼우고, 화면은 끊기지 않게 매 프레임 이어서 움직인다
  const anchor = useRef({ raceMs, lapStartMs, rate, at: 0 });
  const targets = useRef(cars);
  useEffect(() => {
    anchor.current = { raceMs, lapStartMs, rate, at: performance.now() };
  }, [raceMs, lapStartMs, rate]);
  useEffect(() => {
    targets.current = cars;
  });

  // 차별 표시 위치(0~1 진행률). 목표 위치로 부드럽게 따라가고, 크게 튀면(장면 이동) 바로 옮긴다
  const [shown, setShown] = useState<Record<string, number>>({});
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= 33) {
        last = now;
        const a = anchor.current;
        const race = a.raceMs + (now - (a.at || now)) * a.rate;
        const leader = (race - a.lapStartMs) / lapMs;
        setShown((prev) => {
          const next: Record<string, number> = {};
          for (const c of targets.current) {
            const goal = leader - c.behind / lapSeconds;
            const cur = prev[c.code];
            if (cur === undefined) {
              next[c.code] = goal;
              continue;
            }
            const diff = ((((goal - cur) % 1) + 1.5) % 1) - 0.5; // 한 바퀴를 넘는 차이는 짧은 쪽으로
            next[c.code] = Math.abs(diff) > 0.2 ? goal : cur + diff * 0.15;
          }
          return next;
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [lapMs, lapSeconds]);

  const unknown = cars.filter((c) => c.estimated).length;
  // 실제 서킷 모양이 있으면 그걸로, 없으면 개념용 모양 (모양 계산은 트랙이 바뀔 때만)
  const geo = useMemo(() => (track ? realGeometry(track) : conceptGeometry()), [track]);
  // 출발선: 트랙 진행 방향에 수직으로 놓인 체커기 무늬 직사각형
  const finish = geo.at(0);
  const ahead = geo.at(0.003);
  const finishAngle = (Math.atan2(ahead.y - finish.y, ahead.x - finish.x) * 180) / Math.PI;
  const cell = geo.real ? 10 : 11;         // 체커 한 칸 크기 (트랙 폭보다 넓게 보이도록)
  const across = 6;                        // 트랙을 가로지르는 칸 수

  return (
    <figure className="track">
      <svg viewBox={`0 0 ${W} ${geo.h}`} className={`track-svg${geo.real ? " track-real" : ""}`} role="img"
        aria-label={`${track ? track.name : "트랙 개념도"}. 선두 ${cars[0]?.code ?? "-"} 기준으로 ${cars.length}대의 위치를 간격으로 표시`}>
        <path d={geo.d} className="track-edge" />
        <path d={geo.d} className="track-road" />
        <g
          className="track-finish-line"
          transform={`translate(${finish.x} ${finish.y}) rotate(${finishAngle})`}
          aria-label="출발선"
        >
          {/* 진행 방향(x)으로 2칸, 트랙을 가로질러(y) across 칸 */}
          {Array.from({ length: 2 * across }, (_, i) => {
            const col = i % 2;
            const row = Math.floor(i / 2);
            return (
              <rect
                key={i}
                x={(col - 1) * cell}
                y={(row - across / 2) * cell}
                width={cell}
                height={cell}
                className={(col + row) % 2 === 0 ? "track-check-light" : "track-check-dark"}
              />
            );
          })}
          <rect
            x={-cell} y={(-across / 2) * cell} width={cell * 2} height={cell * across}
            className="track-check-frame"
          />
        </g>
        {cars.map((c) => {
          const { x, y } = geo.at(shown[c.code] ?? (raceMs - lapStartMs) / lapMs - c.behind / lapSeconds);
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
          ? `${track.name} 실제 모양이에요 (OpenF1 위치 데이터). 차 위치는 좌표가 아니라 앞차와의 시간 간격으로 계산했고, 체커 무늬가 출발선이에요.`
          : "트랙 개념도예요. 실제 좌표가 아니라 앞차와의 시간 간격으로 위치를 그렸어요."}
        {unknown > 0 && ` 간격을 모르는 ${unknown}대는 ${UNKNOWN_GAP}초 뒤로 가정했어요.`}
      </figcaption>
    </figure>
  );
}

export default TrackMap;
