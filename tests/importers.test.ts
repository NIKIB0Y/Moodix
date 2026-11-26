import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { detectDateOrder, detectDelimiter, parseCSV, parseDateTime, parseDurationHours, parseNumber, rowsToHealth } from "../src/importers/csv";
import { finish, newAccumulator, readGarminJSON, readGarminZip } from "../src/importers/garmin";
import { mergeHealth } from "../src/importers";

describe("csv parsing", () => {
  it("parses quotes, escaped quotes and CRLF", () => {
    expect(parseCSV('a,b\r\n"x, y","he said ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'he said "hi"']]);
  });
  it("detects semicolons", () => {
    expect(detectDelimiter("Datum;Symbol;Gewinn\n01.02.2026;ES;12,5")).toBe(";");
  });
  it("parses number formats", () => {
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,56")).toBe(1234.56);
    expect(parseNumber("-12,5")).toBe(-12.5);
    expect(parseNumber("$(45.10)")).toBe(-45.1);
    expect(parseNumber("−3.2")).toBe(-3.2);
    expect(parseNumber("1,234")).toBe(1234);
    expect(parseNumber("--")).toBeUndefined();
    expect(parseNumber("")).toBeUndefined();
  });
  it("parses durations", () => {
    expect(parseDurationHours("7h 30min")).toBe(7.5);
    expect(parseDurationHours("6h")).toBe(6);
    expect(parseDurationHours("7:45")).toBe(7.75);
    expect(parseDurationHours("450")).toBe(7.5);
    expect(parseDurationHours("7,5")).toBe(7.5);
  });
  it("parses dates in several orders", () => {
    expect(parseDateTime("2026-11-03 14:05:09")).toBe("2026-11-03T14:05:09");
    expect(parseDateTime("11/03/2026 2:05 PM", "mdy")).toBe("2026-11-03T14:05:00");
    expect(parseDateTime("03.11.2026 09:31", "dmy")).toBe("2026-11-03T09:31:00");
    expect(detectDateOrder(["13/02/2026", "01/03/2026"])).toBe("dmy");
    expect(detectDateOrder(["02/13/2026"])).toBe("mdy");
    expect(detectDateOrder(["01.02.2026"])).toBe("dmy");
    expect(parseDateTime("2026-02-30")).toBeUndefined();
    expect(parseDateTime("not a date")).toBeUndefined();
  });
});

describe("health CSV", () => {
  it("reads a Garmin Connect sleep report export", () => {
    const rows = parseCSV("Date,Score,Resting Heart Rate,Body Battery,HRV Status,Quality,Duration\n2026-11-24,82,49,78,61,Good,7h 42min\n2026-11-25,64,53,55,48,Fair,6h 05min");
    const days = rowsToHealth(rows);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ date: "2026-11-24", sleepScore: 82, rhr: 49, bodyBattery: 78, hrv: 61 });
    expect(days[1].sleepHours).toBeCloseTo(6.083, 2);
  });
});

/* Shapes modelled on the Garmin Connect data export (DI_CONNECT folders). */
const UDS = [{
  calendarDate: "2026-11-24", totalSteps: 11234, restingHeartRate: 49, activeKilocalories: 612,
  moderateIntensityMinutes: 20, vigorousIntensityMinutes: 15,
  allDayStress: { aggregatorList: [{ type: "TOTAL", averageStressLevel: 27 }, { type: "AWAKE", averageStressLevel: 33 }] },
  bodyBattery: { bodyBatteryStatList: [{ bodyBatteryStatType: "LOWEST", statsValue: 21 }, { bodyBatteryStatType: "HIGHEST", statsValue: 88 }] },
}];
const SLEEP = [{ calendarDate: "2026-11-24", sleepStartTimestampGMT: 1, deepSleepSeconds: 5400, lightSleepSeconds: 14400, remSleepSeconds: 6300, awakeSleepSeconds: 900, sleepScores: { overallScore: 84 } }];
const HEALTH_STATUS = [{ calendarDate: "2026-11-24", metrics: [{ type: "HRV", value: 62 }, { type: "RESPIRATION", value: 14.2 }] }];
const READINESS = [{ calendarDate: "2026-11-24", score: 77, level: "HIGH" }];

describe("garmin import", () => {
  it("merges daily summary, sleep, HRV and readiness into one day", () => {
    const acc = newAccumulator();
    [UDS, SLEEP, HEALTH_STATUS, READINESS].forEach((j) => readGarminJSON(j, acc));
    const [d] = finish(acc);
    expect(d).toMatchObject({
      date: "2026-11-24", steps: 11234, rhr: 49, stress: 27, bodyBattery: 88, bodyBatteryLow: 21, activeKcal: 612,
      intensityMin: 50, sleepHours: 7.25, deepHours: 1.5, sleepScore: 84, hrv: 62, respiration: 14.2, garminReadiness: 77,
    });
    expect([...acc.kinds].sort()).toEqual(["daily summary", "health status", "sleep", "training readiness"]);
  });
  it("reads API-shaped payloads (nested DTOs, hrvSummary)", () => {
    const acc = newAccumulator();
    readGarminJSON({ dailySleepDTO: { calendarDate: "2026-11-25", sleepTimeSeconds: 25200, deepSleepSeconds: 4000, sleepScores: { overall: { value: 79 } } } }, acc);
    readGarminJSON({ hrvSummary: { calendarDate: "2026-11-25", lastNightAvg: 58, weeklyAvg: 60 } }, acc);
    const [d] = finish(acc);
    expect(d).toMatchObject({ date: "2026-11-25", sleepHours: 7, sleepScore: 79, hrv: 58 });
  });
  it("reads a moodix sync file", () => {
    const acc = newAccumulator();
    readGarminJSON({ moodix: 1, days: [{ date: "2026-11-25", hrv: 55, sleepHours: 7.1 }] }, acc);
    expect(finish(acc)[0]).toMatchObject({ date: "2026-11-25", hrv: 55, sleepHours: 7.1, source: "garmin-sync" });
  });
  it("unzips an export and ignores unrelated files", async () => {
    const zip = zipSync({
      "DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-11-01_2026-11-30.json": strToU8(JSON.stringify(UDS)),
      "DI_CONNECT/DI-Connect-Wellness/2026-11-01_2026-11-30_123_sleepData.json": strToU8(JSON.stringify(SLEEP)),
      "DI_CONNECT/DI-Connect-Fitness/activities.json": strToU8("[]"),
      "DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip": new Uint8Array([1, 2, 3]),
    });
    const acc = newAccumulator();
    await readGarminZip(zip.buffer as ArrayBuffer, acc);
    const days = finish(acc);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ steps: 11234, sleepScore: 84 });
    expect(acc.files).toBe(2);
  });
  it("merges health lists without overwriting", () => {
    const m = mergeHealth([{ date: "2026-11-01", hrv: 50, source: "garmin-export" }], [{ date: "2026-11-01", hrv: 99, rhr: 50, source: "csv" }]);
    expect(m[0]).toMatchObject({ hrv: 50, rhr: 50 });
  });
});
