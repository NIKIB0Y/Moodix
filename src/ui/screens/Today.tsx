import { useMemo } from "react";
import { useAnalytics } from "../../store/analytics";
import { useStore } from "../../store/store";
import { useActions, go } from "../actions";
import { MOOD_META, moodMix } from "../../core/readiness";
import { METRICS, formatMetric, type TrendSummary } from "../../core/metrics";
import { money, pct, signed, shortDate, longDate, plural } from "../../core/format";
import { addDays, parseISODate } from "../../core/stats";
import { tradeStats } from "../../core/trading";
import { summarizeRange } from "../../core/history";
import { activityLabel, minutes } from "../../core/training";
import { Badge, Empty, Metric, Meter, Orb, StateIcon, Widget } from "../kit";
import { GlassButton } from "../controls";
import { ActivityBars, AreaLine, DotMatrix } from "../charts/charts";
import { Moments } from "./Moments";
import type { MetricKey } from "../../core/types";

export function TodayScreen() {
  const a = useAnalytics();
  const { checkins, accounts, states, activities } = useStore();
  const trades = useAnalytics().trades;
  const portfolioValue = accounts.reduce((s, x) => s + (states[x.id]?.value ?? 0), 0);
  const actions = useActions();
  const r = a.todayReadiness;
  const h = a.todayHealth;
  const meta = r ? MOOD_META[r.mood] : undefined;
  const checkedIn = checkins.some((c) => c.date === a.asOf);

  /* last 30 days: P&L of all accounts, and the positions closed in that time */
  const month = useMemo(() => summarizeRange(accounts, states, Date.now() - 30 * 86_400_000, Date.now(), 60), [accounts, states]);
  const recentTrades = useMemo(() => trades.filter((t) => (t.closedAt ?? t.openedAt).slice(0, 10) >= addDays(a.asOf, -29)), [trades, a.asOf]);
  const st = tradeStats(recentTrades);
  const openPnl = accounts.reduce((s, x) => s + (states[x.id]?.unrealized ?? 0), 0);

  /* readiness calendar: last 18 weeks, aligned to Mondays */
  const cells = useMemo(() => {
    const end = a.asOf;
    const dow = (parseISODate(end).getDay() + 6) % 7; // Mon = 0
    const start = addDays(end, -(17 * 7 + dow));
    const out = [];
    for (let d = start; d <= addDays(end, 6 - dow); d = addDays(d, 1)) {
      const rr = a.readiness.get(d);
      out.push({ date: d, v: d <= end ? rr?.score : undefined, title: longDate(d), sub: rr ? MOOD_META[rr.mood].label : "" });
    }
    return out;
  }, [a.asOf, a.readiness]);

  const f = a.forecast;
  const g = a.guardrails;
  const lastActivity = useMemo(() => [...activities].filter((x) => x.date <= a.asOf).sort((x, y) => y.start.localeCompare(x.start))[0], [activities, a.asOf]);
  const ago = (d: string) => (d === a.asOf ? "Today" : d === addDays(a.asOf, -1) ? "Yesterday" : shortDate(d));
  const bodyKeys = (["hrv", "rhr", "stress", "bodyBattery", "spo2", "skinTemp"] as MetricKey[]).filter((k) => k !== "spo2" && k !== "skinTemp" || a.trends[k].latest !== undefined);
  const sig = a.todaySignals;

  return (
    <div className="mx-grid mx-grid--today">
      {/* Hero: the orb */}
      <Widget white className="mx-hero span-2 rows-2" label="Today's readiness">
        <div className="mx-hero__orb">
          <Orb mood={r?.mood} mix={r ? moodMix(r) : undefined} size={164} />
        </div>
        <div className="mx-hero__text">
          <span className="mx-eyebrow">{a.isToday ? "Right now" : shortDate(a.asOf)}</span>
          <div className="mx-hero__mood">{meta?.label ?? "Waiting for data"}</div>
          {r && <div className="mx-hero__score"><Metric value={Math.round(r.score)} unit="Moodix index" size={30} /></div>}
          <p className="mx-hero__line">{meta ? `${meta.line} ${meta.trading}` : "Import your Garmin data to see today's state."}</p>
          {a.isToday && !checkedIn && r && <GlassButton small icon="sparkles" onClick={actions.checkIn}>Check in</GlassButton>}
        </div>
        {r && (
          <div className="mx-hero__parts">
            {r.parts.map((p) => <Meter key={p.key} label={p.label} value={p.score} detail={p.detail} />)}
          </div>
        )}
      </Widget>

      {/* Edge today */}
      <Widget
        title="Edge today"
        badge={f && <Badge value={f.expectedPnl - f.baselinePnl} title="Compared with your average position">{money(Math.round(f.expectedPnl - f.baselinePnl), { sign: true })} vs avg</Badge>}
        onClick={() => go("#/edge")}
        label="Edge today, open Edge"
      >
        {f ? (
          <>
            <AreaLine
              label={`Running result of the ${f.k} positions opened on the most similar mornings`}
              seriesLabel="Running total"
              height={62}
              data={(() => { let c = 0; return [...f.neighbours].sort((x, y) => x.date.localeCompare(y.date)).map((n, i) => ({ key: `${n.date}:${i}`, title: `Opened ${longDate(n.date)}`, v: (c += n.trading.pnl), display: money(c, { sign: true }) })); })()}
            />
            <Metric value={money(Math.round(f.expectedPnl), { sign: true })} unit="per position" size={24} />
            <span className="mx-foot">{f.k} positions opened on similar mornings · {pct(f.winRate)} won</span>
          </>
        ) : <Empty icon="predict" title="Needs history">About 20 closed positions with health data from the mornings you opened them.</Empty>}
      </Widget>

      {/* Rules */}
      <Widget
        title="Rules"
        badge={<Badge tone={g.state === "stop" ? "neg" : g.state === "warn" ? "neutral" : "pos"}>{g.state === "stop" ? "Stop" : g.state === "warn" ? "Hold off" : "On track"}</Badge>}
        onClick={() => go("#/rules")}
        label="Rules for today, open Rules"
      >
        <Metric value={g.headline} size={17} />
        <ul className="mx-rules-mini">
          {[...g.rules].filter((x) => x.state !== "off").sort((x, y) => rank(y.state) - rank(x.state)).slice(0, 3).map((x) => <li key={x.id}><StateIcon state={x.state} /><span>{x.detail}</span></li>)}
        </ul>
      </Widget>

      {/* Portfolio */}
      <Widget
        title="Portfolio"
        badge={accounts.length ? <Badge value={month.pnl}>{money(month.pnl, { sign: true, compact: true })} · 30d</Badge> : undefined}
        onClick={() => go("#/portfolio")}
        label="Portfolio P&L, open Portfolio"
      >
        {accounts.length && month.rows.length > 1 ? (
          <>
            <AreaLine label="P&L over the last 30 days, all accounts" seriesLabel="P&L" height={60} zero
              data={month.rows.map((row) => ({ key: String(row.t), title: new Date(row.t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }), v: row.pnl, display: money(row.pnl, { sign: true }) }))} />
            <div className="halo-metrics">
              <Metric value={money(portfolioValue, { compact: true })} unit="Value" size={21} />
              <Metric value={money(openPnl, { sign: true, compact: true })} unit="Open" size={21} />
            </div>
            <span className="mx-foot">{st.trades ? `${plural(st.trades, "position")} closed in 30 days, ${pct(st.winRate)} won` : "No positions closed in 30 days"}</span>
          </>
        ) : <Empty icon="bars" title="No accounts yet">Add a Hyperliquid account or a wallet in Portfolio.</Empty>}
      </Widget>

      {/* Activity and training */}
      <Widget title="Activity" badge={trendBadge(a.trends.steps)} onClick={() => go(lastActivity ? "#/trends/trainingLoad" : "#/trends/steps")} label="Activity and training, open Trends">
        <ActivityBars items={[
          { label: "Steps", share: (h?.steps ?? 0) / 10000, display: formatMetric("steps", h?.steps) },
          { label: "Intensity minutes", share: (h?.intensityMin ?? 0) / 45, display: `${Math.round(h?.intensityMin ?? 0)} min` },
          { label: "Training today", share: (h?.trainingMin ?? 0) / 60, display: minutes(h?.trainingMin ?? 0) },
        ]} />
        <div className="halo-metrics">
          <Metric value={formatMetric("steps", h?.steps)} unit="Steps" size={21} />
          {h?.vo2max !== undefined
            ? <Metric value={h.vo2max.toFixed(1)} unit="VO2 max" size={21} />
            : <Metric value={h?.activeKcal !== undefined ? Math.round(h.activeKcal) : "–"} unit="Cals" size={21} />}
        </div>
        {lastActivity && <span className="mx-foot">{ago(lastActivity.date)}: {activityLabel(lastActivity.type).toLowerCase()}, {minutes(lastActivity.durationMin)}{lastActivity.load ? `, load ${Math.round(lastActivity.load)}` : ""}</span>}
      </Widget>

      {/* Sleep */}
      <Widget title="Sleep" badge={trendBadge(a.trends.sleepHours)} onClick={() => go("#/trends/sleepHours")} label="Sleep, open Trends">
        <AreaLine label="Hours slept over the last 7 nights" seriesLabel="Sleep" height={46} color="var(--viz-sleep)"
          data={Array.from({ length: 7 }, (_, i) => addDays(a.asOf, i - 6)).flatMap((d) => {
            const v = a.hmap.get(d)?.sleepHours;
            return v === undefined ? [] : [{ key: d, title: `Night to ${longDate(d)}`, v, display: `${v.toFixed(1)} h` }];
          })} />
        <div className="halo-metrics">
          <Metric value={h?.sleepHours !== undefined ? h.sleepHours.toFixed(1) : "–"} unit="Hours" size={18} />
          <Metric value={h?.sleepScore ?? "–"} unit="Score" size={18} />
          {h?.napMin !== undefined
            ? <Metric value={Math.round(h.napMin)} unit="min nap" size={18} />
            : <Metric value={h?.rhr ?? "–"} unit="Resting" size={18} />}
        </div>
        {h?.sleepNeedH !== undefined && h.sleepHours !== undefined && <span className="mx-foot">Garmin's sleep need: {h.sleepNeedH.toFixed(1)} h</span>}
      </Widget>

      {/* Body */}
      <Widget title="Body" badge={sig.length ? <Badge tone="neg" title={sig.map((s) => s.text).join(", ")}>{sig.length > 1 ? `${sig.length} strain signals` : "Strain signal"}</Badge> : undefined}
        onClick={() => go(sig.length ? `#/trends/${sig[0].key}` : "#/trends/hrv")} label="Body signals, open Trends">
        <div className="mx-body">
          {bodyKeys.map((k) => (
            <div key={k} className="mx-body__cell">
              <span className="mx-body__label">{METRICS[k].short}</span>
              <span className="mx-body__value">{formatMetric(k, h?.[k] as number | undefined)}<small>{METRICS[k].unit}</small></span>
              {trendBadge(a.trends[k])}
            </div>
          ))}
        </div>
      </Widget>

      {/* Readiness calendar */}
      <Widget title="Your last 18 weeks" className="span-2" badge={<span className="mx-scale-legend"><span>Lower</span><i /><span>Higher</span></span>}>
        <DotMatrix cells={cells} label="Moodix index for each morning, last 18 weeks. Darker green is higher." />
        <span className="mx-foot">Each square is one morning's Moodix index, Monday at the top.</span>
      </Widget>

      <div className="span-4">
        <div className="mx-row-head"><h2>Moments</h2><a href="#/edge">All insights</a></div>
        {a.insights.length ? <Moments insights={a.insights} limit={4} /> : <Empty title="Nothing to say yet">Insights appear once there are a few weeks of data.</Empty>}
      </div>
    </div>
  );
}

const rank = (s: string) => ({ stop: 3, warn: 2, ok: 1, off: 0 } as Record<string, number>)[s] ?? 0;

/** Delta badge for a trend: sign + %, tinted good/bad by what's healthy for that metric. */
export function trendBadge(t?: TrendSummary) {
  if (!t) return undefined;
  const tone = t.verdict === "better" ? "pos" : t.verdict === "worse" ? "neg" : "neutral";
  const def = METRICS[t.key];
  if (def.delta === "abs") {
    if (t.delta === undefined || !Number.isFinite(t.delta)) return undefined;
    return <Badge tone={tone} title="7-day average vs your previous 4 weeks">{signed(t.delta, def.digits, ` ${def.unit}`)}</Badge>;
  }
  if (t.deltaPct === undefined || !Number.isFinite(t.deltaPct)) return undefined;
  return <Badge tone={tone} title="7-day average vs your previous 4 weeks">{signed(t.deltaPct, 1, "%")}</Badge>;
}
