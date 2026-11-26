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

  if (history.length < 10) {
    return (
      <Empty icon="predict" title="Edge needs overlapping data">
        Moodix compares each trading day with that morning's body state. It needs trades and Garmin data covering the same dates, ideally 30 trading days or more. Right now there {history.length === 1 ? "is 1 day" : `are ${history.length} days`}.
      </Empty>
    );
  }

  const scatter = history.filter((j) => j.readiness).map((j) => ({
    key: j.date, x: Math.round(j.readiness!.score), y: j.trading.pnl, title: longDate(j.date),
    rows: [
      { label: "P&L", value: money(j.trading.pnl, { sign: true }), color: j.trading.pnl >= 0 ? "var(--viz-pos)" : "var(--viz-neg)", line: false },
      { label: "Moodix index", value: `${Math.round(j.readiness!.score)} · ${MOOD_META[j.readiness!.mood].label}` },
      { label: "trades", value: String(j.trading.trades) },
    ],
  }));

  const maxMood = Math.max(...moods.map((m) => Math.abs(m.avgPnl)));

  return (
    <div className="mx-stack">
      <header className="mx-intro">
        <h2 className="halo-display">Your body, your P&L.</h2>
        <p>Every trading day matched with the morning before it, across {plural(history.length, "day")}. These are patterns in your own history, not market forecasts, and a pattern is not proof of cause.</p>
      </header>

      <div className="mx-grid mx-grid--edge">
        <Widget white title="Today's edge" className="mx-forecast" badge={f && <Badge tone={f.signal === "positive" ? "pos" : f.signal === "negative" ? "neg" : "neutral"}>{f.signal === "positive" ? "Above your average" : f.signal === "negative" ? "Below your average" : "Close to your average"}</Badge>}>
          {f ? (
            <>
              <p className="mx-lead">On the {f.k} past mornings that looked most like {a.isToday ? "today" : "your latest day"}, you made</p>
              <Metric value={money(f.expectedPnl, { sign: true })} unit="a day" size={40} strong />
              <span className="mx-foot">± {money(f.se)} standard error · your all-days average is {money(f.baselinePnl, { sign: true })}</span>
              <div className="mx-stats">
                <Stat label="Trades won" value={pct(f.winRate)} />
                <Stat label="Green days" value={pct(f.greenDays)} />
                <Stat label="Trades a day" value={f.tradesPerDay.toFixed(1)} />
              </div>
              <span className="mx-foot">Matched on {f.features.map((x) => ({ hrv: "HRV", rhr: "resting HR", sleepScore: "sleep score", sleepHours: "sleep", stress: "stress", bodyBattery: "Body Battery" } as Record<string, string>)[x] ?? x).join(", ")} and the Moodix index.</span>
            </>
          ) : <Empty title="No reading today">Needs today's Garmin data and 20 or more past trading days.</Empty>}
        </Widget>

        <Widget title="Readiness and P&L" className="mx-scatter" action={<GlassButton small icon="table" label={table ? "Show chart" : "Show as table"} onClick={() => setTable((v) => !v)} />}>
          <ChartFrame showTable={table} caption="Moodix index and P&L per trading day" table={{ head: ["Date", "Index", "P&L", "Trades"], rows: [...scatter].reverse().map((s) => [s.title, s.x, money(s.y, { sign: true }), s.rows[2].value]) }}>
            <Scatter data={scatter} height={300} xLabel="Moodix index that morning" yLabel="Day P&L" label="Each dot is a trading day: morning readiness against that day's P&L, with a fitted line." yFmt={(v) => money(v, { compact: true })} />
          </ChartFrame>
          {(() => { const c = cors.find((x) => x.feature === "readiness"); return c ? <span className="mx-foot">Rank correlation ρ {signed(c.rho, 2)} · {significance(c.p)}</span> : null; })()}
        </Widget>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="By morning mood" badge={<span className="mx-foot">avg P&L per day</span>}>
          <DivergingRows label="Average daily P&L by morning mood" max={maxMood} rows={moods.map((m) => ({
            key: m.mood,
            label: <><MoodDot mood={m.mood} />{MOOD_META[m.mood].label}</>,
            v: m.avgPnl,
            display: money(m.avgPnl, { sign: true }),
            sub: `${pct(m.winRate)} won · ${m.n}d`,
            title: `${MOOD_META[m.mood].label}: ${money(m.avgPnl, { sign: true })} a day on average, ${pct(m.winRate)} of trades won, ${m.tradesPerDay.toFixed(1)} trades a day, ${m.n} days`,
            muted: m.n < 5,
          }))} />
          {moods.some((m) => m.n < 5) && <span className="mx-foot">Faded rows have fewer than 5 days: too few to trust.</span>}
        </Widget>

        <Widget title="By readiness third" badge={<span className="mx-foot">your own low / mid / high</span>}>
          <div className="mx-thirds">
            {thirds.map((t) => (
              <div key={t.key} className="mx-third">
                <span className="mx-stat__label">{t.label}</span>
                <span className={`mx-third__value ${t.avgPnl >= 0 ? "pos" : "neg"}`}>{money(t.avgPnl, { sign: true })}</span>
                <span className="mx-foot">{pct(t.winRate)} of trades won</span>
                <span className="mx-foot">{pct(t.greenDays)} green days · {t.n} days</span>
              </div>
            ))}
          </div>
          {sleepCut && (
            <div className="mx-callout">
              <b>Sleep line: {formatMetric("sleepHours", sleepCut.cut)}</b>
              <span>Below it you average {money(sleepCut.below.avgPnl, { sign: true })} a day ({sleepCut.below.n} days). Above it, {money(sleepCut.above.avgPnl, { sign: true })} ({sleepCut.above.n} days). {significance(sleepCut.p)}.</span>
            </div>
          )}
        </Widget>
      </div>

      <Widget title="What moves your P&L" badge={<span className="mx-foot">Spearman ρ with daily P&L</span>}>
        <DivergingRows label="Correlation of each body signal with daily P&L" max={Math.max(0.3, ...cors.map((c) => Math.abs(c.rho)))} rows={cors.map((c) => ({
          key: c.feature, label: c.label, v: c.rho, display: signed(c.rho, 2), sub: `${significance(c.p)} · ${c.n}d`, muted: c.p >= 0.1,
        }))} />
        <span className="mx-foot">Right of centre: higher values come with better days. "Likely real" means p &lt; 0.05. With many signals, expect one to look real by chance.</span>
      </Widget>

      <div>
        <div className="mx-row-head"><h2>All insights</h2></div>
        {a.insights.length ? <Moments insights={a.insights} limit={12} /> : <Empty title="No insights yet" />}
      </div>
    </div>
  );
}

function significance(p: number) {
  if (!Number.isFinite(p)) return "too little data";
  if (p < 0.01) return "very likely real";
  if (p < 0.05) return "likely real";
  if (p < 0.15) return "maybe";
  return "could be noise";
}
