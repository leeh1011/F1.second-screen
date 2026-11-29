"use client";

import { useEffect, useState } from "react";

export type ReplaySpeed = "real" | "demo";

// 시연용: 랩 하나를 몇 초에 보여 줄지
export const DEMO_LAP_MS = 5000;

type ReplayControlsProps = {
  playing: boolean;
  frameIndex: number;
  totalFrames: number;
  laps: number[];           // 장면별 랩 번호 (점에 표시)
  speed: ReplaySpeed;
  delayMs: number;          // 지금 장면에서 다음 장면까지 기다리는 시간
  onTogglePlay: () => void;
  onReset: () => void;
  onSeek: (index: number) => void;
  onSpeedChange: (speed: ReplaySpeed) => void;
  onOpenMini?: () => void; // 작은 창으로 띄우기
};

// 다음 랩까지 남은 시간 (재생 중에만, 장면이 바뀌면 key 로 다시 시작)
function Countdown({ ms }: { ms: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setElapsed((e) => e + 1000), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.ceil((ms - elapsed) / 1000));
  const text = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : `${left}초`;
  return <span className="replay-next">다음 랩까지 {text}</span>;
}

function ReplayControls({
  playing, frameIndex, totalFrames, laps, speed, delayMs,
  onTogglePlay, onReset, onSeek, onSpeedChange, onOpenMini,
}: ReplayControlsProps) {
  const atEnd = frameIndex === totalFrames - 1;

  return (
    <div className="replay" role="group" aria-label="리플레이 컨트롤">
      <div className="replay-row">
        <button className="replay-play" onClick={onTogglePlay} disabled={atEnd}>
          {playing && !atEnd ? "일시정지" : "재생"}
        </button>
        <button className="replay-nav" onClick={() => onSeek(frameIndex - 1)} disabled={frameIndex === 0}
          aria-label="이전 랩">◀</button>
        <button className="replay-nav" onClick={() => onSeek(frameIndex + 1)} disabled={atEnd}
          aria-label="다음 랩">▶</button>
        <div className="replay-steps">
          {Array.from({ length: totalFrames }, (_, i) => (
            <button
              key={i}
              type="button"
              className={`replay-step${i <= frameIndex ? " replay-step-on" : ""}`}
              onClick={() => onSeek(i)}
              aria-label={`${laps[i]}랩으로 이동`}
              aria-current={i === frameIndex ? "step" : undefined}
            />
          ))}
        </div>
        <span className="replay-count">{frameIndex + 1}/{totalFrames}</span>
        <button className="replay-reset" onClick={onReset}>처음으로</button>
      </div>
      <div className="replay-row replay-sub">
        <div className="replay-speed" role="radiogroup" aria-label="재생 속도">
          <button role="radio" aria-checked={speed === "real"}
            className={`replay-speed-btn${speed === "real" ? " is-on" : ""}`} onClick={() => onSpeedChange("real")}>
            실제 경기 속도
          </button>
          <button role="radio" aria-checked={speed === "demo"}
            className={`replay-speed-btn${speed === "demo" ? " is-on" : ""}`} onClick={() => onSpeedChange("demo")}>
            시연용 · 랩당 {DEMO_LAP_MS / 1000}초
          </button>
        </div>
        {playing && !atEnd && <Countdown key={`${frameIndex}-${speed}`} ms={delayMs} />}
        {onOpenMini && (
          <button type="button" className="replay-speed-btn mini-launch" onClick={onOpenMini}>
            작은 창으로 띄우기
          </button>
        )}
      </div>
    </div>
  );
}

export default ReplayControls;
