import Link from "next/link";
import BattleCard from "@/components/BattleCard";
import TeamTheme from "@/components/TeamTheme";
import { HAS_API, getReplay, getReplayList } from "@/lib/api";
import { seasonOf, teamOfDriver } from "@/lib/teams";

// 이렇게 써요 (3단계)
const STEPS = [
  {
    title: "중계 옆에 띄워 두기",
    desc: "노트북이나 휴대폰에서 열어 두세요. 홈 화면에 추가하면 앱처럼 쓸 수 있어요.",
  },
  {
    title: "붙어 있는 배틀 확인",
    desc: "앞차와 1초 안팎으로 붙은 배틀을 골라, 3랩 안에 추월할 확률이 높은 순서로 보여 줘요.",
  },
  {
    title: "알림 받기",
    desc: "확률이 기준을 넘거나 추월·세이프티카가 나오면 다른 창을 보고 있어도 알려 줘요.",
  },
];

// 예측은 이렇게 만들어요
const MODEL_FACTS = [
  { label: "예측하는 것", value: "지금 배틀 중인 추격차가 3랩 안(이번 랩 포함)에 바로 앞차를 추월할 확률" },
  { label: "모델", value: "XGBoost · 2024~2026 시즌 61경기로 학습하고 2026 멕시코시티 GP로 평가, 백엔드 API로 제공" },
  { label: "보는 정보", value: "앞차와의 간격과 그 추세, 타이어 종류·사용 랩 수, 최근 랩 페이스, 순위, 배틀 지속 시간, 앞차가 앞쪽 차들과 줄지어 달리는지" },
  { label: "예측하지 않을 때", value: "세이프티카·옐로 플래그 구간, 필요한 정보가 부족한 배틀 (0%가 아니라 '계산 불가'로 표시)" },
  { label: "주의", value: "보정 전 확률이라 실제 추월 빈도와 다를 수 있어요. 결과를 보장하지 않아요." },
];

export default async function Home() {
  const replays = await getReplayList();

  // 예시 리플레이 첫 장면에서 확률이 가장 높은 배틀을 화면 예시로 보여 준다
  const replay = await getReplay("2024-bahrain");
  const first = replay?.frames[0];
  const sample = first?.battles
    .filter((b) => b.probability !== null)
    .sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0))[0];
  const season = first ? seasonOf(first.race_name) : undefined;

  return (
    <div className="home">
      {/* 홈의 색은 예시 배틀 추격차의 팀 색 */}
      {sample && <TeamTheme team={teamOfDriver(sample.attacker_code, season)} />}
      <div className="hero">
        <div>
          <p className="hero-kicker">F1 세컨드 스크린 · 추월 예측</p>
          <h1 className="hero-title">
            앞차와 1초 안으로 붙었다면, 3랩 안에 추월할 수 있을까요?
          </h1>
          <p className="hero-desc">
            중계 화면 옆에 띄워 두세요. 지금 붙어 있는 차들의 간격과 타이어 상태를 보여 주고,
            모델이 예측한 추월 확률을 랩마다 알려 줘요.
          </p>
          <div className="hero-actions">
            {HAS_API ? (
              <>
                <Link href="/live?mode=live" className="btn btn-primary">실시간 중계 보기</Link>
                <Link href="/live?race=11404" className="btn btn-quiet">실제 경기 리플레이</Link>
              </>
            ) : (
              <Link href="/live?race=2024-bahrain" className="btn btn-primary">예시 리플레이 보기</Link>
            )}
          </div>
        </div>

        {first && sample && (
          <div>
            <BattleCard battle={sample} prevProbability={null} featured season={season} />
            <p className="hero-sample-note">화면 예시 · {first.race_name} {first.lap}랩</p>
          </div>
        )}
      </div>

      <section className="home-section" aria-labelledby="steps-title">
        <h2 id="steps-title" className="section-title">이렇게 써요</h2>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="step">
              <span className="step-num" aria-hidden="true">{i + 1}</span>
              <p className="step-title">{s.title}</p>
              <p className="step-desc">{s.desc}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="home-section start" aria-labelledby="start-title">
        <h2 id="start-title" className="section-title">경기 고르기</h2>

        {HAS_API ? (
          <Link href="/live?mode=live" className="start-live start-live-on">
            <span className="live-badge">LIVE</span>
            <div>
              <p className="start-live-title">실시간 중계 (시뮬레이션)</p>
              <p className="start-live-desc">
                저장된 실제 경기를 서버 시계에 맞춰 흘려보내요. 모두가 같은 순간을 보고, 5초마다 새 관측과 확률이 들어와요.
                실제 라이브 피드는 유료 데이터가 필요해 지금은 시뮬레이션으로 보여 드려요.
              </p>
            </div>
            <span className="replay-item-go">보기 →</span>
          </Link>
        ) : (
          <div className="start-live">
            <span className="start-live-dot" aria-hidden="true" />
            <div>
              <p className="start-live-title">실시간 경기</p>
              <p className="start-live-desc">
                백엔드 서버에 연결하면 실시간 중계(시뮬레이션)를 볼 수 있어요. 아래 예시 리플레이로 먼저 체험해 보세요.
              </p>
            </div>
          </div>
        )}

        <ul className="replay-list">
          {replays.map((r) => (
            <li key={r.id}>
              {r.available ? (
                <Link href={`/live?race=${r.id}`} className="replay-item">
                  <span className="replay-item-name">{r.race_name}</span>
                  <span className="replay-item-laps">{r.laps}</span>
                  <span className="replay-item-summary">
                    {r.summary}
                    {r.note && <> · {r.note}</>}
                  </span>
                  <span className="replay-item-go">재생 →</span>
                </Link>
              ) : (
                <div className="replay-item replay-item-off" aria-disabled="true">
                  <span className="replay-item-name">{r.race_name}</span>
                  <span className="replay-item-laps">준비 중</span>
                  <span className="replay-item-summary">
                    {r.source === "api" ? "백엔드 서버 연결 후 재생할 수 있어요" : r.summary}
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="home-section" aria-labelledby="model-title">
        <h2 id="model-title" className="section-title">예측은 이렇게 만들어요</h2>
        <dl className="facts">
          {MODEL_FACTS.map((f) => (
            <div key={f.label} className="fact">
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="home-footer">
        RaceIQ Overtake · 창의공학기초설계 팀 프로젝트 · F1 공식 서비스가 아니에요.
      </footer>
    </div>
  );
}
