import { useMemo, useState } from "react";
import { useAnalytics } from "../../store/analytics";
import { useStore } from "../../store/store";
import { go } from "../actions";
import { METRICS, TREND_METRICS, formatMetric, series } from "../../core/metrics";
import { MOOD_META } from "../../core/readiness";
import { addDays } from "../../core/stats";
import { longDate, shortDate, signed } from "../../core/format";
import { Empty, Stat, Widget } from "../kit";
import { GlassButton, Segmented } from "../controls";
import { AreaLine, SleepStages, Sparkline, STAGES, TrendChart } from "../charts/charts";
import { ChartFrame, Legend } from "../charts/base";
import { trendBadge } from "./Today";
import type { MetricKey } from "../../core/types";

type Range = "30" | "90" | "180" | "365";
const RANGES: { value: Range; label: string }[] = [
  { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "180", label: "6 months" }, { value: "365", label: "1 year" },
];

export function TrendsScreen({ metric }: { metric: MetricKey }) {
  const a = useAnalytics();
  const { health } = useStore();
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

  if (!health.length) return <Empty icon="trend" title="No health data yet">Import your Garmin export from Data & settings.</Empty>;

  return (
    <div className="mx-stack">
      <div className="mx-filters">
        <Segmented label="Date range" options={RANGES} value={range} onChange={setRange} className="mx-seg--range" />
      </div>

      <div className="mx-tiles" role="tablist" aria-label="Metric">
        {TREND_METRICS.map((k) => {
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
          <Widget title="Sleep stages"><Empty icon="moon" title="No stage data">Sleep stages come from the Garmin export or the sync script.</Empty></Widget>
        )}
      </div>
    </div>
  );
}
