import { useMemo, useState } from "react";
import { useAnalytics } from "../../store/analytics";
import { useStore } from "../../store/store";
import { go } from "../actions";
import { METRICS, TREND_METRICS, formatMetric, series } from "../../core/metrics";
import { MOOD_META } from "../../core/readiness";
import { addDays, isNum } from "../../core/stats";
import { longDate, plural, shortDate, signed } from "../../core/format";
import { activityLabel, benefitLabel, minutes, trainingSummary } from "../../core/training";
import { Badge, Empty, Stat, Widget } from "../kit";
import { GlassButton, Segmented } from "../controls";
import { AreaLine, PnlBars, SleepStages, Sparkline, STAGES, TrendChart } from "../charts/charts";
import { ChartFrame, Legend } from "../charts/base";
import { trendBadge } from "./Today";
import type { MetricKey } from "../../core/types";

type Range = "30" | "90" | "180" | "365";
const RANGES: { value: Range; label: string }[] = [
  { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "180", label: "6 months" }, { value: "365", label: "1 year" },
];

export function TrendsScreen({ metric }: { metric: MetricKey }) {
  const a = useAnalytics();
  const { activities, garmin } = useStore();
  const health = a.health;
  const [allActivities, setAllActivities] = useState(false);
  const [range, setRange] = useState<Range>("90");
  const [table, setTable] = useState(false);
  const dark = document.documentElement.dataset.theme === "dark";
  const def = METRICS[metric];
  const color = dark ? def.colorDark : def.color;
  const from = addDays(a.asOf, -(Number(range) - 1));
  const pts = useMemo(() => series(health, metric, from, a.asOf), [health, metric, from, a.asOf]);
  const t = a.trends[metric];
  const fmt = (v?: number) => (v === undefined ? "–" : metric === "sleepHours" ? v.toFixed(1) : formatMetric(metric, v));
  const unit = metric === "sleepHours" ? "h" : def.unit;
  /** formatMetric already writes "7h 13m" for sleep, so no unit after it. */
  const statUnit = metric === "sleepHours" ? undefined : unit;

  const nights = useMemo(() => {
    const n = Math.min(Number(range), 28);
    return Array.from({ length: n }, (_, i) => {
      const d = addDays(a.asOf, i - n + 1), h = a.hmap.get(d);
      return { date: d, deep: h?.deepHours, rem: h?.remHours, light: h?.lightHours, awake: h?.awakeHours };
    });
  }, [a.asOf, a.hmap, range]);
  const hasStages = nights.some((n) => n.deep !== undefined);

  const readinessLine = useMemo(() => {
    const out = [];
    for (let d = from; d <= a.asOf; d = addDays(d, 1)) {
      const r = a.readiness.get(d);
      if (r) out.push({ key: d, title: longDate(d), v: r.score, display: `${Math.round(r.score)} · ${MOOD_META[r.mood].label}` });
    }
    return out;
  }, [from, a.asOf, a.readiness]);

  /* Only metrics your watch reports (in the selected range), plus the one that's open. */
  const shown = useMemo(() => TREND_METRICS.filter((k) => k === metric || health.some((d) => d.date >= from && isNum(d[k]))), [health, from, metric]);

  const training = useMemo(() => trainingSummary(activities, a.asOf), [activities, a.asOf]);
  const recent = useMemo(() => [...activities].filter((x) => x.date <= a.asOf).sort((x, y) => y.start.localeCompare(x.start)), [activities, a.asOf]);
  const fitnessLine = (k: "vo2max" | "endurance") => {
    const out = [];
    for (let d = from; d <= a.asOf; d = addDays(d, 1)) {
      const v = a.hmap.get(d)?.[k];
      if (v !== undefined) out.push({ key: d, title: longDate(d), v, display: formatMetric(k, v) });
    }
    return out;
  };
  const vo2 = fitnessLine("vo2max");
  const change = (k: "vo2max" | "endurance") => {
    const now = a.hmap.get(a.asOf)?.[k];
    let then: number | undefined;
    for (let i = 90; i >= 60 && then === undefined; i--) then = a.hmap.get(addDays(a.asOf, -i))?.[k];
    return now !== undefined && then !== undefined ? now - then : undefined;
  };
  const fit = garmin.fitness;
  const loadColor = dark ? METRICS.trainingLoad.colorDark : METRICS.trainingLoad.color;

  if (!health.length) return <Empty icon="trend" title="No health data yet">Connect Garmin under Connections, or turn on demo data there.</Empty>;

  return (
    <div className="mx-stack">
      <div className="mx-filters">
        <Segmented label="Date range" options={RANGES} value={range} onChange={setRange} className="mx-seg--range" />
      </div>

      <div className="mx-tiles" role="tablist" aria-label="Metric">
        {shown.map((k) => {
          const s = a.trends[k], m = METRICS[k];
          const vals = Array.from({ length: 30 }, (_, i) => a.hmap.get(addDays(a.asOf, i - 29))?.[k] as number | undefined);
          return (
            <button key={k} role="tab" aria-selected={k === metric} className={`mx-tile ${k === metric ? "is-selected" : ""}`} onClick={() => go(`#/trends/${k}`)}>
              <span className="mx-tile__head"><span>{m.short}</span>{trendBadge(s)}</span>
              <span className="mx-tile__value">{formatMetric(k, s.avg7)}<small>{k === "sleepHours" ? "" : m.unit}</small></span>
              <Sparkline values={vals} color={dark ? m.colorDark : m.color} height={30} />
            </button>
          );
        })}
      </div>

      <Widget
        white
        title={def.label}
        action={<GlassButton small icon="table" label={table ? "Show chart" : "Show as table"} onClick={() => setTable((v) => !v)} />}
      >
        <p className="mx-about">{def.about}</p>
        <Legend items={[{ label: "Each day", color, kind: "dot" }, { label: "7-day average", color }, { label: "Your usual range (±1 SD of the 4 weeks before)", color: "var(--viz-band)", kind: "band" }]} />
        <ChartFrame
          showTable={table}
          caption={`${def.label}, daily`}
          table={{ head: ["Date", `${def.short}${unit ? ` (${unit})` : ""}`, "7-day avg", "Usual range"], rows: [...pts].reverse().map((p) => [shortDate(p.date), fmt(p.v), fmt(p.avg7), p.lo !== undefined ? `${fmt(p.lo)}–${fmt(p.hi)}` : "–"]) }}
        >
          <TrendChart points={pts} color={color} fmt={fmt} unit={unit} label={`${def.label} over the last ${range} days. Use the arrow keys to read values.`} height={280} />
        </ChartFrame>
        <div className="mx-stats">
          <Stat label="Latest" value={formatMetric(metric, t.latest)} unit={statUnit} hint={t.latestDate ? longDate(t.latestDate) : undefined} />
          <Stat label="7-day average" value={formatMetric(metric, t.avg7)} unit={statUnit} />
          <Stat label="Your usual" value={t.baseline ? formatMetric(metric, t.baseline.mean) : "–"} unit={statUnit} delta={t.baseline ? `± ${fmt(t.baseline.sd)}` : undefined} hint="Mean of the 4 weeks before this week" />
          <Stat label="vs usual" value={t.z !== undefined ? signed(t.z, 1, "σ") : "–"} delta={trendBadge(t)} />
          <Stat label="Trend" value={t.slopePerWeek !== undefined ? signed(t.slopePerWeek, metric === "steps" ? 0 : 1) : "–"} unit={`${unit} / week`} hint="Straight-line slope over the last 30 days" />
        </div>
      </Widget>

      <div className="mx-grid mx-grid--2">
        <Widget title="Moodix index" badge={<span className="mx-foot">your daily readiness</span>}>
          <AreaLine data={readinessLine} height={170} axis label="Moodix index over the selected range" seriesLabel="Index" />
        </Widget>
        {hasStages ? (
          <Widget title="Sleep stages" badge={<Legend items={STAGES.map((s) => ({ label: s.label, color: s.color, kind: "rect" as const }))} />}>
            <SleepStages nights={nights} height={170} label="Sleep stages per night" />
          </Widget>
        ) : (
          <Widget title="Sleep stages"><Empty icon="moon" title="No stage data">Sleep stages come from Garmin once your watch records them.</Empty></Widget>
        )}
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="Training" badge={fit?.status ? <Badge tone={/overreach|strain|unproductive|detrain/i.test(fit.status) ? "neg" : /productive|peak/i.test(fit.status) ? "pos" : "neutral"} title="Garmin's training status">{fit.status}</Badge> : <span className="mx-foot">last 12 weeks</span>}>
          {activities.length ? (
            <>
              <PnlBars axis height={130} color={loadColor} seriesLabel="Training load" label="Weekly training load, last 12 weeks"
                data={training.weeks.map((w) => ({ key: w.week, title: `Week of ${shortDate(w.week)}`, v: Math.round(w.load), display: String(Math.round(w.load)),
                  extra: [{ label: "Time", value: minutes(w.minutes) }, { label: "Sessions", value: String(w.sessions) }] }))} />
              <div className="mx-stats">
                <Stat label="Last 7 days" value={Math.round(training.acute)} unit="load" hint={`${plural(training.sessions7, "session")}, ${minutes(training.minutes7)}`} />
                <Stat label="Weekly average" value={Math.round(training.chronic)} unit="load" hint="Over the last 4 weeks" />
                <Stat label="Load ratio" value={(() => { const r = fit && !fit.demo && fit.ratio !== undefined ? fit.ratio : training.ratio; return r !== undefined ? r.toFixed(1) : "–"; })()} hint="Last 7 days against your weekly average. 0.8 to 1.3 is steady, above 1.5 is a sharp jump" />
              </div>
            </>
          ) : <Empty icon="trend" title="No activities yet">Runs, rides and workouts appear here after the next Garmin sync.</Empty>}
        </Widget>
        <Widget title="Fitness" badge={<span className="mx-foot">from Garmin</span>}>
          {vo2.length || a.trends.endurance.latest !== undefined ? (
            <>
              <div className="mx-stats">
                <Stat label="VO2 max" value={formatMetric("vo2max", a.trends.vo2max.latest)} delta={change("vo2max") !== undefined ? <span className="mx-foot">{signed(change("vo2max")!, 1)} in 90 days</span> : undefined} />
                <Stat label="Endurance score" value={formatMetric("endurance", a.trends.endurance.latest)} delta={change("endurance") !== undefined ? <span className="mx-foot">{signed(change("endurance")!, 0)} in 90 days</span> : undefined} />
              </div>
              {vo2.length > 1 && <AreaLine data={vo2} height={120} axis color={dark ? METRICS.vo2max.colorDark : METRICS.vo2max.color} label="VO2 max over the selected range" seriesLabel="VO2 max" />}
              <span className="mx-foot">VO2 max changes slowly: Garmin updates it after runs or rides with heart rate, and Moodix keeps the last value in between.</span>
            </>
          ) : <Empty icon="trend" title="No fitness data">VO2 max and endurance score appear if your watch records them.</Empty>}
        </Widget>
      </div>

      {recent.length > 0 && (
        <Widget title="Recent activities" badge={<span className="mx-foot">{plural(recent.length, "activity", "activities")}</span>}>
          <div className="mx-table-scroll">
            <table className="mx-table mx-table--plain">
              <thead><tr><th>Date</th><th>Activity</th><th>Time</th><th>Distance</th><th>Avg HR</th><th>Load</th><th>Effect</th></tr></thead>
              <tbody>
                {(allActivities ? recent : recent.slice(0, 8)).map((x) => (
                  <tr key={x.id}>
                    <td>{shortDate(x.date)} {x.start.slice(11, 16)}</td>
                    <th scope="row">{x.name && x.name !== activityLabel(x.type) ? x.name : activityLabel(x.type)}<small className="mx-sub">{x.name && x.name !== activityLabel(x.type) ? activityLabel(x.type) : ""}</small></th>
                    <td>{minutes(x.durationMin)}</td>
                    <td>{x.distanceKm ? `${x.distanceKm.toFixed(1)} km` : "–"}</td>
                    <td>{x.avgHr ? `${Math.round(x.avgHr)} bpm` : "–"}</td>
                    <td>{x.load !== undefined ? Math.round(x.load) : "–"}</td>
                    <td title={x.aerobicTE !== undefined ? `Aerobic ${x.aerobicTE.toFixed(1)}, anaerobic ${(x.anaerobicTE ?? 0).toFixed(1)}` : undefined}>{benefitLabel(x.label) ?? (x.aerobicTE !== undefined ? `Aerobic ${x.aerobicTE.toFixed(1)}` : "–")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {recent.length > 8 && <button className="mx-linkbtn" onClick={() => setAllActivities((v) => !v)}>{allActivities ? "Show fewer" : `Show all ${recent.length}`}</button>}
        </Widget>
      )}
    </div>
  );
}
