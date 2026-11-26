import type { GarminActivity, ISODate } from "./types";
import { addDays, parseISODate } from "./stats";

/** "strength_training" → "Strength training", "running" → "Running". */
export function activityLabel(type: string): string {
  const t = type.replace(/_/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "Activity";
}

/** "TEMPO" → "Tempo", "AEROBIC_BASE" → "Aerobic base". */
export function benefitLabel(label?: string): string | undefined {
  if (!label || label === "NO_BENEFIT" || label === "UNKNOWN") return undefined;
  const t = label.toLowerCase().replace(/_/g, " ");
  return t[0].toUpperCase() + t.slice(1);
}

export interface TrainingWeek {
  /** Monday of the week. */
  week: ISODate;
  load: number;
  minutes: number;
  sessions: number;
}

export interface TrainingSummary {
  /** Training load of the last 7 days (Garmin's acute load is a weighted version of this). */
  acute: number;
  /** Average weekly load over the last 28 days. */
  chronic: number;
  /** acute ÷ chronic: around 0.8–1.3 is steady, above 1.5 a sharp jump. */
  ratio?: number;
  sessions7: number;
  minutes7: number;
  weeks: TrainingWeek[];
}

const monday = (d: ISODate) => addDays(d, -((parseISODate(d).getDay() + 6) % 7));

/** Load and time over the last weeks up to `asOf`, from the activity list. */
export function trainingSummary(activities: GarminActivity[], asOf: ISODate, weeks = 12): TrainingSummary {
  const inRange = (a: GarminActivity, days: number) => a.date <= asOf && a.date > addDays(asOf, -days);
  const last7 = activities.filter((a) => inRange(a, 7)), last28 = activities.filter((a) => inRange(a, 28));
  const acute = last7.reduce((s, a) => s + (a.load ?? 0), 0);
  const chronic = last28.reduce((s, a) => s + (a.load ?? 0), 0) / 4;
  const first = monday(addDays(asOf, -7 * (weeks - 1)));
  const out: TrainingWeek[] = [];
  for (let w = first; w <= asOf; w = addDays(w, 7)) {
    const xs = activities.filter((a) => a.date >= w && a.date < addDays(w, 7) && a.date <= asOf);
    out.push({ week: w, load: xs.reduce((s, a) => s + (a.load ?? 0), 0), minutes: xs.reduce((s, a) => s + a.durationMin, 0), sessions: xs.length });
  }
  return {
    acute, chronic, ratio: chronic > 0 ? acute / chronic : undefined,
    sessions7: last7.length, minutes7: last7.reduce((s, a) => s + a.durationMin, 0), weeks: out,
  };
}

/** "45 min", "1 h 32 min". */
export function minutes(m: number): string {
  const r = Math.round(m);
  return r < 60 ? `${r} min` : `${Math.floor(r / 60)} h${r % 60 ? ` ${r % 60} min` : ""}`;
}
