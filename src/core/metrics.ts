import type { HealthDay, ISODate, MetricKey } from "./types";
import { addDays, isNum, linreg, mean, sd } from "./stats";

export interface MetricDef {
  key: MetricKey;
  label: string;
  short: string;
  unit: string;
  /** +1 when higher is better, −1 when lower is better, 0 when neutral. */
  good: 1 | -1 | 0;
  digits: number;
  /** Data-viz color (marks only, never text). */
  color: string;
  colorDark: string;
  about: string;
  /** "abs": compare in the metric's own unit instead of % (for values that sit around 0). */
  delta?: "abs";
  /** A level that Garmin only updates now and then (VO2 max): carried forward between updates. */
  level?: boolean;
  /** Changes smaller than this (in the metric's unit) count as steady, however tight your baseline. */
  noise?: number;
}

/* Colors come from the Halo data-viz palette (tokens.json › color.dataviz). */
export const METRICS: Record<MetricKey, MetricDef> = {
  hrv: { key: "hrv", label: "Heart rate variability", short: "HRV", unit: "ms", good: 1, digits: 0, color: "#5AA9E6", colorDark: "#6CB6EE",
    about: "Overnight average. Higher than your own baseline usually means you have recovered well." },
  rhr: { key: "rhr", label: "Resting heart rate", short: "Resting HR", unit: "bpm", good: -1, digits: 0, color: "#F35F96", colorDark: "#F77AA8",
    about: "A few beats above baseline often shows up before you feel tired or ill." },
  sleepScore: { key: "sleepScore", label: "Sleep score", short: "Sleep score", unit: "", good: 1, digits: 0, color: "#645AD8", colorDark: "#8A80EE",
    about: "Garmin's 0–100 rating of duration, stages and restlessness." },
  sleepHours: { key: "sleepHours", label: "Sleep duration", short: "Sleep", unit: "h", good: 1, digits: 1, color: "#645AD8", colorDark: "#8A80EE",
    about: "Deep, light and REM sleep combined. Awake time is not counted." },
  stress: { key: "stress", label: "Average stress", short: "Stress", unit: "", good: -1, digits: 0, color: "#F35F96", colorDark: "#F77AA8",
    about: "All-day average from HRV-based stress tracking, 0–100." },
  bodyBattery: { key: "bodyBattery", label: "Body Battery", short: "Body Battery", unit: "", good: 1, digits: 0, color: "#2BC45A", colorDark: "#4EE167",
    about: "The highest charge of the day, normally reached on waking." },
  steps: { key: "steps", label: "Steps", short: "Steps", unit: "", good: 1, digits: 0, color: "#5AA9E6", colorDark: "#6CB6EE",
    about: "Total steps for the day." },
  activeKcal: { key: "activeKcal", label: "Active calories", short: "Active kcal", unit: "kcal", good: 0, digits: 0, color: "#F35F96", colorDark: "#F77AA8",
    about: "Calories burned through movement, on top of your resting burn." },
  intensityMin: { key: "intensityMin", label: "Intensity minutes", short: "Intensity", unit: "min", good: 1, digits: 0, color: "#2BC45A", colorDark: "#4EE167",
    about: "Moderate minutes plus twice the vigorous minutes." },
  respiration: { key: "respiration", label: "Respiration", short: "Respiration", unit: "brpm", good: -1, digits: 1, color: "#5AA9E6", colorDark: "#6CB6EE",
    about: "Average breaths per minute while asleep. A rise above your usual often comes with illness or strain." },
  napMin: { key: "napMin", label: "Naps", short: "Naps", unit: "min", good: 0, digits: 0, color: "#645AD8", colorDark: "#8A80EE", delta: "abs",
    about: "Minutes of naps your watch detected or you logged. They count toward the day's sleep in the Moodix index." },
  spo2: { key: "spo2", label: "Blood oxygen overnight", short: "SpO2", unit: "%", good: 1, digits: 0, color: "#5AA9E6", colorDark: "#6CB6EE",
    about: "Average pulse oximeter reading while asleep. A drop below your usual can come with poor sleep, altitude or illness. Not a medical measurement." },
  skinTemp: { key: "skinTemp", label: "Skin temperature", short: "Skin temp", unit: "°C", good: -1, digits: 1, color: "#F07A4A", colorDark: "#F58A5E", delta: "abs", noise: 0.25,
    about: "Overnight skin temperature against your own baseline, as Garmin measures it. Half a degree or more above often shows up with illness, alcohol or hard training." },
  vo2max: { key: "vo2max", label: "VO2 max", short: "VO2 max", unit: "", good: 1, digits: 1, color: "#2BC45A", colorDark: "#4EE167", level: true,
    about: "Garmin's estimate of your aerobic fitness, ml/kg/min. It changes slowly and updates after runs or rides with heart rate." },
  endurance: { key: "endurance", label: "Endurance score", short: "Endurance", unit: "", good: 1, digits: 0, color: "#5AA9E6", colorDark: "#6CB6EE", level: true,
    about: "Garmin's measure of how long you can sustain effort, from VO2 max and your recent training." },
  trainingLoad: { key: "trainingLoad", label: "Training load", short: "Training load", unit: "", good: 0, digits: 0, color: "#F35F96", colorDark: "#F77AA8",
    about: "The summed training load of the day's activities (Garmin's EPOC-based load). 0 on rest days." },
  trainingMin: { key: "trainingMin", label: "Training time", short: "Training time", unit: "min", good: 0, digits: 0, color: "#2BC45A", colorDark: "#4EE167",
    about: "Minutes of recorded activities that day." },
};

/** Metrics shown in Trends, in this order (only those with data appear). */
export const TREND_METRICS: MetricKey[] = [
  "hrv", "rhr", "sleepScore", "sleepHours",
  "stress", "bodyBattery", "spo2", "skinTemp",
  "respiration", "napMin", "steps", "intensityMin",
  "trainingLoad", "trainingMin", "vo2max", "endurance",
];

/** How long a level metric (VO2 max, endurance score) is carried forward after its last update. */
const LEVEL_DAYS = 21;

/** Health days with level metrics carried forward between Garmin's updates, so each day has its current value. */
export function fillLevels(days: HealthDay[]): HealthDay[] {
  const keys = (Object.keys(METRICS) as MetricKey[]).filter((k) => METRICS[k].level);
  if (!days.some((d) => keys.some((k) => isNum(d[k])))) return days;
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const last: Partial<Record<MetricKey, { date: ISODate; v: number }>> = {};
  return sorted.map((d) => {
    let out = d;
    for (const k of keys) {
      const v = d[k];
      if (isNum(v)) { last[k] = { date: d.date, v }; continue; }
      const l = last[k];
      if (l && addDays(l.date, LEVEL_DAYS) >= d.date) { if (out === d) out = { ...d }; (out as unknown as Record<string, number>)[k] = l.v; }
    }
    return out;
  });
}

export function value(d: HealthDay | undefined, k: MetricKey): number | undefined {
  const v = d?.[k];
  return isNum(v) ? v : undefined;
}

export function byDate(days: HealthDay[]): Map<ISODate, HealthDay> {
  return new Map(days.map((d) => [d.date, d]));
}

export interface Baseline {
  mean: number;
  sd: number;
  n: number;
}

/**
 * Personal baseline for a metric on a given day: the mean and spread of the
 * `window` days before it (the day itself is excluded). Needs at least `min` values.
 */
export function baselineAt(map: Map<ISODate, HealthDay>, k: MetricKey, date: ISODate, window = 28, min = 7): Baseline | null {
  const xs: number[] = [];
  for (let i = 1; i <= window; i++) {
    const v = value(map.get(addDays(date, -i)), k);
    if (v !== undefined) xs.push(v);
  }
  if (xs.length < min) return null;
  const s = sd(xs);
  return { mean: mean(xs), sd: Number.isFinite(s) && s > 0 ? s : Math.max(Math.abs(mean(xs)) * 0.05, 1e-6), n: xs.length };
}

export function zScore(v: number | undefined, b: Baseline | null): number | undefined {
  if (v === undefined || !b) return undefined;
  return (v - b.mean) / b.sd;
}

export interface SeriesPoint {
  date: ISODate;
  v?: number;
  avg7?: number;
  lo?: number;
  hi?: number;
}

/** Daily values, trailing 7-day average and the ±1 SD baseline band, for a date range. */
export function series(days: HealthDay[], k: MetricKey, from: ISODate, to: ISODate): SeriesPoint[] {
  const map = byDate(days);
  const out: SeriesPoint[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const v = value(map.get(d), k);
    const last7: number[] = [];
    for (let i = 0; i < 7; i++) {
      const x = value(map.get(addDays(d, -i)), k);
      if (x !== undefined) last7.push(x);
    }
    const b = baselineAt(map, k, d);
    out.push({
      date: d,
      v,
      avg7: last7.length >= 3 ? mean(last7) : undefined,
      lo: b ? b.mean - b.sd : undefined,
      hi: b ? b.mean + b.sd : undefined,
    });
  }
  return out;
}

export interface TrendSummary {
  key: MetricKey;
  latest?: number;
  latestDate?: ISODate;
  avg7?: number;
  baseline?: Baseline | null;
  /** 7-day average vs the 28-day baseline before it, in %. */
  deltaPct?: number;
  /** The same in the metric's own unit. */
  delta?: number;
  /** 7-day average vs baseline, in standard deviations. */
  z?: number;
  /** Linear slope across the window, units per week. */
  slopePerWeek?: number;
  /** Whether the movement is good, bad or neither for this metric. */
  verdict: "better" | "worse" | "steady" | "unknown";
}

export function summarize(days: HealthDay[], k: MetricKey, asOf: ISODate, windowDays = 30): TrendSummary {
  const map = byDate(days);
  let latest: number | undefined, latestDate: ISODate | undefined;
  for (let i = 0; i < 10 && latest === undefined; i++) {
    const d = addDays(asOf, -i);
    latest = value(map.get(d), k);
    if (latest !== undefined) latestDate = d;
  }
  const last7: number[] = [];
  for (let i = 0; i < 7; i++) {
    const v = value(map.get(addDays(asOf, -i)), k);
    if (v !== undefined) last7.push(v);
  }
  const avg7 = last7.length >= 3 ? mean(last7) : undefined;
  // baseline: the 28 days before the 7-day window
  const baseline = baselineAt(map, k, addDays(asOf, -6), 28, 10);
  const xs: number[] = [], ys: number[] = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const v = value(map.get(addDays(asOf, -i)), k);
    if (v !== undefined) { xs.push(windowDays - 1 - i); ys.push(v); }
  }
  const slope = ys.length >= 7 ? linreg(xs, ys).slope * 7 : undefined;
  const z = avg7 !== undefined && baseline ? (avg7 - baseline.mean) / baseline.sd : undefined;
  const def = METRICS[k];
  const deltaPct = avg7 !== undefined && baseline && baseline.mean !== 0 && !def.delta ? ((avg7 - baseline.mean) / Math.abs(baseline.mean)) * 100 : undefined;
  const delta = avg7 !== undefined && baseline ? avg7 - baseline.mean : undefined;
  let verdict: TrendSummary["verdict"] = "unknown";
  if (z !== undefined) {
    if (Math.abs(z) < 0.5 || def.good === 0 || (def.noise !== undefined && delta !== undefined && Math.abs(delta) < def.noise)) verdict = "steady";
    else verdict = Math.sign(z) === def.good ? "better" : "worse";
  }
  return { key: k, latest, latestDate, avg7, baseline, deltaPct, delta, z, slopePerWeek: slope, verdict };
}

export function formatMetric(k: MetricKey, v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return "–";
  const def = METRICS[k];
  if (k === "steps") return v >= 10_000 ? `${(v / 1000).toFixed(1)}K` : Math.round(v).toLocaleString("en-US");
  if (k === "skinTemp") return `${v > 0.04 ? "+" : v < -0.04 ? "−" : ""}${Math.abs(v).toFixed(1)}`;
  if (k === "sleepHours") {
    const h = Math.floor(v), m = Math.round((v - h) * 60);
    return m === 60 ? `${h + 1}h 0m` : `${h}h ${m}m`;
  }
  return v.toFixed(def.digits);
}

/** Metric coverage: how many of the last `n` days have a value. */
export function coverage(days: HealthDay[], k: MetricKey, asOf: ISODate, n = 30): number {
  const map = byDate(days);
  let c = 0;
  for (let i = 0; i < n; i++) if (value(map.get(addDays(asOf, -i)), k) !== undefined) c++;
  return c / n;
}
