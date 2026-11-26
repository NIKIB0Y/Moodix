import type { CheckIn, HealthDay, ISODate, Mood } from "./types";
import { baselineAt, byDate, value, zScore } from "./metrics";
import { clamp } from "./stats";

export interface ReadinessPart {
  key: "recovery" | "sleep" | "stress" | "energy";
  label: string;
  score: number; // 0–100
  weight: number;
  detail: string;
}

export interface Readiness {
  date: ISODate;
  /** The Moodix index, 0–100. */
  score: number;
  mood: Mood;
  parts: ReadinessPart[];
  /** 0–1: how much of the expected input was available. */
  confidence: number;
}

export const MOOD_META: Record<Mood, { label: string; orb: "blue" | "green" | "orange" | "red" | "purple"; line: string; trading: string }> = {
  calm: { label: "Calm", orb: "blue", line: "Recovered and settled.", trading: "Your clearest state: a good morning for decisions." },
  balanced: { label: "Balanced", orb: "green", line: "Steady, nothing stands out.", trading: "A normal morning. Act on your plan, not on impulse." },
  energised: { label: "Energised", orb: "orange", line: "Charged up, a little wired.", trading: "Watch for chasing moves and sizing up." },
  stressed: { label: "Stressed", orb: "red", line: "Load is high, recovery is behind.", trading: "Manage what you hold. New positions can wait." },
  low: { label: "Low", orb: "purple", line: "Tired. Recovery is lagging.", trading: "Review, don't act. Decisions can wait a day." },
};

export const MOOD_ORDER: Mood[] = ["calm", "balanced", "energised", "stressed", "low"];

const pct = (z: number) => clamp(50 + z * 18, 0, 100);

/**
 * The Moodix index blends four parts, each scored 0–100:
 *  · Recovery — HRV and resting HR against your own 28-day baseline
 *  · Sleep    — sleep score and duration
 *  · Stress   — all-day average stress (absolute and vs baseline)
 *  · Energy   — morning Body Battery
 * Missing parts are dropped and the remaining weights renormalised.
 */
export function readinessFor(date: ISODate, map: Map<ISODate, HealthDay>, checkin?: CheckIn): Readiness | null {
  const d = map.get(date);
  if (!d) return null;
  const parts: ReadinessPart[] = [];

  const zh = zScore(value(d, "hrv"), baselineAt(map, "hrv", date));
  const zr = zScore(value(d, "rhr"), baselineAt(map, "rhr", date));
  if (zh !== undefined || zr !== undefined) {
    const z = (zh ?? 0) * (zr !== undefined ? 0.6 : 1) - (zr ?? 0) * (zh !== undefined ? 0.4 : 1);
    const bits: string[] = [];
    if (zh !== undefined) bits.push(`HRV ${fmtZ(zh)}`);
    if (zr !== undefined) bits.push(`resting HR ${fmtZ(zr)}`);
    parts.push({ key: "recovery", label: "Recovery", score: pct(z), weight: 0.35, detail: bits.join(" · ") + " vs baseline" });
  }

  const ss = value(d, "sleepScore"), sh = value(d, "sleepHours");
  if (ss !== undefined || sh !== undefined) {
    const durScore = sh !== undefined ? clamp(100 - Math.abs(Math.min(sh, 8.5) - 8) * 22, 0, 100) : undefined;
    const score = ss !== undefined && durScore !== undefined ? ss * 0.6 + durScore * 0.4 : (ss ?? durScore)!;
    const bits: string[] = [];
    if (ss !== undefined) bits.push(`score ${Math.round(ss)}`);
    if (sh !== undefined) bits.push(`${sh.toFixed(1)} h`);
    parts.push({ key: "sleep", label: "Sleep", score, weight: 0.3, detail: bits.join(" · ") });
  }

  const st = value(d, "stress");
  if (st !== undefined) {
    const zs = zScore(st, baselineAt(map, "stress", date));
    const abs = clamp(100 - (st - 15) * 2.2, 0, 100);
    const score = zs !== undefined ? abs * 0.5 + pct(-zs) * 0.5 : abs;
    parts.push({ key: "stress", label: "Stress", score, weight: 0.15, detail: `avg ${Math.round(st)}${zs !== undefined ? ` · ${fmtZ(zs)} vs baseline` : ""}` });
  }

  const bb = value(d, "bodyBattery");
  if (bb !== undefined) parts.push({ key: "energy", label: "Energy", score: clamp(bb, 0, 100), weight: 0.2, detail: `Body Battery ${Math.round(bb)}` });

  if (!parts.length) return null;
  const wsum = parts.reduce((s, p) => s + p.weight, 0);
  let score = parts.reduce((s, p) => s + p.score * p.weight, 0) / wsum;

  // A check-in nudges the score by at most ±6: your own read of the day matters, but the body decides.
  if (checkin) score = clamp(score + ((checkin.focus + checkin.calm) / 2 - 50) * 0.12, 0, 100);

  const stressPart = parts.find((p) => p.key === "stress")?.score;
  const energy = parts.find((p) => p.key === "energy")?.score;
  return { date, score, mood: classify(score, stressPart, energy, d), parts, confidence: wsum };
}

/**
 * Mood is the index plus its shape:
 *  high and settled → Calm; high and charged with elevated stress → Energised;
 *  low and stressed → Stressed; low without stress → Low (fatigue); otherwise Balanced.
 */
export function classify(score: number, stressScore: number | undefined, energy: number | undefined, d?: HealthDay): Mood {
  const stressed = stressScore !== undefined && stressScore < 45;
  if (score < 48) return stressed ? "stressed" : "low";
  if (score < 56 && stressed) return "stressed";
  if (score >= 68) {
    const charged = (energy ?? 0) >= 80 && ((stressScore ?? 100) < 62 || (d?.intensityMin ?? 0) > 60);
    return charged ? "energised" : "calm";
  }
  return "balanced";
}

export function readinessSeries(days: HealthDay[], checkins: CheckIn[] = []): Map<ISODate, Readiness> {
  const map = byDate(days);
  const ci = new Map(checkins.map((c) => [c.date, c]));
  const out = new Map<ISODate, Readiness>();
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const r = readinessFor(d.date, map, ci.get(d.date));
    if (r) out.set(d.date, r);
  }
  return out;
}

function fmtZ(z: number) {
  const s = z >= 0 ? "+" : "−";
  return `${s}${Math.abs(z).toFixed(1)}σ`;
}
