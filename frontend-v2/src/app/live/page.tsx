"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import LiveHeader from "@/components/LiveHeader";
import BattleCard from "@/components/BattleCard";
import StandingsTable from "@/components/StandingsTable";
import EventFeed from "@/components/EventFeed";
import ReplayControls, { DEMO_LAP_MS, type ReplaySpeed } from "@/components/ReplayControls";
import TrackMap from "@/components/TrackMap";
import TeamTheme from "@/components/TeamTheme";
import BattleDetail from "@/components/BattleDetail";
import AlertSettings from "@/components/AlertSettings";
import AlertToast from "@/components/AlertToast";
import { computeAlerts } from "@/lib/alerts";
import { requestNotificationPermission, showSystemNotification } from "@/lib/notify";
import {
  ApiError, DEFAULT_RACE, getLiveObservations, getReplay, predictBattle, raceNameOf, startLive,
  type LiveMeta,
} from "@/lib/api";
import LiveBar from "@/components/LiveBar";
import {
  buildRealReplay, estimateLapSeconds, probKey, realDelayMs, withProbabilities, type ApiObservation,
} from "@/lib/realReplay";
import { seasonOf, teamOfDriver } from "@/lib/teams";
import type { ReplayData } from "@/types";

export default function LivePage({
  searchParams,
}: {
  searchParams: Promise<{ race?: string; mode?: string }>;
}) {
  // 주소의 ?race=... 값 (없으면 기본 경기), ?mode=live 면 실시간 중계(시뮬레이션)
  const { race = DEFAULT_RACE, mode } = use(searchParams);
  const isLive = mode === "live";

  const [replay, setReplay] = useState<ReplayData | null>(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  // 세컨드 스크린이라 기본은 실제 경기 속도, 발표·시연할 때는 랩당 5초
  const [speed, setSpeed] = useState<ReplaySpeed>("real");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [missing, setMissing] = useState(false); // 재생할 수 없는 경기
  const [loadError, setLoadError] = useState<string | null>(null);    // 실제 경기 데이터를 못 받음
  const [predictError, setPredictError] = useState<string | null>(null); // 확률 요청 실패

  // 실제 경기: 배틀별 확률을 받아 두는 곳 (키: battle_id|prediction_time, 값: 확률 또는 계산 불가 null)
  const [probs, setProbs] = useState<Map<string, number | null>>(() => new Map());
  const requested = useRef(new Set<string>()); // 이미 요청한 키 (중복 요청 방지)
  const isReal = isLive || race !== "2024-bahrain";

  // 실시간 중계 상태
  const [liveMeta, setLiveMeta] = useState<LiveMeta | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveRun, setLiveRun] = useState(0); // 다시 시작할 때마다 1씩 늘려 폴링을 새로 시작

  // 추월 알림
  const [alertsOn, setAlertsOn] = useState(false);
  const [threshold, setThreshold] = useState(0.75);       // 이 확률 이상이면 알림
  const [permission, setPermission] =
    useState<NotificationPermission | "unsupported">("default");
  const sentKeys = useRef(new Set<string>());             // 이미 보낸 알림 (중복 방지)

  // 데이터 불러오기 (처음 한 번) - 리플레이
  useEffect(() => {
    if (isLive) return;
    async function load() {
      try {
        const data = await getReplay(race);
        if (data) setReplay(data);
        else setMissing(true);
      } catch (err) {
        setLoadError(err instanceof ApiError ? err.message : "데이터를 불러오지 못했어요.");
      }
    }
    load();
  }, [race, isLive]);

  // 실시간 중계: 5초마다 새로 들어온 관측만 받아 쌓고, 랩별 장면을 다시 만든다
  useEffect(() => {
    if (!isLive) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let since: string | null = null;
    let startedAt: string | null = null;
    let rows: ApiObservation[] = [];
    const seen = new Set<string>(); // 겹쳐 받은 관측 중복 제거
    let raceName = "";

    async function tick() {
      try {
        // 실제 라이브는 관측이 조금 늦게 도착할 수 있어 1분을 겹쳐서 받고 중복을 지운다
        const overlap = since ? new Date(Date.parse(since) - 60_000).toISOString() : null;
        let res = await getLiveObservations(overlap);
        // 누군가 시뮬레이션을 다시 시작했으면 처음부터 다시 받는다
        if (startedAt !== null && res.started_at !== startedAt) {
          rows = [];
          seen.clear();
          res = await getLiveObservations(null);
        }
        if (cancelled) return;
        startedAt = res.started_at;
        since = res.sim_time;
        for (const r of res.items) {
          const k = `${r.attacker_number}|${r.prediction_time}`;
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push(r);
        }
        if (!raceName) raceName = res.race_name || (await raceNameOf(res.race_id));
        const season = Number(raceName.slice(0, 4)) || new Date(res.sim_time).getUTCFullYear();
        const data = buildRealReplay(raceName, season, rows);
        setLiveMeta(res);
        setReplay(data);
        setFrameIndex(Math.max(0, data.frames.length - 1)); // 실시간은 항상 마지막 장면
        setLastUpdate(Date.now());
        setLiveError(null);
      } catch (err) {
        if (!cancelled) setLiveError(err instanceof ApiError ? err.message : "연결 실패");
      }
      if (!cancelled) timer = setTimeout(tick, 5000);
    }
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isLive, liveRun]);

  // 실시간 시뮬레이션 다시 시작 (시연용)
  async function restartLive(fromLap: number, liveSpeed: number) {
    try {
      await startLive(fromLap, liveSpeed);
      setLiveRun((n) => n + 1);
    } catch (err) {
      setLiveError(err instanceof ApiError ? err.message : "다시 시작하지 못했어요");
    }
  }

  // 실제 경기: 지금 장면과 다음 3장면의 확률을 미리 요청 (재생이 끊기지 않게)
  useEffect(() => {
    if (!replay) return;
    const targets = replay.frames
      .slice(frameIndex, frameIndex + 4)
      .flatMap((f) => f.battles)
      .filter((b) => b.pending && !requested.current.has(probKey(b)));
    if (targets.length === 0) return;
    targets.forEach((b) => requested.current.add(probKey(b)));

    async function fetchAll() {
      // 서버 부담을 줄이려고 6개씩 나눠 요청
      for (let i = 0; i < targets.length; i += 6) {
        const chunk = targets.slice(i, i + 6);
        const results = await Promise.all(
          chunk.map(async (b) => {
            try {
              return { key: probKey(b), value: await predictBattle(b), ok: true };
            } catch (err) {
              requested.current.delete(probKey(b)); // 실패한 건 다음에 다시 요청
              const status = err instanceof ApiError ? err.status : 0;
              setPredictError(
                status === 503
                  ? "백엔드 모델이 준비되지 않아 확률을 계산할 수 없어요."
                  : status === 0
                    ? "백엔드 서버에 연결하지 못했어요. 잠시 후 다시 시도해요."
                    : "확률을 받아 오는 중 오류가 났어요.",
              );
              return { key: probKey(b), value: null, ok: false };
            }
          }),
        );
        const ok = results.filter((r) => r.ok);
        if (ok.length > 0) {
          setPredictError(null);
          setProbs((prev) => {
            const next = new Map(prev);
            ok.forEach((r) => next.set(r.key, r.value));
            return next;
          });
        }
      }
    }
    fetchAll();
  }, [frameIndex, replay]);

  // 받아 온 확률을 채운 장면들 (예시 데이터는 그대로)
  const view = useMemo(
    () => (replay ? withProbabilities(replay, probs, isLive) : null),
    [replay, probs, isLive],
  );

  // 재생: 지금 장면에서 다음 장면까지 기다렸다가 넘긴다
  //  - 실제 경기 속도: 두 장면의 관측 시각 차이만큼 (랩 하나 약 1분 20초)
  //  - 시연용: 랩당 5초
  useEffect(() => {
    if (!playing || !replay) return;
    const lastIndex = replay.frames.length - 1;
    const delay = speed === "demo" ? DEMO_LAP_MS : realDelayMs(replay.frames, frameIndex);
    const id = setTimeout(() => {
      setFrameIndex((i) => Math.min(i + 1, lastIndex));
      if (frameIndex + 1 >= lastIndex) setPlaying(false); // 마지막 장면이면 멈춤
    }, delay);
    return () => clearTimeout(id);
  }, [playing, replay, frameIndex, speed]);

  // 장면이 바뀔 때마다 알릴 것이 있으면 시스템 알림 보내기
  useEffect(() => {
    if (frameIndex === 0 && !isLive) sentKeys.current.clear(); // 처음으로 돌아가면 다시 알릴 수 있게
    if (!alertsOn || !view) return;

    const prev = frameIndex > 0 ? view.frames[frameIndex - 1] : null;
    const alerts = computeAlerts(prev, view.frames[frameIndex], threshold);
    for (const a of alerts) {
      if (sentKeys.current.has(a.key)) continue;
      sentKeys.current.add(a.key);
      showSystemNotification(a.title, a.body, a.battleId ?? a.key);
    }
  }, [frameIndex, view, alertsOn, threshold, isLive]);

  // 알림 켜기/끄기 (켤 때 브라우저 권한을 물어봄)
  async function toggleAlerts() {
    if (alertsOn) {
      setAlertsOn(false);
      return;
    }
    const result = await requestNotificationPermission();
    setPermission(result);
    setAlertsOn(true); // 권한이 거부돼도 화면 안 알림은 동작
  }

  if (missing) {
    return (
      <div className="state-block">
        <p className="state-note">이 경기는 아직 리플레이를 준비하지 않았어요.</p>
        <Link href="/" className="btn btn-quiet">경기 다시 고르기</Link>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="state-block">
        <p className="state-note">실제 경기 데이터를 불러오지 못했어요. ({loadError})</p>
        <div className="hero-actions">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            다시 시도
          </button>
          <Link href="/live?race=2024-bahrain" className="btn btn-quiet">예시 리플레이 보기</Link>
        </div>
      </div>
    );
  }

  if (isLive && view && view.frames.length === 0) {
    return <p className="state-note">실시간 중계에 연결됐어요. 첫 관측이 들어오기를 기다리는 중...</p>;
  }

  if (!view) {
    return (
      <p className="state-note">
        {isReal
          ? "실제 경기 데이터를 불러오는 중... 서버가 잠들어 있었다면 최대 1분 정도 걸려요."
          : "불러오는 중..."}
      </p>
    );
  }

  const state = view.frames[frameIndex];

  // 지금 장면까지, 선택된 배틀의 랩별 확률·간격 기록 (아직 재생되지 않은 장면은 제외)
  const history = selectedId
    ? view.frames.slice(0, frameIndex + 1).flatMap((frame) =>
        frame.battles
          .filter((b) => b.battle_id === selectedId)
          .map((b) => ({
            lap: frame.lap,
            probability: b.probability === null ? null : Math.round(b.probability * 100),
            gap: b.gap,
          }))
      )
    : [];

  // 지금 장면에서 선택된 배틀 (추월 등으로 끝났으면 undefined)
  const selectedBattle = state.battles.find((b) => b.battle_id === selectedId);

  // 선택된 배틀이 처음 나온 기록 (끝난 뒤에도 누가 누구를 쫓았는지 알기 위해)
  const selectedOrigin = selectedId
    ? view.frames.flatMap((f) => f.battles).find((b) => b.battle_id === selectedId)
    : undefined;

  // 배틀이 끝났다면 그 결과 이벤트 (예: "HAM → RUS 추월 성공")
  const selectedOutcome =
    selectedOrigin && !selectedBattle
      ? state.events.find(
          (e) =>
            e.message.startsWith(`${selectedOrigin.attacker_code} → ${selectedOrigin.defender_code}`) &&
            e.message.includes("추월")
        ) ?? null
      : null;

  // SC·VSC·황색기에서는 모델이 예측하지 않는다 (학습에서도 제외한 상황)
  const PAUSE_REASON: Record<string, string> = {
    SC: "세이프티카 상황이라 예측을 잠시 멈췄어요.",
    VSC: "가상 세이프티카 상황이라 예측을 잠시 멈췄어요.",
    YELLOW: "옐로 플래그 구간이라 예측을 잠시 멈췄어요.",
    NO_DATA: "이 구간은 저장된 관측이 없어 예측을 잠시 멈췄어요.",
  };
  // 실시간: 2분 넘게 새 관측이 없으면 (중립화 구간 등) 예측을 멈춘 것으로 표시
  const stale = Boolean(
    isLive && liveMeta && state.time && !liveMeta.finished &&
      Date.parse(liveMeta.sim_time) - Date.parse(state.time) > 120_000,
  );
  const pauseReason = stale
    ? "지금은 관측이 들어오지 않아 예측을 잠시 멈췄어요 (세이프티카 등 중립화 구간일 수 있어요)."
    : PAUSE_REASON[state.track_status] ?? null;
  // 실시간: 아직 안 달린 랩까지 포함한 전체 랩 수는 서버가 알려 준다
  const headerState = {
    ...state,
    total_laps: isLive && liveMeta ? liveMeta.total_laps : state.total_laps,
    track_status: stale ? ("NO_DATA" as const) : state.track_status,
  };

  const prevState = frameIndex > 0 ? view.frames[frameIndex - 1] : null;

  // 다음 장면까지 시간과 이 경기의 대표 랩 시간 (트랙 개념도·남은 시간 표시용)
  const delayMs = speed === "demo" ? DEMO_LAP_MS : realDelayMs(view.frames, frameIndex);
  const lapSeconds = estimateLapSeconds(view.frames);

  // 이전 장면에서 같은 배틀의 확률 찾기 (없으면 null)
  function prevProbability(battleId: string): number | null {
    const prev = prevState?.battles.find((b) => b.battle_id === battleId);
    return prev?.probability ?? null;
  }

  // 지금 장면에서 새로 생긴 알림 (화면 안 알림용)
  const currentAlerts = alertsOn ? computeAlerts(prevState, state, threshold) : [];

  // 실제 경기: 이 장면의 확률을 아직 다 받지 못했으면 순위를 매기지 않고 기다린다
  const pendingCount = state.battles.filter((b) => b.pending).length;

  const top3 = state.battles
    .filter((b) => b.probability !== null)
    .sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0))
    .slice(0, 3);
  const battleCodes = top3.flatMap((b) => [b.attacker_code, b.defender_code]);

  // 선두 팀 색이 화면 전체의 테마가 된다
  const season = seasonOf(state.race_name);
  const leaderCode = state.standings[0]?.position === 1 ? state.standings[0].code : "";
  const leaderTeam = teamOfDriver(leaderCode, season);

  return (
    <div className="live">
      <TeamTheme team={leaderTeam} />
      <p className="mode-tag">
        <span className="mode-dot" aria-hidden="true" />
        {isLive
          ? liveMeta?.mode === "openf1"
            ? "실시간 중계 · OpenF1 실시간 데이터를 학습 때와 같은 방식으로 계산해 추월 확률을 보여 줘요"
            : liveMeta?.mode === "file"
              ? "실시간 파이프라인 테스트 · 지난 경기 원본을 실시간처럼 흘려 실제 라이브와 같은 경로로 계산해요"
              : "실시간 중계 (시뮬레이션) · 저장된 실제 경기를 서버 시계에 맞춰 흘려보내요. 데이터 소스만 바꾸면 실제 라이브가 돼요"
          : isReal
          ? "실제 경기 데이터 · 저장된 관측을 랩마다 재생하고, 추월 확률은 백엔드 모델에서 받아 와요"
          : "예시 리플레이 · 저장된 경기 기록을 실시간처럼 재생해요"}
      </p>
      <AlertSettings
        enabled={alertsOn}
        threshold={threshold}
        permission={permission}
        onToggle={toggleAlerts}
        onThresholdChange={setThreshold}
      />
      {/* 상세 패널이 열려 있으면 화면 안 알림이 패널을 가리지 않게 숨긴다 (시스템 알림은 그대로) */}
      {!selectedId && <AlertToast alerts={currentAlerts} onSelect={(id) => setSelectedId(id)} />}
      <LiveHeader liveState={headerState} />
      <div className="live-grid">
        <section aria-labelledby="battles-title">
          <h2 id="battles-title" className="section-title">추월 가능성이 높은 배틀</h2>
          {predictError && (
            <p className="pause-banner" role="alert">{predictError}</p>
          )}
          <p className="section-note">
            채워진 점이 추격차, 빈 점이 앞차예요. 색은 각 드라이버의 팀 색입니다.
          </p>
          {pauseReason ? (
            <>
              <p className="pause-banner" role="status">
                {pauseReason} 경기가 재개되면 다시 계산해요.
              </p>
              <div className="battle-list">
                {[...state.battles]
                  .sort((a, b) => a.gap - b.gap)
                  .map((b) => (
                    <BattleCard
                      key={b.battle_id}
                      battle={b}
                      prevProbability={null}
                      season={season}
                      onSelect={() => setSelectedId(b.battle_id)}
                      pausedLabel="경기 재개 후 다시 계산"
                    />
                  ))}
              </div>
            </>
          ) : pendingCount > 0 && (!isLive || top3.length === 0) ? (
            // 리플레이는 한 장면의 확률을 다 받은 뒤 보여 주고, 실시간은 받은 것부터 바로 보여 준다
            <p className="state-note" role="status">
              이 랩의 추월 확률을 계산하는 중이에요... ({state.battles.length - pendingCount}/{state.battles.length})
            </p>
          ) : top3.length === 0 ? (
            <p className="state-note">지금은 예측할 수 있는 배틀이 없어요.</p>
          ) : (
            <div className="battle-list">
              {top3.map((b, i) => (
                <BattleCard
                  key={b.battle_id}
                  battle={b}
                  prevProbability={prevProbability(b.battle_id)}
                  featured={i === 0}
                  season={season}
                  onSelect={() => setSelectedId(b.battle_id)}
                />
              ))}
            </div>
          )}
        </section>
        <div className="live-side">
          <section aria-labelledby="track-title">
            <h2 id="track-title" className="section-title">트랙</h2>
            <TrackMap
              key={isLive ? `live-${state.lap}-${stale}` : `${frameIndex}-${playing}-${speed}`}
              standings={state.standings}
              battleCodes={battleCodes}
              labelCodes={top3[0] ? [top3[0].attacker_code, top3[0].defender_code] : []}
              lapSeconds={lapSeconds}
              running={isLive ? !stale && !liveMeta?.finished : playing && frameIndex < view.frames.length - 1}
              durationMs={isLive ? (lapSeconds * 1000) / (liveMeta?.speed ?? 1) : delayMs}
              season={season}
            />
          </section>
          <section aria-labelledby="standings-title">
            <h2 id="standings-title" className="section-title">순위</h2>
            {isReal && (
              <p className="section-note">
                실제 데이터는 앞뒤 차와 가까이 붙은 차만 관측돼서 일부 순위가 비어 있을 수 있어요.
              </p>
            )}
            <StandingsTable standings={state.standings} battleCodes={battleCodes} season={season} />
          </section>
          <section aria-labelledby="events-title">
            <h2 id="events-title" className="section-title">최근 이벤트</h2>
            <EventFeed events={state.events} />
          </section>
        </div>
      </div>
      {isLive ? (
        <LiveBar meta={liveMeta} lastUpdate={lastUpdate} error={liveError} onRestart={restartLive} />
      ) : (
      <ReplayControls
        playing={playing}
        frameIndex={frameIndex}
        totalFrames={view.frames.length}
        laps={view.frames.map((f) => f.lap)}
        speed={speed}
        delayMs={delayMs}
        onSpeedChange={setSpeed}
        onSeek={(i) => setFrameIndex(Math.max(0, Math.min(view.frames.length - 1, i)))}
        onTogglePlay={() => setPlaying((p) => !p)}
        onReset={() => {
          setPlaying(false);
          setFrameIndex(0);
        }}
      />
      )}
      {selectedId && (
        <BattleDetail
          battleId={selectedId}
          battle={selectedBattle}
          season={season}
          attackerCode={selectedOrigin?.attacker_code ?? ""}
          defenderCode={selectedOrigin?.defender_code ?? ""}
          outcome={selectedOutcome}
          pauseReason={pauseReason}
          history={history}
          lap={state.lap}
          playing={playing}
          atEnd={frameIndex === view.frames.length - 1}
          onTogglePlay={() => setPlaying((p) => !p)}
          onClose={() => setSelectedId(null)}
          live={isLive}
        />
      )}
    </div>
  );
}
