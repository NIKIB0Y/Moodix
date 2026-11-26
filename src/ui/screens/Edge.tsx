import { useMemo, useState } from "react";
import { useAnalytics } from "../../store/analytics";
import { useStore } from "../../store/store";
import { bestThreshold, byMood, byReadinessThirds, correlations } from "../../core/edge";
import { MOOD_META } from "../../core/readiness";
import { formatMetric } from "../../core/metrics";
import { longDate, money, pct, plural, signed } from "../../core/format";
import { Badge, Empty, Metric, MoodDot, Stat, Widget } from "../kit";
import { GlassButton } from "../controls";
import { DivergingRows, Scatter } from "../charts/charts";
import { ChartFrame } from "../charts/base";
import { mean } from "../../core/stats";
import { Moments } from "./Moments";

export function EdgeScreen() {
  const a = useAnalytics();
  const { health } = useStore();
  const [table, setTable] = useState(false);
  const history = useMemo(() => a.joined.filter((j) => j.date < a.asOf || !a.isToday), [a.joined, a.asOf, a.isToday]);
  const moods = useMemo(() => byMood(history), [history]);
  const thirds = useMemo(() => byReadinessThirds(history), [history]);
  const cors = useMemo(() => correlations(history, health), [history, health]);
  const sleepCut = useMemo(() => bestThreshold(history, "sleepHours", "Sleep"), [history]);
  const f = a.forecast;
  const edgeNames = useStore().accounts.filter((x) => x.inEdge).map((x) => x.label).join(", ");

  if (history.length < 10) {
    return (
      <Empty icon="predict" title="Edge needs overlapping data">
        Edge judges each position you closed by your body state on the morning you opened it. It needs an account marked "Count toward Edge and Rules", closed positions, and Garmin data from the days you opened them: ideally 30 positions or more. Right now there {history.length === 1 ? "is 1" : `are ${history.length}`}.
      </Empty>
    );
  }

  const scatter = history.filter((j) => j.readiness).map((j, i) => ({
    key: `${j.date}:${j.trading.position?.id ?? i}`, x: Math.round(j.readiness!.score), y: j.trading.pnl, title: `Opened ${longDate(j.date)}`,
    rows: [
      { label: "Result", value: money(j.trading.pnl, { sign: true }), color: j.trading.pnl >= 0 ? "var(--viz-pos)" : "var(--viz-neg)", line: false },
      { label: "Moodix index", value: `${Math.round(j.readiness!.score)} · ${MOOD_META[j.readiness!.mood].label}` },
      { label: "position", value: positionLabel(j.trading.position) },
    ],
  }));
  const avgHold = f ? mean(f.neighbours.map((j) => j.trading.position?.heldDays ?? 0)) : 0;

  const maxMood = Math.max(...moods.map((m) => Math.abs(m.avgPnl)));

  return (
    <div className="mx-stack">
      <header className="mx-intro">
        <h2 className="halo-display">Your body, your decisions.</h2>
        <p>Every position you closed, matched with your body state on the morning you opened it and judged by how it ended, fees and funding included: {plural(history.length, "position")} from {edgeNames || "your Edge accounts"}. These are patterns in your own history, not market forecasts, and a pattern is not proof of cause.</p>
      </header>

      <div className="mx-grid mx-grid--edge">
        <Widget white title="Opening a position today" className="mx-forecast" badge={f && <Badge tone={f.signal === "positive" ? "pos" : f.signal === "negative" ? "neg" : "neutral"}>{f.signal === "positive" ? "Above your average" : f.signal === "negative" ? "Below your average" : "Close to your average"}</Badge>}>
          {f ? (
            <>
              <p className="mx-lead">The {f.k} positions you opened on mornings most like {a.isToday ? "today" : "your latest day"} ended at</p>
              <Metric value={money(f.expectedPnl, { sign: true })} unit="per position" size={40} strong />
              <span className="mx-foot">± {money(f.se)} standard error · across all your positions: {money(f.baselinePnl, { sign: true })}</span>
              <div className="mx-stats">
                <Stat label="Won" value={pct(f.winRate)} />
                <Stat label="Average hold" value={`${avgHold < 1 ? (avgHold * 24).toFixed(0) + " h" : avgHold.toFixed(1) + " d"}`} />
              </div>
              <span className="mx-foot">Matched on {f.features.map((x) => ({ hrv: "HRV", rhr: "resting HR", sleepScore: "sleep score", sleepHours: "sleep", stress: "stress", bodyBattery: "Body Battery" } as Record<string, string>)[x] ?? x).join(", ")} and the Moodix index.</span>
            </>
          ) : <Empty title="No reading today">Needs today's Garmin data and 20 or more closed positions with body data from their opening day.</Empty>}
        </Widget>

        <Widget title="Readiness and results" className="mx-scatter" action={<GlassButton small icon="table" label={table ? "Show chart" : "Show as table"} onClick={() => setTable((v) => !v)} />}>
          <ChartFrame showTable={table} caption="Moodix index on the opening morning and each position's result" table={{ head: ["Opened", "Index", "Result", "Position"], rows: [...scatter].reverse().map((s) => [s.title.replace(/^Opened /, ""), s.x, money(s.y, { sign: true }), s.rows[2].value]) }}>
            <Scatter data={scatter} height={300} xLabel="Moodix index the morning you opened it" yLabel="Position result" label="Each dot is a closed position: readiness on the morning you opened it against how it ended, with a fitted line." yFmt={(v) => money(v, { compact: true })} />
          </ChartFrame>
          {(() => { const c = cors.find((x) => x.feature === "readiness"); return c ? <span className="mx-foot">Rank correlation ρ {signed(c.rho, 2)} · {significance(c.p)}</span> : null; })()}
        </Widget>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="By mood when you opened" badge={<span className="mx-foot">avg result per position</span>}>
          <DivergingRows label="Average position result by the mood on the morning it was opened" max={maxMood} rows={moods.map((m) => ({
            key: m.mood,
            label: <><MoodDot mood={m.mood} />{MOOD_META[m.mood].label}</>,
            v: m.avgPnl,
            display: money(m.avgPnl, { sign: true }),
            sub: `${pct(m.winRate)} won · ${m.n}`,
            title: `${MOOD_META[m.mood].label} mornings: ${money(m.avgPnl, { sign: true })} per position on average, ${pct(m.winRate)} won, ${plural(m.n, "position")}`,
            muted: m.n < 5,
          }))} />
          {moods.some((m) => m.n < 5) && <span className="mx-foot">Faded rows have fewer than 5 positions: too few to trust.</span>}
        </Widget>

        <Widget title="By readiness third" badge={<span className="mx-foot">your own low / mid / high</span>}>
          <div className="mx-thirds">
            {thirds.map((t) => (
              <div key={t.key} className="mx-third">
                <span className="mx-stat__label">{t.label}</span>
                <span className={`mx-third__value ${t.avgPnl >= 0 ? "pos" : "neg"}`}>{money(t.avgPnl, { sign: true })}</span>
                <span className="mx-foot">{pct(t.winRate)} won</span>
                <span className="mx-foot">{plural(t.n, "position")}</span>
              </div>
            ))}
          </div>
          {sleepCut && (
            <div className="mx-callout">
              <b>Sleep line: {formatMetric("sleepHours", sleepCut.cut)}</b>
              <span>Positions opened after less sleep averaged {money(sleepCut.below.avgPnl, { sign: true })} ({sleepCut.below.n}). After more, {money(sleepCut.above.avgPnl, { sign: true })} ({sleepCut.above.n}). {significance(sleepCut.p)}.</span>
            </div>
          )}
        </Widget>
      </div>

      <Widget title="What goes with better decisions" badge={<span className="mx-foot">Spearman ρ with position result</span>}>
        <DivergingRows label="Correlation of each body signal on the opening morning with the position's result" max={Math.max(0.3, ...cors.map((c) => Math.abs(c.rho)))} rows={cors.map((c) => ({
          key: c.feature, label: c.label, v: c.rho, display: signed(c.rho, 2), sub: `${significance(c.p)} · ${c.n}`, muted: c.p >= 0.1,
        }))} />
        <span className="mx-foot">Right of centre: higher values on the morning you opened came with better results. "Likely real" means p &lt; 0.05. With many signals, expect one to look real by chance.</span>
      </Widget>

      <div>
        <div className="mx-row-head"><h2>All insights</h2></div>
        {a.insights.length ? <Moments insights={a.insights} limit={12} /> : <Empty title="No insights yet" />}
      </div>
    </div>
  );
}

function positionLabel(p?: { coin: string; side: string; heldDays: number; decisions: number }) {
  if (!p) return "";
  const held = p.heldDays < 1 ? `${Math.max(1, Math.round(p.heldDays * 24))} h` : `${p.heldDays.toFixed(1)} d`;
  return `${p.coin} ${p.side}, held ${held}`;
}

function significance(p: number) {
  if (!Number.isFinite(p)) return "too little data";
  if (p < 0.01) return "very likely real";
  if (p < 0.05) return "likely real";
  if (p < 0.15) return "maybe";
  return "could be noise";
}
