import { useMemo } from "react";
import { useAnalytics } from "../../store/analytics";
import { useStore } from "../../store/store";
import { useActions, go } from "../actions";
import { MOOD_META } from "../../core/readiness";
import { METRICS, formatMetric, type TrendSummary } from "../../core/metrics";
import { money, pct, signed, shortDate, longDate, plural } from "../../core/format";
import { addDays, parseISODate } from "../../core/stats";
import { tradeStats } from "../../core/trading";
import { Badge, Empty, Metric, Meter, Orb, StateIcon, Widget } from "../kit";
import { GlassButton } from "../controls";
import { ActivityBars, AreaLine, DotMatrix, PnlBars, SleepWave } from "../charts/charts";
import { Moments } from "./Moments";
import type { MetricKey } from "../../core/types";

export function TodayScreen() {
  const a = useAnalytics();
  const { trades, checkins } = useStore();
  const actions = useActions();
  const r = a.todayReadiness;
  const h = a.todayHealth;
  const meta = r ? MOOD_META[r.mood] : undefined;
  const checkedIn = checkins.some((c) => c.date === a.asOf);

  /* last 30 trading days */
  const recent = a.tradingDays.slice(-30);
  const recentTrades = useMemo(() => {
    const from = recent[0]?.date ?? "9999";
    return trades.filter((t) => (t.closedAt ?? t.openedAt).slice(0, 10) >= from);
  }, [trades, recent]);
  const st = tradeStats(recentTrades);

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

  return (
    <div className="mx-grid mx-grid--today">
      {/* Hero: the orb */}
      <Widget white className="mx-hero span-2 rows-2" label="Today's readiness">
        <div className="mx-hero__orb">
          <Orb mood={r?.mood} size={164} />
        </div>
        <div className="mx-hero__text">
          <span className="mx-eyebrow">{a.isToday ? "Right now" : shortDate(a.asOf)}</span>
          <div className="mx-hero__mood">{meta?.label ?? "Waiting for data"}</div>
          {r && <div className="mx-hero__score"><Metric value={Math.round(r.score)} unit="Moodix index" size={30} /></div>}
          <p className="mx-hero__line">{meta ? `${meta.line} ${meta.trading}` : "Import your Garmin data to see today's state."}</p>
          {a.isToday && !checkedIn && r && <GlassButton small icon="sparkles" onClick={actions.checkIn}>Check in before the open</GlassButton>}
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
        badge={f && <Badge value={f.expectedPnl - f.baselinePnl} title="Compared with your average trading day">{money(Math.round(f.expectedPnl - f.baselinePnl), { sign: true })} vs avg</Badge>}
        onClick={() => go("#/edge")}
        label="Edge today, open Edge"
      >
        {f ? (
          <>
            <AreaLine
              label={`Cumulative P&L across the ${f.k} most similar mornings`}
              seriesLabel="Running total"
              height={62}
              data={(() => { let c = 0; return [...f.neighbours].sort((x, y) => x.date.localeCompare(y.date)).map((n) => ({ key: n.date, title: longDate(n.date), v: (c += n.trading.pnl), display: money(c, { sign: true }) })); })()}
            />
            <Metric value={money(Math.round(f.expectedPnl), { sign: true })} unit="avg day" size={24} />
            <span className="mx-foot">{f.k} similar mornings · {pct(f.winRate)} of trades won</span>
          </>
        ) : <Empty icon="predict" title="Needs history">About 20 trading days with health data.</Empty>}
      </Widget>

      {/* Rules */}
      <Widget
        title="Rules"
        badge={<Badge tone={g.state === "stop" ? "neg" : g.state === "warn" ? "neutral" : "pos"}>{g.state === "stop" ? "Stop" : g.state === "warn" ? "Careful" : "On track"}</Badge>}
        onClick={() => go("#/rules")}
        label="Rules for today, open Rules"
      >
        <div className="mx-budget">
          <Metric value={money(g.lossLimit)} unit="loss limit" size={24} />
          <div className="mx-budget__track" aria-label={`${pct(Math.min(1, g.used))} of today's loss limit used`}><i style={{ width: `${Math.min(100, g.used * 100)}%` }} /></div>
          <span className="mx-foot">{g.budgetShare < 1 ? `${pct(g.budgetShare)} of your normal limit, scaled by readiness` : "Your full normal limit"}</span>
        </div>
        <ul className="mx-rules-mini">
          {g.rules.filter((x) => x.state !== "off").slice(0, 3).map((x) => <li key={x.id}><StateIcon state={x.state} /><span>{x.detail}</span></li>)}
        </ul>
      </Widget>

      {/* Trade */}
      <Widget
        title="Trade"
        badge={st.trades ? <Badge value={st.net}>{money(st.net, { sign: true, compact: true })}</Badge> : undefined}
        onClick={() => go("#/journal")}
        label="Trading, open Journal"
      >
        {recent.length ? (
          <>
            <PnlBars label="Daily P&L, last 30 trading days" height={60} data={recent.map((d) => ({ key: d.date, title: longDate(d.date), v: d.pnl, display: money(d.pnl, { sign: true }), extra: [{ label: "trades", value: String(d.trades) }] }))} />
            <div className="halo-metrics">
              <Metric value={pct(st.winRate)} unit="Win rate" size={21} />
              <Metric value={Number.isFinite(st.profitFactor) ? st.profitFactor.toFixed(2) : "–"} unit="PF" size={21} />
            </div>
            <span className="mx-foot">Last {plural(recent.length, "trading day")}{a.todayTrades.length ? ` · today ${money(g.pnlToday, { sign: true })}` : ""}</span>
          </>
        ) : <Empty icon="book" title="No trades yet">Import a CSV from your broker or log one.</Empty>}
      </Widget>

      {/* Health */}
      <Widget title="Health" badge={trendBadge(a.trends.steps)} onClick={() => go("#/trends/steps")} label="Activity, open Trends">
        <ActivityBars items={[
          { label: "Steps", share: (h?.steps ?? 0) / 10000, display: formatMetric("steps", h?.steps) },
          { label: "Active calories", share: (h?.activeKcal ?? 0) / 600, display: `${Math.round(h?.activeKcal ?? 0)} kcal` },
          { label: "Intensity minutes", share: (h?.intensityMin ?? 0) / 45, display: `${Math.round(h?.intensityMin ?? 0)} min` },
        ]} />
        <div className="halo-metrics">
          <Metric value={formatMetric("steps", h?.steps)} unit="Steps" size={21} />
          <Metric value={h?.activeKcal !== undefined ? Math.round(h.activeKcal) : "–"} unit="Cals" size={21} />
        </div>
      </Widget>

      {/* Sleep */}
      <Widget title="Sleep" badge={trendBadge(a.trends.sleepHours)} onClick={() => go("#/trends/sleepHours")} label="Sleep, open Trends">
        <SleepWave values={Array.from({ length: 7 }, (_, i) => a.hmap.get(addDays(a.asOf, i - 6))?.sleepHours).filter((v): v is number => v !== undefined)} />
        <div className="halo-metrics">
          <Metric value={h?.sleepHours !== undefined ? h.sleepHours.toFixed(1) : "–"} unit="Hours" size={18} />
          <Metric value={h?.rhr ?? "–"} unit="Resting" size={18} />
          <Metric value={h?.sleepScore ?? "–"} unit="Score" size={18} />
        </div>
      </Widget>

      {/* Body */}
      <Widget title="Body" onClick={() => go("#/trends/hrv")} label="Body signals, open Trends">
        <div className="mx-body">
          {(["hrv", "rhr", "stress", "bodyBattery"] as MetricKey[]).map((k) => (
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

/** Delta badge for a trend: sign + %, tinted good/bad by what's healthy for that metric. */
export function trendBadge(t?: TrendSummary) {
  if (!t || t.deltaPct === undefined || !Number.isFinite(t.deltaPct)) return undefined;
  const tone = t.verdict === "better" ? "pos" : t.verdict === "worse" ? "neg" : "neutral";
  return <Badge tone={tone} title="7-day average vs your previous 4 weeks">{signed(t.deltaPct, 1, "%")}</Badge>;
}
