import type { CheckIn, HealthDay, ISODate, MetricKey, Mood, Trade } from "./types";
import { byDate, value } from "./metrics";
import { readinessSeries, type Readiness, MOOD_ORDER } from "./readiness";
import { dailyTrading, type TradingDay } from "./trading";
import { addDays, corrP, isNum, mean, sd, spearman, welchP } from "./stats";

/** A trading day joined with that morning's body state. */
export interface JoinedDay {
  date: ISODate;
  trading: TradingDay;
  health?: HealthDay;
  readiness?: Readiness;
}

/** Joins trading days with that morning's health. Pass TradingDay[] (from accounts) or raw trades. */
export function joinDays(health: HealthDay[], days: TradingDay[] | Trade[], checkins: CheckIn[] = []): JoinedDay[] {
  const hmap = byDate(health);
  const rmap = readinessSeries(health, checkins);
  const tdays = days.length && "openedAt" in days[0] ? [...dailyTrading(days as Trade[]).values()] : (days as TradingDay[]);
  return [...tdays]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) => ({ date: t.date, trading: t, health: hmap.get(t.date), readiness: rmap.get(t.date) }));
}

export type Feature = MetricKey | "readiness";

export const FEATURES: { key: Feature; label: string }[] = [
  { key: "readiness", label: "Moodix index" },
  { key: "hrv", label: "HRV" },
  { key: "rhr", label: "Resting HR" },
  { key: "sleepScore", label: "Sleep score" },
  { key: "sleepHours", label: "Sleep duration" },
  { key: "stress", label: "Stress" },
  { key: "bodyBattery", label: "Body Battery" },
  { key: "spo2", label: "Blood oxygen" },
  { key: "skinTemp", label: "Skin temperature" },
  { key: "respiration", label: "Respiration" },
  { key: "napMin", label: "Naps" },
  { key: "steps", label: "Steps (day before)" },
  { key: "trainingLoad", label: "Training load (day before)" },
  { key: "trainingMin", label: "Training time (day before)" },
];

/** Features that happen over the day, so the day before is what shapes the morning's decision. */
const DAY_BEFORE: Feature[] = ["steps", "trainingLoad", "trainingMin"];

export function featureOf(j: JoinedDay, f: Feature, prevHealth?: HealthDay): number | undefined {
  if (f === "readiness") return j.readiness?.score;
  if (DAY_BEFORE.includes(f)) return value(prevHealth, f as MetricKey);
  return value(j.health, f);
}

export interface Correlation {
  feature: Feature;
  label: string;
  rho: number;
  p: number;
  n: number;
}

/** Spearman correlation of each feature with daily P&L. */
export function correlations(joined: JoinedDay[], health: HealthDay[], outcome: (d: TradingDay) => number = (d) => d.pnl): Correlation[] {
  const hmap = byDate(health);
  return FEATURES.map(({ key, label }) => {
    const xs: number[] = [], ys: number[] = [];
    for (const j of joined) {
      const x = featureOf(j, key, hmap.get(addDays(j.date, -1)));
      if (isNum(x)) { xs.push(x); ys.push(outcome(j.trading)); }
    }
    const rho = spearman(xs, ys);
    return { feature: key, label, rho, p: corrP(rho, xs.length), n: xs.length };
  }).filter((c) => c.n >= 8 && Number.isFinite(c.rho));
}

export interface Bucket {
  key: string;
  label: string;
  n: number;
  avgPnl: number;
  totalPnl: number;
  winRate: number;
  tradesPerDay: number;
  /** Share of days that ended green. */
  greenDays: number;
}

function bucket(key: string, label: string, ds: JoinedDay[]): Bucket {
  const wins = ds.reduce((s, d) => s + d.trading.wins, 0);
  const trades = ds.reduce((s, d) => s + d.trading.trades, 0);
  return {
    key, label, n: ds.length,
    avgPnl: ds.length ? mean(ds.map((d) => d.trading.pnl)) : NaN,
    totalPnl: ds.reduce((s, d) => s + d.trading.pnl, 0),
    winRate: trades ? wins / trades : NaN,
    tradesPerDay: ds.length ? trades / ds.length : NaN,
    greenDays: ds.length ? ds.filter((d) => d.trading.pnl > 0).length / ds.length : NaN,
  };
}

export function byMood(joined: JoinedDay[]): (Bucket & { mood: Mood })[] {
  return MOOD_ORDER.map((m) => ({ ...bucket(m, m, joined.filter((j) => j.readiness?.mood === m)), mood: m })).filter((b) => b.n > 0);
}

/** Splits trading days into readiness thirds (by your own distribution). */
export function byReadinessThirds(joined: JoinedDay[]): Bucket[] {
  const ds = joined.filter((j) => j.readiness).sort((a, b) => a.readiness!.score - b.readiness!.score);
  if (ds.length < 9) return [];
  const a = Math.floor(ds.length / 3), b = Math.floor((2 * ds.length) / 3);
  const lo = ds.slice(0, a), mid = ds.slice(a, b), hi = ds.slice(b);
  const r = (x: JoinedDay[]) => `${Math.round(x[0].readiness!.score)}–${Math.round(x[x.length - 1].readiness!.score)}`;
  return [bucket("low", `Low · ${r(lo)}`, lo), bucket("mid", `Mid · ${r(mid)}`, mid), bucket("high", `High · ${r(hi)}`, hi)];
}

export interface Threshold {
  feature: Feature;
  label: string;
  cut: number;
  below: Bucket;
  above: Bucket;
  p: number;
}

/**
 * Finds the cut-point on a feature that best separates good and bad trading days
 * (largest gap in mean P&L, each side ≥ 20% of days and ≥ 6 days).
 */
export function bestThreshold(joined: JoinedDay[], feature: Feature, label: string): Threshold | null {
  const ds = joined.map((j) => ({ j, x: featureOf(j, feature) })).filter((d): d is { j: JoinedDay; x: number } => isNum(d.x));
  if (ds.length < 16) return null;
  ds.sort((a, b) => a.x - b.x);
  const minSide = Math.max(6, Math.ceil(ds.length * 0.2));
  let best: { i: number; gap: number } | null = null;
  for (let i = minSide; i <= ds.length - minSide; i++) {
    if (ds[i].x === ds[i - 1].x) continue;
    const lo = mean(ds.slice(0, i).map((d) => d.j.trading.pnl)), hi = mean(ds.slice(i).map((d) => d.j.trading.pnl));
    const gap = Math.abs(hi - lo);
    if (!best || gap > best.gap) best = { i, gap };
  }
  if (!best) return null;
  const below = ds.slice(0, best.i).map((d) => d.j), above = ds.slice(best.i).map((d) => d.j);
  const cut = (ds[best.i - 1].x + ds[best.i].x) / 2;
  return {
    feature, label, cut,
    below: bucket("below", "below", below), above: bucket("above", "above", above),
    p: welchP(below.map((d) => d.trading.pnl), above.map((d) => d.trading.pnl)),
  };
}

/* --- Today's edge: nearest neighbours in body-state space -------------- */

const KNN_FEATURES: Feature[] = ["hrv", "rhr", "sleepScore", "sleepHours", "stress", "bodyBattery"];

export interface EdgeForecast {
  /** Mean daily P&L on the k most similar past days. */
  expectedPnl: number;
  /** Standard error of that mean. */
  se: number;
  winRate: number;
  greenDays: number;
  tradesPerDay: number;
  k: number;
  /** Mean P&L across all days, for comparison. */
  baselinePnl: number;
  neighbours: JoinedDay[];
  /** "strong" when the neighbours differ clearly from your average. */
  signal: "positive" | "negative" | "neutral";
  features: Feature[];
}

export function forecastEdge(joined: JoinedDay[], todayHealth: HealthDay | undefined, todayReadiness: Readiness | undefined, k = 15): EdgeForecast | null {
  if (!todayHealth || joined.length < 20) return null;
  const feats = KNN_FEATURES.filter((f) => isNum(value(todayHealth, f as MetricKey)) && joined.filter((j) => isNum(featureOf(j, f))).length >= joined.length * 0.6);
  if (feats.length < 2) return null;
  const stats = feats.map((f) => {
    const xs = joined.map((j) => featureOf(j, f)).filter(isNum);
    return { f, m: mean(xs), s: sd(xs) || 1 };
  });
  const target = stats.map(({ f, m, s }) => (value(todayHealth, f as MetricKey)! - m) / s);
  const scored = joined
    .filter((j) => j.date !== todayHealth.date)
    .map((j) => {
      let d = 0, c = 0;
      stats.forEach(({ f, m, s }, i) => {
        const x = featureOf(j, f);
        if (isNum(x)) { d += ((x - m) / s - target[i]) ** 2; c++; }
      });
      // Readiness acts as a tie-breaker so the overall state matches too.
      if (todayReadiness && j.readiness) d += ((todayReadiness.score - j.readiness.score) / 15) ** 2 * 0.5;
      return { j, dist: c >= feats.length * 0.6 ? Math.sqrt(d / c) : Infinity };
    })
    .filter((x) => Number.isFinite(x.dist))
    .sort((a, b) => a.dist - b.dist);
  const kk = Math.min(k, scored.length);
  if (kk < 8) return null;
  const nb = scored.slice(0, kk).map((x) => x.j);
  const pnl = nb.map((j) => j.trading.pnl);
  const exp = mean(pnl), se = sd(pnl) / Math.sqrt(kk);
  const all = joined.map((j) => j.trading.pnl);
  const base = mean(all);
  const wins = nb.reduce((s, j) => s + j.trading.wins, 0), trades = nb.reduce((s, j) => s + j.trading.trades, 0);
  const diff = exp - base;
  return {
    expectedPnl: exp,
    se,
    winRate: trades ? wins / trades : NaN,
    greenDays: nb.filter((j) => j.trading.pnl > 0).length / kk,
    tradesPerDay: trades / kk,
    k: kk,
    baselinePnl: base,
    neighbours: nb,
    signal: Math.abs(diff) > se ? (diff > 0 ? "positive" : "negative") : "neutral",
    features: feats,
  };
}
