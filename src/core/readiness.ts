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

/** Naps count toward the day's sleep, up to this much. */
export const NAP_CREDIT_MIN = 90;

/** Last night's sleep plus the day's naps (capped), hours. */
export function effectiveSleep(d: HealthDay | undefined): number | undefined {
  if (d?.sleepHours === undefined) return undefined;
  return d.sleepHours + Math.min(d.napMin ?? 0, NAP_CREDIT_MIN) / 60;
}

export interface BodySignal {
  key: "skinTemp" | "spo2" | "respiration";
  /** How strongly it counts against recovery, in standard deviations (0–1.5). */
  weight: number;
  text: string;
}

/**
 * Overnight signs of strain or oncoming illness: skin temperature well above your baseline,
 * blood oxygen clearly below your usual, breathing rate clearly above it. Each is a weak signal
 * alone; together they're one of the better early warnings a watch gives.
 */
export function bodySignals(date: ISODate, map: Map<ISODate, HealthDay>): BodySignal[] {
  const d = map.get(date);
  const out: BodySignal[] = [];
  const t = value(d, "skinTemp");
  if (t !== undefined && t >= 0.5) out.push({ key: "skinTemp", weight: Math.min(1.5, (t - 0.2) / 0.4), text: `skin temperature +${t.toFixed(1)} °C` });
  const o = value(d, "spo2"), zo = zScore(o, baselineAt(map, "spo2", date));
  if (o !== undefined && zo !== undefined && zo <= -1.5) out.push({ key: "spo2", weight: Math.min(1, (-zo - 1) * 0.5), text: `blood oxygen ${Math.round(o)}%, below your usual` });
  const b = value(d, "respiration"), zb = zScore(b, baselineAt(map, "respiration", date));
  if (b !== undefined && zb !== undefined && zb >= 1.5) out.push({ key: "respiration", weight: Math.min(1, (zb - 1) * 0.5), text: `breathing rate ${b.toFixed(1)}/min, above your usual` });
  return out;
}

/**
 * The Moodix index blends four parts, each scored 0–100:
 *  · Recovery — HRV and resting HR against your own 28-day baseline, minus overnight strain
 *               signals (skin temperature, blood oxygen, breathing rate)
 *  · Sleep    — sleep score, and duration (naps included) against Garmin's sleep need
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
  const signals = bodySignals(date, map);
  const strain = Math.min(2, signals.reduce((s, x) => s + x.weight, 0));
  if (zh !== undefined || zr !== undefined || signals.length) {
    const z = (zh ?? 0) * (zr !== undefined ? 0.6 : 1) - (zr ?? 0) * (zh !== undefined ? 0.4 : 1);
    const bits: string[] = [];
    if (zh !== undefined) bits.push(`HRV ${fmtZ(zh)}`);
    if (zr !== undefined) bits.push(`resting HR ${fmtZ(zr)}`);
    const base = bits.length ? bits.join(" · ") + " vs baseline" : "";
    parts.push({ key: "recovery", label: "Recovery", score: pct(z - strain), weight: 0.35, detail: [base, ...signals.map((s) => s.text)].filter(Boolean).join(" · ") });
  }

  const ss = value(d, "sleepScore"), sh = value(d, "sleepHours");
  if (ss !== undefined || sh !== undefined) {
    const need = clamp(d.sleepNeedH ?? 8, 6.5, 10);
    const eff = effectiveSleep(d);
    const durScore = eff !== undefined ? clamp(100 - Math.abs(Math.min(eff, need + 0.5) - need) * 22, 0, 100) : undefined;
    const score = ss !== undefined && durScore !== undefined ? ss * 0.6 + durScore * 0.4 : (ss ?? durScore)!;
    const bits: string[] = [];
    if (ss !== undefined) bits.push(`score ${Math.round(ss)}`);
    if (sh !== undefined) bits.push(`${sh.toFixed(1)} h${d.napMin ? ` + ${Math.round(d.napMin)} min nap` : ""}`);
    if (d.sleepNeedH !== undefined) bits.push(`need ${d.sleepNeedH.toFixed(1)} h`);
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

/** Typical (index, stress-part score, energy) for each mood, for blending moods by closeness. */
const MOOD_PROTO: Record<Mood, [number, number, number]> = {
  calm: [78, 70, 70],
  balanced: [60, 60, 60],
  energised: [76, 52, 88],
  stressed: [40, 32, 45],
  low: [38, 65, 32],
};

export interface MoodShare { mood: Mood; w: number }

/**
 * How much of each mood a morning holds: the classified mood leads (at least 55 %), and the
 * moods it's close to (by index, stress and energy) share the rest. Shares under 7 % are dropped.
 * The orb mixes its colours in these proportions.
 */
export function moodMix(r: Readiness): MoodShare[] {
  const part = (k: ReadinessPart["key"]) => r.parts.find((p) => p.key === k)?.score;
  const s = r.score, st = part("stress") ?? 55, en = part("energy") ?? s;
  const raw = MOOD_ORDER.map((mood) => {
    const [ps, pst, pen] = MOOD_PROTO[mood];
    const d2 = ((s - ps) / 9) ** 2 + ((st - pst) / 16) ** 2 + ((en - pen) / 18) ** 2;
    return { mood, w: Math.exp(-d2 / 2) };
  });
  const total = raw.reduce((a, x) => a + x.w, 0) || 1;
  const main = Math.max(0.55, (raw.find((x) => x.mood === r.mood)?.w ?? 0) / total);
  const others = raw.filter((x) => x.mood !== r.mood);
  const otherTotal = others.reduce((a, x) => a + x.w, 0);
  const shares = [{ mood: r.mood, w: main }, ...others.map((x) => ({ mood: x.mood, w: otherTotal > 0 ? ((1 - main) * x.w) / otherTotal : 0 }))]
    .filter((x) => x.mood === r.mood || x.w >= 0.07);
  const sum = shares.reduce((a, x) => a + x.w, 0);
  return shares.map((x) => ({ mood: x.mood, w: x.w / sum })).sort((a, b) => b.w - a.w);
}
