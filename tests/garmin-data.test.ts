import { describe, expect, it } from "vitest";
import { applyTraining, finish, newAccumulator, readActivities, readGarminJSON, readTrainingStatus } from "../src/importers/garmin";
import { bodySignals, effectiveSleep, moodMix, readinessFor } from "../src/core/readiness";
import { orbState } from "../src/ui/orb";
import { evaluateGuardrails, holdOffReason, type RuleContext } from "../src/core/guardrails";
import { byDate, fillLevels, summarize } from "../src/core/metrics";
import { trainingSummary } from "../src/core/training";
import { chunks, mergeActivities } from "../src/main/garmin";
import { generateDemo } from "../src/core/demo";
import { addDays } from "../src/core/stats";
import { DEFAULT_SETTINGS, type GarminActivity, type HealthDay } from "../src/core/types";

const read = (...docs: unknown[]) => {
  const acc = newAccumulator();
  for (const d of docs) readGarminJSON(d, acc, "garmin-sync");
  return { acc, days: finish(acc) };
};

describe("Garmin parsing: the newer fields", () => {
  it("reads naps from the nap list when the total is missing, and skips skin temperature Garmin hasn't calibrated", () => {
    const { days } = read({
      dailySleepDTO: { id: 5, calendarDate: "2026-11-20", sleepTimeSeconds: 23400 },
      dailyNapDTOS: [{ napTimeSec: 1200 }, { napTimeSec: 900 }],
      skinTempDataExists: false, avgSkinTempDeviationC: 1.4,
    });
    expect(days[0]).toMatchObject({ date: "2026-11-20", sleepHours: 6.5, napMin: 35 });
    expect(days[0].skinTemp).toBeUndefined();
  });

  it("keeps a nap-only day and doesn't invent days for empty sleep records", () => {
    const { days } = read(
      { dailySleepDTO: { id: 7, calendarDate: "2026-11-21", napTimeSeconds: 2400 } },
      { dailySleepDTO: { id: null, calendarDate: "2026-11-22", napTimeSeconds: 0 } },
    );
    expect(days).toEqual([{ date: "2026-11-21", napMin: 40, source: "garmin-sync" }]);
  });

  it("prefers the overnight SpO2 over the daily summary's, which only fills gaps", () => {
    const { days } = read(
      { calendarDate: "2026-11-20", totalSteps: 100, averageSpo2: 97, lowestSpo2: 92, avgSkinTempDeviationC: -0.2 },
      { dailySleepDTO: { id: 1, calendarDate: "2026-11-20", sleepTimeSeconds: 25000, averageSpO2Value: 94 } },
      { calendarDate: "2026-11-21", totalSteps: 100, averageSpo2: 96 },
    );
    expect(days[0]).toMatchObject({ spo2: 94, spo2Low: 92, skinTemp: -0.2 });
    expect(days[1].spo2).toBe(96);
  });

  it("reads endurance score ranges and single days, but not the hill score", () => {
    const { days } = read(
      { groupMap: { "2026-11-18": { groupAverage: 6210 }, "2026-11-19": { groupAverage: 6230 } }, enduranceScoreDTO: { calendarDate: "2026-11-20", overallScore: 6250, gaugeLowerLimit: 3570 } },
      { calendarDate: "2026-11-21", overallScore: 71, strengthScore: 60, enduranceScore: 80, hillScoreClassificationId: 2 },
    );
    expect(days.map((d) => [d.date, d.endurance])).toEqual([["2026-11-18", 6210], ["2026-11-19", 6230], ["2026-11-20", 6250]]);
  });

  it("reads VO2 max rows from the export, running before cycling", () => {
    const { days } = read([
      { calendarDate: "2026-11-02", vo2MaxValue: 49, sport: "RUNNING" },
      { calendarDate: "2026-11-02", vo2MaxValue: 53, sport: "CYCLING" },
      { calendarDate: "2026-11-03", vo2MaxValue: 52, sport: "CYCLING" },
    ]);
    expect(days.map((d) => d.vo2max)).toEqual([49, 52]);
  });

  it("parses activities and skips ones without a start or duration", () => {
    const acts = readActivities([
      { activityId: 1, startTimeLocal: "2026-11-20 06:30:00", activityType: { typeKey: "cycling" }, duration: 3600, distance: 30250, calories: 640.4, maxHR: 171, differenceBodyBattery: -14 },
      { activityId: 2, startTimeLocal: "2026-11-20 08:00:00", duration: 0 },
      { activityId: 3, duration: 100 },
    ]);
    expect(acts).toEqual([{ id: "1", start: "2026-11-20T06:30", date: "2026-11-20", type: "cycling", durationMin: 60, distanceKm: 30.25, kcal: 640, maxHr: 171, bodyBattery: -14 }]);
  });

  it("reads the training status, also when Garmin wraps it in a payload", () => {
    const wrapped = { mostRecentTrainingStatus: { payload: { latestTrainingStatusData: { a: { trainingStatusFeedbackPhrase: "NO_STATUS", primaryTrainingDevice: false }, b: { calendarDate: "2026-11-20", trainingStatusFeedbackPhrase: "MAINTAINING_1", primaryTrainingDevice: true } } } } };
    expect(readTrainingStatus(wrapped, "2026-11-26")).toEqual({ date: "2026-11-20", status: "Maintaining" });
    expect(readTrainingStatus({ mostRecentTrainingStatus: { latestTrainingStatusData: { a: { trainingPaused: true, trainingStatusFeedbackPhrase: "RECOVERY_1" } } } }, "2026-11-26")?.status).toBe("Paused");
    expect(readTrainingStatus({}, "2026-11-26")).toBeUndefined();
  });

  it("puts training load on days with data, 0 on rest days, and nothing on days without data", () => {
    const acc = newAccumulator();
    readGarminJSON([{ calendarDate: "2026-11-20", totalSteps: 1 }, { calendarDate: "2026-11-21", totalSteps: 1 }], acc, "garmin-sync");
    applyTraining(acc, [{ id: "x", start: "2026-11-21T07:00", date: "2026-11-21", type: "running", durationMin: 50, load: 110.4 }], "2026-11-19", "2026-11-21");
    expect(finish(acc).map((d) => [d.date, d.trainingLoad, d.trainingMin])).toEqual([["2026-11-20", 0, 0], ["2026-11-21", 110, 50]]);
  });
});

describe("sync helpers", () => {
  it("splits ranges into chunks", () => {
    expect(chunks("2026-01-01", "2026-03-05", 28)).toEqual([["2026-01-01", "2026-01-28"], ["2026-01-29", "2026-02-25"], ["2026-02-26", "2026-03-05"]]);
    expect(chunks("2026-03-05", "2026-03-05", 90)).toEqual([["2026-03-05", "2026-03-05"]]);
  });
  it("replaces activities in the synced range and keeps older ones", () => {
    const a = (id: string, date: string): GarminActivity => ({ id, date, start: `${date}T07:00`, type: "running", durationMin: 30 });
    const stored = [a("old", "2026-10-01"), a("deleted", "2026-11-25"), a("same", "2026-11-25")];
    const merged = mergeActivities(stored, [a("same", "2026-11-25"), a("new", "2026-11-26")], "2026-11-24", "2026-11-26");
    expect(merged.map((x) => x.id)).toEqual(["old", "same", "new"]);
    expect(mergeActivities(stored, undefined, "2026-11-24", "2026-11-26")).toBe(stored); // a failed fetch changes nothing
  });
});

/** 30 steady days, then a morning to test. */
function history(today: Partial<HealthDay>): Map<string, HealthDay> {
  const days: HealthDay[] = [];
  for (let i = 30; i >= 1; i--) days.push({ date: addDays("2026-11-26", -i), hrv: 60 + (i % 3), rhr: 50 + (i % 2), sleepHours: 7.6, sleepScore: 80, stress: 25, bodyBattery: 80, spo2: 96 + (i % 2), respiration: 14 + (i % 3) * 0.2, skinTemp: 0, source: "demo" });
  days.push({ date: "2026-11-26", hrv: 61, rhr: 50, sleepHours: 7.6, sleepScore: 80, stress: 25, bodyBattery: 80, spo2: 96, respiration: 14.2, skinTemp: 0, source: "demo", ...today });
  return byDate(days);
}

describe("readiness with the newer signals", () => {
  it("flags strain overnight and lowers recovery", () => {
    const calm = readinessFor("2026-11-26", history({}))!;
    const strained = history({ skinTemp: 0.9, respiration: 15.6, spo2: 93 });
    const sig = bodySignals("2026-11-26", strained);
    expect(sig.map((s) => s.key)).toEqual(["skinTemp", "spo2", "respiration"]);
    const r = readinessFor("2026-11-26", strained)!;
    const rec = (x: typeof r) => x.parts.find((p) => p.key === "recovery")!;
    expect(rec(r).score).toBeLessThan(rec(calm).score - 30);
    expect(rec(r).detail).toContain("skin temperature +0.9 °C");
    expect(bodySignals("2026-11-26", history({ skinTemp: 0.4 }))).toEqual([]); // below half a degree is normal variation
  });
  it("counts naps toward sleep (up to 90 min) and measures duration against Garmin's sleep need", () => {
    expect(effectiveSleep({ date: "x", sleepHours: 5.5, napMin: 40, source: "demo" })).toBeCloseTo(5.5 + 40 / 60);
    expect(effectiveSleep({ date: "x", sleepHours: 5.5, napMin: 180, source: "demo" })).toBe(7);
    const sleep = (d: Partial<HealthDay>) => readinessFor("2026-11-26", history({ sleepScore: undefined, ...d }))!.parts.find((p) => p.key === "sleep")!;
    expect(sleep({ sleepHours: 6, napMin: 60 }).score).toBeGreaterThan(sleep({ sleepHours: 6 }).score);
    expect(sleep({ sleepHours: 6, napMin: 60 }).detail).toBe("6.0 h + 60 min nap");
    expect(sleep({ sleepHours: 7.4, sleepNeedH: 9 }).score).toBeLessThan(sleep({ sleepHours: 7.4, sleepNeedH: 7.5 }).score);
  });
});

describe("rules with the newer signals", () => {
  const g = DEFAULT_SETTINGS.guardrails;
  const base: RuleContext = { entriesToday: [], value: 10_000, drawdown: { amount: 0, pct: 0 }, exposure: { notional: 0 }, now: Date.now() };
  const rule = (c: RuleContext, id: string) => evaluateGuardrails(g, c).rules.find((x) => x.id === id)!;
  it("holds off when two strain signals show at once", () => {
    const two = bodySignals("2026-11-26", history({ skinTemp: 0.8, respiration: 15.8 }));
    expect(rule({ ...base, signals: two }, "strain").state).toBe("warn");
    expect(rule({ ...base, signals: two }, "strain").detail).toMatch(/^Hold off.*Skin temperature \+0\.8 °C and breathing rate/);
    expect(rule({ ...base, signals: two.slice(0, 1) }, "strain").state).toBe("ok");
    expect(holdOffReason({ ...g, minReadinessToOpen: 0 }, undefined, undefined, two)).toBe("strain");
    expect(holdOffReason({ ...g, strainSignals: 0, minReadinessToOpen: 0 }, undefined, undefined, two)).toBeNull();
  });
  it("lets a nap make up a short night for the sleep rule", () => {
    const h = (napMin?: number): HealthDay => ({ date: "2026-11-26", sleepHours: 5.4, napMin, source: "demo" });
    expect(rule({ ...base, health: h() }, "sleep").state).toBe("warn");
    expect(rule({ ...base, health: h(45) }, "sleep").state).toBe("ok");
    expect(rule({ ...base, health: h(45) }, "sleep").detail).toBe("5.4 h last night + 45 min nap.");
  });
});

describe("levels and trends", () => {
  it("carries VO2 max forward for three weeks between Garmin's updates", () => {
    const d = (date: string, vo2max?: number): HealthDay => ({ date, steps: 1, ...(vo2max ? { vo2max } : {}), source: "demo" });
    const filled = fillLevels([d("2026-11-01", 48.2), d("2026-11-10"), d("2026-11-22"), d("2026-11-23", 48.6)]);
    expect(filled.map((x) => x.vo2max)).toEqual([48.2, 48.2, 48.2, 48.6]);
    expect(fillLevels([d("2026-10-01", 48), d("2026-10-30")]).map((x) => x.vo2max)).toEqual([48, undefined]);
  });
  it("compares skin temperature in degrees, not percent", () => {
    const days: HealthDay[] = [];
    for (let i = 40; i >= 0; i--) days.push({ date: addDays("2026-11-26", -i), skinTemp: i < 7 ? 0.6 : (i % 3) * 0.1 - 0.1, source: "demo" });
    const t = summarize(days, "skinTemp", "2026-11-26");
    expect(t.deltaPct).toBeUndefined();
    expect(t.delta).toBeGreaterThan(0.5);
    expect(t.verdict).toBe("worse");
  });
  it("sums training load by week", () => {
    const acts: GarminActivity[] = [
      { id: "1", date: "2026-11-24", start: "2026-11-24T07:00", type: "running", durationMin: 40, load: 80 },
      { id: "2", date: "2026-11-26", start: "2026-11-26T07:00", type: "running", durationMin: 60, load: 120 },
      { id: "3", date: "2026-11-10", start: "2026-11-10T07:00", type: "running", durationMin: 50, load: 100 },
    ];
    const t = trainingSummary(acts, "2026-11-26", 4);
    expect(t.acute).toBe(200);
    expect(t.chronic).toBe(75);
    expect(t.sessions7).toBe(2);
    expect(t.weeks.map((w) => w.load)).toEqual([0, 100, 0, 200]);
  });
});

describe("demo data has the newer fields", () => {
  const demo = generateDemo("2026-11-26");
  it("includes naps, SpO2, skin temperature, fitness and activities", () => {
    const has = (k: keyof HealthDay) => demo.health.filter((h) => h[k] !== undefined).length;
    expect(has("spo2")).toBe(180);
    expect(has("skinTemp")).toBe(180);
    expect(demo.health.filter((h) => (h.napMin ?? 0) > 0).length).toBeGreaterThan(20);
    expect(has("vo2max")).toBeGreaterThan(60);
    expect(demo.activities.length).toBeGreaterThan(100);
    expect(new Set(demo.activities.map((a) => a.type))).toEqual(new Set(["running", "strength_training", "road_biking"]));
    expect(demo.fitness.status).toBeDefined();
  });
  it("shows strain on the sick days", () => {
    const map = byDate(demo.health);
    const sickDay = addDays("2026-11-26", -73);
    expect(bodySignals(sickDay, map).length).toBeGreaterThanOrEqual(1);
  });
});

describe("the orb's mood mix", () => {
  it("leads with the classified mood and shares the rest by closeness", () => {
    const r = readinessFor("2026-11-26", history({}))!;
    const mix = moodMix(r);
    expect(mix[0].mood).toBe(r.mood);
    expect(mix[0].w).toBeGreaterThanOrEqual(0.55);
    expect(mix.reduce((s, x) => s + x.w, 0)).toBeCloseTo(1);
    expect(mix.every((x) => x.w >= 0.07)).toBe(true);
  });
  it("uses the leading mood's gradient and gives close moods their share of the patches, calm blue when there's no mood", () => {
    const s = orbState([{ mood: "balanced", w: 0.62 }, { mood: "stressed", w: 0.25 }, { mood: "calm", w: 0.13 }]);
    expect(s).toHaveLength(15 + 6 + 2);
    expect(s.slice(0, 3).map((x) => Math.round(x * 255))).toEqual([0x30, 0xc8, 0xa3]); // green palette, core first
    expect(s.slice(15, 18).map((x) => Math.round(x * 255))).toEqual([0xf0, 0x38, 0x1a]); // the red accent
    expect(s[21]).toBeCloseTo(0.25); // a quarter of the patches
    expect(s[22]).toBe(0); // calm at 13 % doesn't show
    expect(orbState(undefined).slice(0, 3).map((x) => Math.round(x * 255))).toEqual([0x28, 0x36, 0xf5]); // blue
  });
});
