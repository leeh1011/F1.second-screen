import type { CSSProperties } from "react";
import type { Battle } from "@/types";
import TyreMark from "./TyreMark";
import { teamOfDriver, themeFor } from "@/lib/teams";

type BattleCardProps = {
  battle: Battle;
  prevProbability: number | null;
  prevGap?: number | null; // 직전 장면의 같은 배틀 간격 (줄어드는지/벌어지는지 표시)
  featured?: boolean; // 가장 확률이 높은 배틀은 확률 블록이 팀 색으로 꽉 찬다
  season?: number; // 드라이버 코드 → 팀 매핑에 쓰는 시즌
  onSelect?: () => void; // "자세히"를 눌렀을 때 (없으면 버튼을 숨김)
  pausedLabel?: string; // SC 등으로 예측을 멈췄을 때 보여 줄 이유
};

// 간격 게이지: 0~2.5초를 세 구간으로 나눈다 (색은 카드의 팀 색 한 가지를 진하기만 바꿔 쓴다)
const GAUGE_SECONDS = 2.5;
const ZONES = [
  { key: "attack", label: "공격", to: 0.5 },  // 바로 뒤에 붙음
  { key: "drs", label: "DRS", to: 1.0 },      // 1초 안: DRS 사용 가능 범위
  { key: "chase", label: "추격", to: 2.5 },   // 따라가는 중
] as const;

function BattleCard({
  battle, prevProbability, prevGap = null, featured = false, season, onSelect, pausedLabel,
}: BattleCardProps) {
  const {
    attacker_code, defender_code, attacker_position,
    gap, attacker_tyre, defender_tyre, probability, pending,
  } = battle;

  const defenderPosition = attacker_position - 1;

  // 카드 안의 강조색은 추격차 팀 색, 앞차는 앞차 팀 색
  const att = themeFor(teamOfDriver(attacker_code, season));
  const def = themeFor(teamOfDriver(defender_code, season));
  const colors = {
    "--accent": att.accent,
    "--on-accent": att.on,
    "--def": def.accent,
  } as CSSProperties;

  // 확률은 0~100 정수로 보여 주고, 직전 장면과의 차이(%p)를 계산한다.
  const percent = probability === null ? null : Math.round(probability * 100);
  const prevPercent = prevProbability === null ? null : Math.round(prevProbability * 100);
  const delta = percent !== null && prevPercent !== null ? percent - prevPercent : 0;

  // 간격 게이지: 지금 간격의 위치(0~100%)와 구간, 직전 장면 대비 변화
  const markPct = (Math.min(gap, GAUGE_SECONDS) / GAUGE_SECONDS) * 100;
  const zone = ZONES.find((z) => gap <= z.to) ?? null;
  const zoneText = zone ? `${zone.label} 범위` : "2.5초 이상";
  const gapDelta = prevGap === null || prevGap === undefined ? null : gap - prevGap;
  const showDelta = gapDelta !== null && Math.abs(gapDelta) >= 0.05;

  return (
    <article className={`battle${featured ? " battle-featured" : ""}`} style={colors}>
      <div className="battle-main">
        <div className="battle-who">
          <div className="who">
            <span className="tag tag-att">
              <span className="sr-only">추격</span>
              <span className="tag-pos">P{attacker_position}</span>
              <span className="tag-code">{attacker_code}</span>
            </span>
            <TyreMark tyre={attacker_tyre} />
          </div>
          <div className="who who-def">
            <span className="tag tag-def">
              <span className="sr-only">앞차</span>
              <span className="tag-code">{defender_code}</span>
              <span className="tag-pos">P{defenderPosition}</span>
            </span>
            <TyreMark tyre={defender_tyre} />
          </div>
        </div>

        <div
          className="gauge"
          role="img"
          aria-label={`${attacker_code}와 ${defender_code}의 간격 ${gap.toFixed(1)}초, ${zoneText}${
            showDelta ? `, 직전보다 ${Math.abs(gapDelta!).toFixed(1)}초 ${gapDelta! < 0 ? "줄어듦" : "벌어짐"}` : ""
          }`}
        >
          <div className="gauge-top">
            <span className="gauge-value">
              {gap.toFixed(1)}<small>초</small>
            </span>
            <span className={`gauge-zone${zone ? ` gauge-zone-${zone.key}` : ""}`}>{zoneText}</span>
            {showDelta && (
              <span className={`gauge-delta${gapDelta! < 0 ? " gauge-closing" : ""}`}>
                {gapDelta! < 0 ? "▼" : "▲"} {Math.abs(gapDelta!).toFixed(1)}초 {gapDelta! < 0 ? "줄어드는 중" : "벌어지는 중"}
              </span>
            )}
          </div>
          <div className="gauge-bar" aria-hidden="true">
            {ZONES.map((z, i) => {
              const from = i === 0 ? 0 : ZONES[i - 1].to;
              return (
                <span
                  key={z.key}
                  className={`gauge-seg gauge-seg-${z.key}${zone?.key === z.key ? " is-now" : ""}`}
                  style={{ width: `${((z.to - from) / GAUGE_SECONDS) * 100}%` }}
                >
                  {z.label}
                </span>
              );
            })}
            <span className="gauge-mark" style={{ left: `${markPct}%` }} />
          </div>
          <div className="gauge-scale" aria-hidden="true">
            <span style={{ left: "0%" }}>0</span>
            <span style={{ left: "20%" }}>0.5</span>
            <span style={{ left: "40%" }}>1.0</span>
            <span style={{ left: "100%" }}>2.5초</span>
          </div>
        </div>
      </div>

      <div className={`battle-prob${percent === null ? " battle-prob-na" : ""}`}>
        {percent === null ? (
          pending ? (
            <>
              <span className="prob-na prob-paused">계산 중</span>
              <span className="prob-label">모델 예측을 받아 오는 중</span>
            </>
          ) : pausedLabel ? (
            <>
              <span className="prob-na prob-paused">예측 중지</span>
              <span className="prob-label">{pausedLabel}</span>
            </>
          ) : (
            <>
              <span className="prob-na">계산 불가</span>
              <span className="prob-label">데이터가 부족해요 (0%와 다름)</span>
            </>
          )
        ) : (
          <>
            <span className="prob-value">
              {percent}
              <span className="prob-unit">%</span>
            </span>
            <span className="prob-meter" aria-hidden="true">
              <i style={{ width: `${percent}%` }} />
            </span>
            <span className="prob-label">3랩 내 추월 확률</span>
            {delta !== 0 && (
              <span
                className="prob-delta"
                aria-label={`직전 장면보다 ${Math.abs(delta)}%p ${delta > 0 ? "상승" : "하락"}`}
              >
                {delta > 0 ? "▲" : "▼"} {Math.abs(delta)}%p
              </span>
            )}
          </>
        )}
        {onSelect && (
          <button type="button" className="battle-open" onClick={onSelect}>
            자세히
          </button>
        )}
      </div>
    </article>
  );
}

export default BattleCard;
