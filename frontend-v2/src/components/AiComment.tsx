"use client";

import { useEffect, useState } from "react";
import { getCommentary, type Commentary } from "@/lib/api";
import type { Battle } from "@/types";

type AiCommentProps = {
  battle: Battle;
  showFacts?: boolean; // 상세 패널에서는 근거도 보여 준다
};

// 배틀 한 장면에 대한 AI 해설 (같은 배틀은 랩마다 한 번만 요청: 부모가 key 로 다시 만든다)
function AiComment({ battle, showFacts = false }: AiCommentProps) {
  const [data, setData] = useState<Commentary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await getCommentary(battle);
        if (!cancelled) setData(res);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
    // 랩이 바뀔 때만 새 해설 (같은 랩 안의 관측 갱신은 무시)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [battle.battle_id, battle.lap]);

  if (failed) return null; // 해설은 부가 기능이라 실패하면 조용히 숨긴다

  return (
    <div className="ai-comment" aria-live="polite">
      <p className="ai-comment-head">
        <span className="ai-comment-tag">{data?.source === "gemini" ? "AI 해설" : "자동 해설"}</span>
        <span className="ai-comment-src">
          {data ? (data.source === "gemini" ? "Gemini · 모델 근거로 생성" : "규칙 기반 · 모델 근거로 생성") : "만드는 중..."}
        </span>
      </p>
      <p className="ai-comment-text">{data ? data.text : " "}</p>
      {showFacts && data && (
        <ul className="ai-comment-facts">
          {data.facts.map((f) => <li key={f}>{f}</li>)}
        </ul>
      )}
    </div>
  );
}

export default AiComment;
