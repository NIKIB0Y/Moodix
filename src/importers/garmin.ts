import type { HealthDay, HealthSource } from "../core/types";
import { isNum } from "../core/stats";

/*
 * Reads Garmin data from:
 *  1. The account data export (Garmin Connect › Account › Data Management › Export your data),
 *     a ZIP whose DI_CONNECT folders hold daily summaries (UDSFile_*.json), sleep
 *     (*_sleepData.json), health status / HRV and training readiness files.
 *  2. Any single JSON file from that export.
 *  3. moodix-garmin.json written by tools/garmin_sync.py.
 * Records are recognised by their fields rather than by file name, so small
 * format changes on Garmin's side don't break the import.
 */

type Json = unknown;
type Rec = Record<string, Json>;
const isRec = (v: Json): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

export interface GarminAccumulator {
  days: Map<string, HealthDay>;
  /** Which kinds of records were found, e.g. "daily summary", "sleep". */
  kinds: Set<string>;
  files: number;
}

export const newAccumulator = (): GarminAccumulator => ({ days: new Map(), kinds: new Set(), files: 0 });

function dateOf(r: Rec): string | undefined {
  const c = r.calendarDate ?? r.summaryDate ?? r.date ?? r.day;
  if (typeof c === "string" && /^\d{4}-\d{2}-\d{2}/.test(c)) return c.slice(0, 10);
  if (isRec(c) && typeof c.date === "string") return c.date.slice(0, 10);
  return undefined;
}

function merge(acc: GarminAccumulator, date: string, patch: Partial<HealthDay>, source: HealthSource) {
  const d = acc.days.get(date) ?? { date, source };
  for (const [k, v] of Object.entries(patch)) if (isNum(v)) (d as unknown as Record<string, number>)[k] = v;
  acc.days.set(date, d);
}

const num = (v: Json): number | undefined => (isNum(v) ? v : undefined);
const pos = (v: Json): number | undefined => (isNum(v) && v > 0 ? v : undefined);

/** Extracts what it can from one record. Returns the kind recognised, if any. */
function readRecord(r: Rec, acc: GarminAccumulator, source: HealthSource): string | undefined {
  const date = dateOf(r);
  if (!date) return undefined;

  // Daily summary (UDS)
  if ("totalSteps" in r || "restingHeartRate" in r || "allDayStress" in r || "bodyBattery" in r || "averageStressLevel" in r) {
    const stressList = isRec(r.allDayStress) && Array.isArray(r.allDayStress.aggregatorList) ? (r.allDayStress.aggregatorList as Rec[]) : [];
    const stressTotal = stressList.find((a) => a.type === "TOTAL") ?? stressList[0];
    const bbList = isRec(r.bodyBattery) && Array.isArray(r.bodyBattery.bodyBatteryStatList) ? (r.bodyBattery.bodyBatteryStatList as Rec[]) : [];
    const bb = (t: string) => num(bbList.find((s) => s.bodyBatteryStatType === t)?.statsValue);
    const resp = isRec(r.respiration) ? r.respiration : undefined;
    merge(acc, date, {
      steps: num(r.totalSteps),
      rhr: pos(r.restingHeartRate) ?? pos(r.currentDayRestingHeartRate),
      stress: pos(stressTotal?.averageStressLevel) ?? pos(r.averageStressLevel),
      bodyBattery: bb("HIGHEST") ?? num(r.bodyBatteryHighestValue),
      bodyBatteryLow: bb("LOWEST") ?? num(r.bodyBatteryLowestValue),
      activeKcal: num(r.activeKilocalories),
      intensityMin: isNum(r.moderateIntensityMinutes) || isNum(r.vigorousIntensityMinutes)
        ? (num(r.moderateIntensityMinutes) ?? 0) + 2 * (num(r.vigorousIntensityMinutes) ?? 0) : undefined,
      respiration: pos(resp?.avgSleepRespirationValue) ?? pos(r.avgSleepRespirationValue),
    }, source);
    return "daily summary";
  }

  // Sleep
  if ("deepSleepSeconds" in r || "sleepStartTimestampGMT" in r || "sleepTimeSeconds" in r) {
    const deep = num(r.deepSleepSeconds), light = num(r.lightSleepSeconds), rem = num(r.remSleepSeconds), awake = num(r.awakeSleepSeconds);
    const total = num(r.sleepTimeSeconds) ?? (deep !== undefined || light !== undefined || rem !== undefined ? (deep ?? 0) + (light ?? 0) + (rem ?? 0) : undefined);
    const sc = isRec(r.sleepScores) ? r.sleepScores : undefined;
    const overall = sc ? num(sc.overallScore) ?? (isRec(sc.overall) ? num(sc.overall.value) : undefined) : undefined;
    if (!total) return undefined; // naps / unconfirmed windows
    merge(acc, date, {
      sleepHours: total / 3600,
      deepHours: deep !== undefined ? deep / 3600 : undefined,
      lightHours: light !== undefined ? light / 3600 : undefined,
      remHours: rem !== undefined ? rem / 3600 : undefined,
      awakeHours: awake !== undefined ? awake / 3600 : undefined,
      sleepScore: overall ?? (isRec(r.overallSleepScore) ? num(r.overallSleepScore.value) : num(r.overallSleepScore)),
      respiration: pos(r.averageRespiration) ?? pos(r.averageRespirationValue),
    }, source);
    return "sleep";
  }

  // HRV (several shapes)
  const hrvSummary = isRec(r.hrvSummary) ? r.hrvSummary : r;
  if ("lastNightAvg" in hrvSummary || "weeklyAvg" in hrvSummary) {
    const v = pos(hrvSummary.lastNightAvg) ?? pos(hrvSummary.weeklyAvg);
    if (v) { merge(acc, date, { hrv: v }, source); return "HRV"; }
  }
  if (Array.isArray(r.metrics)) {
    let hit = false;
    for (const m of r.metrics as Json[]) {
      if (!isRec(m)) continue;
      const t = String(m.type ?? m.metricType ?? "").toUpperCase();
      const v = pos(m.value);
      if (!v) continue;
      if (t === "HRV") { merge(acc, date, { hrv: v }, source); hit = true; }
      else if (t === "RESPIRATION") { merge(acc, date, { respiration: v }, source); hit = true; }
      else if (t === "HR" && !acc.days.get(date)?.rhr) { merge(acc, date, { rhr: v }, source); hit = true; }
    }
    if (hit) return "health status";
  }

  // Training readiness
  if ("score" in r && ("level" in r || "feedbackLong" in r || "recoveryTime" in r || "hrvFactorPercent" in r)) {
    const v = num(r.score);
    if (v !== undefined) { merge(acc, date, { garminReadiness: v }, source); return "training readiness"; }
  }
  return undefined;
}

function walk(v: Json, acc: GarminAccumulator, source: HealthSource, depth = 0) {
  if (depth > 4) return;
  if (Array.isArray(v)) { for (const x of v) walk(x, acc, source, depth + 1); return; }
  if (!isRec(v)) return;
  const kind = readRecord(v, acc, source);
  if (kind) { acc.kinds.add(kind); return; }
  for (const x of Object.values(v)) if (typeof x === "object" && x) walk(x, acc, source, depth + 1);
}

/** Parses one JSON document (any file from the export, or moodix-garmin.json). */
export function readGarminJSON(json: Json, acc: GarminAccumulator, source: HealthSource = "garmin-export") {
  acc.files++;
  if (isRec(json) && json.moodix && Array.isArray(json.days)) {
    for (const d of json.days as Json[]) {
      if (!isRec(d) || typeof d.date !== "string") continue;
      const { date: _d, source: _s, ...rest } = d as unknown as HealthDay;
      merge(acc, d.date.slice(0, 10), rest, "garmin-sync");
    }
    acc.kinds.add("Moodix sync file");
    return;
  }
  walk(json, acc, source);
}

export function finish(acc: GarminAccumulator): HealthDay[] {
  return [...acc.days.values()]
    .filter((d) => Object.keys(d).length > 2)
    .map(cleanDay)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function cleanDay(d: HealthDay): HealthDay {
  const r = (v: number | undefined, f = 1) => (v === undefined ? undefined : Math.round(v * f) / f);
  const out: HealthDay = { ...d };
  out.sleepHours = r(d.sleepHours, 100);
  out.deepHours = r(d.deepHours, 100);
  out.remHours = r(d.remHours, 100);
  out.lightHours = r(d.lightHours, 100);
  out.awakeHours = r(d.awakeHours, 100);
  for (const k of Object.keys(out) as (keyof HealthDay)[]) if (out[k] === undefined) delete out[k];
  return out;
}

const RELEVANT = /(DI-Connect-(Aggregator|Wellness|Metrics|User)|UDSFile|sleep|hrv|healthStatus|TrainingReadiness|moodix)/i;

/** Unzips a Garmin export (only the JSON files that can hold wellness data). */
export async function readGarminZip(buf: ArrayBuffer, acc: GarminAccumulator) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const files = unzipSync(new Uint8Array(buf), {
    filter: (f) => f.name.toLowerCase().endsWith(".json") && RELEVANT.test(f.name) && f.originalSize < 60_000_000,
  });
  for (const [, data] of Object.entries(files)) {
    try { readGarminJSON(JSON.parse(strFromU8(data)), acc); } catch { /* skip unreadable file */ }
  }
}
