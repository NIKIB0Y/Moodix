import type { GarminActivity, GarminFitness, HealthDay, HealthSource, ISODate } from "../core/types";
import { addDays, isNum } from "../core/stats";

/*
 * Reads Garmin data from:
 *  1. The account data export (Garmin Connect › Account › Data Management › Export your data),
 *     a ZIP whose DI_CONNECT folders hold daily summaries (UDSFile_*.json), sleep
 *     (*_sleepData.json), health status / HRV and training readiness files.
 *  2. Any single JSON file from that export.
 *  3. Garmin Connect API responses, from the built-in sync.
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

/** Sets the given fields on a day. `soft` only fills fields that are still empty (for fallbacks). */
function merge(acc: GarminAccumulator, date: string, patch: Partial<HealthDay>, source: HealthSource, soft = false) {
  const d = acc.days.get(date) ?? { date, source };
  const rec = d as unknown as Record<string, number>;
  for (const [k, v] of Object.entries(patch)) if (isNum(v) && !(soft && isNum(rec[k]))) rec[k] = v;
  if (Object.keys(d).length > 2) acc.days.set(date, d);
}

const num = (v: Json): number | undefined => (isNum(v) ? v : undefined);
const pos = (v: Json): number | undefined => (isNum(v) && v > 0 ? v : undefined);
const str = (v: Json): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** Values outside a plausible range are dropped (Garmin sends 0 or -1 for "no reading" in places). */
const within = (v: number | undefined, lo: number, hi: number) => (v !== undefined && v >= lo && v <= hi ? v : undefined);

/** One night (and that day's naps) from a sleep record: the API's dailySleepDTO or an export sleep file. */
function readSleep(r: Rec, date: string, acc: GarminAccumulator, source: HealthSource): boolean {
  const deep = num(r.deepSleepSeconds), light = num(r.lightSleepSeconds), rem = num(r.remSleepSeconds), awake = num(r.awakeSleepSeconds);
  const total = num(r.sleepTimeSeconds) ?? (deep !== undefined || light !== undefined || rem !== undefined ? (deep ?? 0) + (light ?? 0) + (rem ?? 0) : undefined);
  const sc = isRec(r.sleepScores) ? r.sleepScores : undefined;
  const overall = sc ? num(sc.overallScore) ?? (isRec(sc.overall) ? num(sc.overall.value) : undefined) : undefined;
  const need = isRec(r.sleepNeed) ? num(r.sleepNeed.actual) : undefined;
  const night = !!total;
  if (night) merge(acc, date, {
    sleepHours: total / 3600,
    deepHours: deep !== undefined ? deep / 3600 : undefined,
    lightHours: light !== undefined ? light / 3600 : undefined,
    remHours: rem !== undefined ? rem / 3600 : undefined,
    awakeHours: awake !== undefined ? awake / 3600 : undefined,
    sleepScore: overall ?? (isRec(r.overallSleepScore) ? num(r.overallSleepScore.value) : num(r.overallSleepScore)),
    respiration: pos(r.averageRespiration) ?? pos(r.averageRespirationValue),
    sleepNeedH: within(need !== undefined ? need / 60 : undefined, 4, 12),
    spo2: within(pos(r.averageSpO2Value) ?? pos(r.avgSpO2), 70, 100),
    spo2Low: within(pos(r.lowestSpO2Value), 50, 100),
  }, source);
  // Naps: a recorded day with no nap reports 0, which is worth keeping (it says "no nap", not "no data").
  if (night || r.id) merge(acc, date, { napMin: isNum(r.napTimeSeconds) ? r.napTimeSeconds / 60 : undefined }, source);
  return night;
}

/** Garmin training status phrases look like "PRODUCTIVE_3" or "NO_STATUS". */
function statusLabel(phrase: string): string {
  const key = phrase.replace(/_\d+$/, "");
  return key.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Extracts what it can from one record. Returns the kind recognised, if any. */
function readRecord(r: Rec, acc: GarminAccumulator, source: HealthSource): string | undefined {
  // Sleep as the API sends it: { dailySleepDTO, dailyNapDTOS, avgSkinTempDeviationC, wellnessSpO2SleepSummaryDTO, … }
  if (isRec(r.dailySleepDTO)) {
    const dto = r.dailySleepDTO, date = dateOf(dto);
    if (!date) return undefined;
    const night = readSleep(dto, date, acc, source);
    const naps = Array.isArray(r.dailyNapDTOS) ? (r.dailyNapDTOS as Json[]).filter(isRec) : [];
    if (naps.length && !isNum(dto.napTimeSeconds)) merge(acc, date, { napMin: naps.reduce((s, n) => s + (num(n.napTimeSec) ?? 0), 0) / 60 }, source);
    const spo = isRec(r.wellnessSpO2SleepSummaryDTO) ? r.wellnessSpO2SleepSummaryDTO : undefined;
    if (night) merge(acc, date, {
      skinTemp: r.skinTempDataExists === false ? undefined : within(num(r.avgSkinTempDeviationC), -5, 5),
      spo2: within(pos(spo?.averageSpO2), 70, 100),
      spo2Low: within(pos(spo?.lowestSpO2), 50, 100),
    }, source);
    if (night) merge(acc, date, { hrv: pos(r.avgOvernightHrv), rhr: pos(r.restingHeartRate) }, source, true);
    return "sleep";
  }

  // VO2 max (maxmet): { generic: { calendarDate, vo2MaxPreciseValue, … }, cycling: { … } }
  if (isRec(r.generic) || (isRec(r.cycling) && "userId" in r)) {
    const g = isRec(r.generic) && (pos(r.generic.vo2MaxPreciseValue) ?? pos(r.generic.vo2MaxValue)) ? r.generic : isRec(r.cycling) ? r.cycling : undefined;
    const date = g && dateOf(g);
    const v = g && within(pos(g.vo2MaxPreciseValue) ?? pos(g.vo2MaxValue), 10, 100);
    if (date && v) { merge(acc, date, { vo2max: v }, source); return "VO2 max"; }
    return undefined;
  }

  // Endurance score over a range: { groupMap: { date: { groupAverage } }, enduranceScoreDTO: { … } }
  if (isRec(r.groupMap) && "enduranceScoreDTO" in r) {
    for (const [k, v] of Object.entries(r.groupMap)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && isRec(v)) merge(acc, k, { endurance: pos(v.groupAverage) }, source);
    }
    if (isRec(r.enduranceScoreDTO)) readRecord(r.enduranceScoreDTO, acc, source);
    return "endurance score";
  }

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
    // The sleep record's overnight values are better; these only fill gaps.
    merge(acc, date, {
      spo2: within(pos(r.averageSpo2), 70, 100),
      spo2Low: within(pos(r.lowestSpo2), 50, 100),
      skinTemp: within(num(r.avgSkinTempDeviationC), -5, 5),
    }, source, true);
    return "daily summary";
  }

  // Sleep (export files hold the night records directly)
  if ("deepSleepSeconds" in r || "sleepStartTimestampGMT" in r || "sleepTimeSeconds" in r) {
    return readSleep(r, date, acc, source) ? "sleep" : undefined;
  }

  // VO2 max rows in the export: { calendarDate, vo2MaxValue, sport, … }; running wins over cycling
  if ("vo2MaxValue" in r || "vo2MaxPreciseValue" in r) {
    const v = within(pos(r.vo2MaxPreciseValue) ?? pos(r.vo2MaxValue), 10, 100);
    if (v && !(String(r.sport ?? "").toUpperCase() === "CYCLING" && acc.days.get(date)?.vo2max)) merge(acc, date, { vo2max: v }, source);
    return v ? "VO2 max" : undefined;
  }

  // Endurance score for one day (hill score has the same overallScore field, so it's excluded)
  if ("overallScore" in r && ("gaugeLowerLimit" in r || "classificationLowerLimitElite" in r || "contributors" in r) && !("hillScoreClassificationId" in r) && !("strengthScore" in r)) {
    const v = pos(r.overallScore);
    if (v) { merge(acc, date, { endurance: v }, source); return "endurance score"; }
    return undefined;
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

/* ------------------------------------------------------------ activities and training status */

/** Activities from /activitylist-service/activities/search/activities. */
export function readActivities(json: Json): GarminActivity[] {
  const out: GarminActivity[] = [];
  for (const a of Array.isArray(json) ? json : []) {
    if (!isRec(a) || a.activityId === undefined || a.activityId === null) continue;
    const local = str(a.startTimeLocal);
    if (!local || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(local)) continue;
    const start = local.replace(" ", "T").slice(0, 16);
    const sec = pos(a.duration) ?? pos(a.elapsedDuration) ?? pos(a.movingDuration);
    if (!sec) continue;
    const r1 = (v: number | undefined, f = 10) => (v === undefined ? undefined : Math.round(v * f) / f);
    const dist = pos(a.distance);
    out.push({
      id: String(a.activityId), start, date: start.slice(0, 10),
      type: (isRec(a.activityType) && str(a.activityType.typeKey)) || "other",
      name: str(a.activityName),
      durationMin: Math.round((sec / 60) * 10) / 10,
      distanceKm: dist ? r1(dist / 1000, 100) : undefined,
      kcal: r1(pos(a.calories), 1), avgHr: r1(pos(a.averageHR), 1), maxHr: r1(pos(a.maxHR), 1),
      aerobicTE: r1(num(a.aerobicTrainingEffect)), anaerobicTE: r1(num(a.anaerobicTrainingEffect)),
      load: r1(pos(a.activityTrainingLoad), 1), label: str(a.trainingEffectLabel),
      bodyBattery: r1(num(a.differenceBodyBattery), 1),
    });
  }
  for (const a of out) for (const k of Object.keys(a) as (keyof GarminActivity)[]) if (a[k] === undefined) delete a[k];
  return out;
}

/** Garmin's training status from /metrics-service/metrics/trainingstatus/aggregated/{date}. */
export function readTrainingStatus(json: Json, fallbackDate: ISODate): GarminFitness | undefined {
  if (!isRec(json)) return undefined;
  const unwrap = (v: Json) => (isRec(v) && isRec(v.payload) ? v.payload : v);
  const ts = unwrap(json.mostRecentTrainingStatus);
  const map = isRec(ts) && isRec(ts.latestTrainingStatusData) ? ts.latestTrainingStatusData : undefined;
  const entries = map ? Object.values(map).filter(isRec) : [];
  const e = entries.find((x) => x.primaryTrainingDevice === true) ?? entries[0];
  if (!e) return undefined;
  const phrase = str(e.trainingStatusFeedbackPhrase);
  const a = isRec(e.acuteTrainingLoadDTO) ? e.acuteTrainingLoadDTO : {};
  const out: GarminFitness = {
    date: dateOf(e) ?? fallbackDate,
    status: e.trainingPaused === true ? "Paused" : phrase ? statusLabel(phrase) : undefined,
    acuteLoad: pos(a.dailyTrainingLoadAcute), chronicLoad: pos(a.dailyTrainingLoadChronic),
    ratio: pos(a.dailyAcuteChronicWorkloadRatio),
  };
  for (const k of Object.keys(out) as (keyof GarminFitness)[]) if (out[k] === undefined) delete out[k];
  return out.status || out.acuteLoad ? out : undefined;
}

/**
 * Puts each day's training load and activity minutes on the health days in [from, to]:
 * days with activities get their sums, other days that have data get 0.
 */
export function applyTraining(acc: GarminAccumulator, activities: GarminActivity[], from: ISODate, to: ISODate, source: HealthSource = "garmin-sync") {
  const byDay = new Map<string, { load: number; min: number }>();
  for (const a of activities) {
    if (a.date < from || a.date > to) continue;
    const t = byDay.get(a.date) ?? { load: 0, min: 0 };
    t.load += a.load ?? 0; t.min += a.durationMin;
    byDay.set(a.date, t);
  }
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const t = byDay.get(d);
    if (t) merge(acc, d, { trainingLoad: Math.round(t.load), trainingMin: Math.round(t.min) }, source);
    else if (acc.days.has(d)) merge(acc, d, { trainingLoad: 0, trainingMin: 0 }, source);
  }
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
  out.sleepNeedH = r(d.sleepNeedH, 100);
  out.napMin = r(d.napMin);
  out.spo2 = r(d.spo2, 10);
  out.skinTemp = r(d.skinTemp, 10);
  out.vo2max = r(d.vo2max, 10);
  for (const k of Object.keys(out) as (keyof HealthDay)[]) if (out[k] === undefined) delete out[k];
  return out;
}

const RELEVANT = /(DI-Connect-(Aggregator|Wellness|Metrics|User)|UDSFile|sleep|hrv|healthStatus|TrainingReadiness|MaxMet|Endurance|moodix)/i;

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
