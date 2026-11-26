import { describe, expect, it } from "vitest";
import { corrP, linreg, mean, quantile, ranks, sd, spearman, welchP, addDays, daysBetween } from "../src/core/stats";
import { baselineAt, byDate, summarize, series, formatMetric } from "../src/core/metrics";
import { classify, readinessFor, readinessSeries } from "../src/core/readiness";
import { dailyTrading, tiltReport, tradeStats, overtradingDays } from "../src/core/trading";
import { budgetShare, evaluateGuardrails } from "../src/core/guardrails";
import { bestThreshold, byMood, correlations, forecastEdge, joinDays } from "../src/core/edge";
import { generateDemo } from "../src/core/demo";
import { buildInsights } from "../src/core/insights";
import { DEFAULT_SETTINGS, type HealthDay, type Trade } from "../src/core/types";

describe("stats", () => {
  it("computes basic moments", () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(sd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
  });
  it("ranks ties with their average rank", () => {
    expect(ranks([10, 20, 20, 30])).toEqual([1, 2.5, 2.5, 4]);
  });
  it("fits a line", () => {
    const r = linreg([0, 1, 2, 3], [1, 3, 5, 7]);
    expect(r.slope).toBeCloseTo(2);
    expect(r.intercept).toBeCloseTo(1);
    expect(r.r2).toBeCloseTo(1);
  });
  it("gives sensible correlation p-values", () => {
    expect(spearman([1, 2, 3, 4, 5], [5, 6, 7, 8, 7])).toBeCloseTo(0.821, 2);
    // r = 0.5, n = 30 → p ≈ 0.0049
    expect(corrP(0.5, 30)).toBeCloseTo(0.0049, 3);
    expect(corrP(0, 30)).toBeCloseTo(1, 5);
    expect(welchP([1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).toBeCloseTo(1, 5);
    expect(welchP([1, 2, 3, 4, 5], [11, 12, 13, 14, 15])).toBeLessThan(0.001);
  });
  it("handles dates across month and DST boundaries", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 3)).toBe("2026-10-27");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-03-01", "2026-04-01")).toBe(31);
  });
});

const flatDays = (n: number, end: string, f: (i: number) => Partial<HealthDay>): HealthDay[] =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(end, -(n - 1 - i)), source: "demo" as const, ...f(i) }));

describe("metrics", () => {
  it("builds a baseline from the days before, excluding the day itself", () => {
    const days = flatDays(30, "2026-11-26", (i) => ({ hrv: i === 29 ? 100 : 50 + (i % 2) }));
    const b = baselineAt(byDate(days), "hrv", "2026-11-26")!;
    expect(b.n).toBe(28);
    expect(b.mean).toBeCloseTo(50.5, 1);
  });
  it("needs a minimum number of days", () => {
    const days = flatDays(5, "2026-11-26", () => ({ hrv: 50 }));
    expect(baselineAt(byDate(days), "hrv", "2026-11-26")).toBeNull();
  });
  it("flags a worsening resting HR", () => {
    const days = flatDays(40, "2026-11-26", (i) => ({ rhr: i >= 33 ? 58 + (i % 2) : 50 + (i % 3) }));
    const s = summarize(days, "rhr", "2026-11-26");
    expect(s.verdict).toBe("worse");
    expect(s.deltaPct!).toBeGreaterThan(10);
  });
  it("produces a contiguous series with gaps as undefined", () => {
    const days = flatDays(10, "2026-11-26", (i) => (i === 4 ? {} : { hrv: 50 }));
    const s = series(days, "hrv", "2026-11-17", "2026-11-26");
    expect(s).toHaveLength(10);
    expect(s[4].v).toBeUndefined();
  });
  it("formats durations and steps", () => {
    expect(formatMetric("sleepHours", 7.5)).toBe("7h 30m");
    expect(formatMetric("sleepHours", 6.999)).toBe("7h 0m");
    expect(formatMetric("steps", 12345)).toBe("12.3K");
  });
});

describe("readiness", () => {
  const base = flatDays(40, "2026-11-26", (i) => ({ hrv: 60 + (i % 5) - 2, rhr: 50 + (i % 3) - 1, sleepScore: 80, sleepHours: 7.6, stress: 25, bodyBattery: 80 }));
  it("scores a normal day as balanced or calm", () => {
    const r = readinessFor("2026-11-26", byDate(base))!;
    expect(r.score).toBeGreaterThan(55);
    expect(["balanced", "calm"]).toContain(r.mood);
    expect(r.parts.map((p) => p.key)).toEqual(["recovery", "sleep", "stress", "energy"]);
  });
  it("scores a bad night with high stress as stressed", () => {
    const bad = base.map((d) => (d.date === "2026-11-26" ? { ...d, hrv: 40, rhr: 58, sleepScore: 45, sleepHours: 4.8, stress: 55, bodyBattery: 35 } : d));
    const r = readinessFor("2026-11-26", byDate(bad))!;
    expect(r.score).toBeLessThan(40);
    expect(r.mood).toBe("stressed");
  });
  it("scores fatigue without stress as low", () => {
    const tired = base.map((d) => (d.date === "2026-11-26" ? { ...d, hrv: 45, rhr: 55, sleepScore: 50, sleepHours: 5.5, stress: 18, bodyBattery: 30 } : d));
    expect(readinessFor("2026-11-26", byDate(tired))!.mood).toBe("low");
  });
  it("still works with only some metrics", () => {
    const partial = flatDays(10, "2026-11-26", () => ({ sleepScore: 85, bodyBattery: 90 }));
    const r = readinessFor("2026-11-26", byDate(partial))!;
    expect(r.parts).toHaveLength(2);
    expect(r.confidence).toBeCloseTo(0.5);
  });
  it("classifies by score and shape", () => {
    expect(classify(80, 90, 70)).toBe("calm");
    expect(classify(80, 55, 90)).toBe("energised");
    expect(classify(60, 80, 60)).toBe("balanced");
    expect(classify(52, 30, 60)).toBe("stressed");
    expect(classify(40, 70, 30)).toBe("low");
  });
});

const T = (date: string, time: string, pnl: number, qty = 1, entry = 100): Trade =>
  ({ id: `${date}${time}`, openedAt: `${date}T${time}:00`, closedAt: `${date}T${time}:30`, symbol: "ES", side: "long", qty, entry, pnl, source: "manual" });

describe("trading", () => {
  const trades = [T("2026-11-02", "09:40", 200), T("2026-11-02", "10:30", -100), T("2026-11-02", "10:35", -150, 2), T("2026-11-03", "09:45", 300)];
  it("aggregates by day", () => {
    const d = dailyTrading(trades);
    expect(d.get("2026-11-02")!.pnl).toBe(-50);
    expect(d.get("2026-11-02")!.maxLossStreak).toBe(2);
    expect(d.get("2026-11-03")!.wins).toBe(1);
  });
  it("computes stats and drawdown", () => {
    const s = tradeStats(trades);
    expect(s.net).toBe(250);
    expect(s.winRate).toBe(0.5);
    expect(s.profitFactor).toBeCloseTo(2);
    expect(s.maxDrawdown).toBe(250);
  });
  it("detects sizing up right after a loss", () => {
    const r = tiltReport(trades);
    expect(r.revengeTrades).toHaveLength(1);
    expect(r.revengePnl).toBe(-150);
  });
  it("finds overtrading days", () => {
    const days = [...dailyTrading(trades).values()];
    expect(overtradingDays(days).threshold).toBeGreaterThanOrEqual(2);
  });
});

describe("guardrails", () => {
  it("scales the loss budget with readiness", () => {
    expect(budgetShare(90)).toBe(1);
    expect(budgetShare(30)).toBe(0.4);
    expect(budgetShare(55)).toBeCloseTo(0.7);
  });
  it("stops after the loss limit and the losing streak", () => {
    const g = { ...DEFAULT_SETTINGS.guardrails, dailyLossLimit: 300, scaleWithReadiness: false };
    const ts = [T("2026-11-26", "09:40", -100), T("2026-11-26", "10:00", -120), T("2026-11-26", "10:20", -90)];
    const r = evaluateGuardrails(g, undefined, undefined, ts);
    expect(r.rules.find((x) => x.id === "loss")!.state).toBe("stop");
    expect(r.rules.find((x) => x.id === "streak")!.state).toBe("stop");
    expect(r.state).toBe("stop");
  });
});

describe("demo data + edge analysis", () => {
  const demo = generateDemo("2026-11-26");
  const joined = joinDays(demo.health, demo.trades, demo.checkins);

  it("is deterministic and complete", () => {
    expect(demo.health).toHaveLength(180);
    expect(demo.health.at(-1)!.date).toBe("2026-11-26");
    expect(generateDemo("2026-11-26").trades.length).toBe(demo.trades.length);
    expect(demo.trades.length).toBeGreaterThan(300);
  });
  it("has a readiness for nearly every day", () => {
    expect(readinessSeries(demo.health).size).toBeGreaterThan(170);
  });
  it("recovers the planted health → P&L relationship", () => {
    const c = correlations(joined, demo.health).find((x) => x.feature === "readiness")!;
    expect(c.rho).toBeGreaterThan(0.1);
    const moods = byMood(joined);
    const calm = moods.find((m) => m.mood === "calm"), stressed = moods.find((m) => m.mood === "stressed");
    if (calm && stressed) expect(calm.avgPnl).toBeGreaterThan(stressed.avgPnl);
  });
  it("finds a sleep threshold and a forecast", () => {
    const th = bestThreshold(joined, "sleepHours", "Sleep");
    expect(th).not.toBeNull();
    const today = demo.health.at(-1)!;
    const f = forecastEdge(joined, today, readinessSeries(demo.health).get(today.date));
    expect(f).not.toBeNull();
    expect(f!.k).toBe(15);
    expect(f!.neighbours.every((n) => n.date !== today.date)).toBe(true);
  });
  it("produces insights", () => {
    const ins = buildInsights({
      asOf: "2026-11-26", health: demo.health, trades: demo.trades, checkins: demo.checkins, joined,
      tradingDays: [...dailyTrading(demo.trades).values()], readiness: readinessSeries(demo.health),
    });
    expect(ins.length).toBeGreaterThan(3);
    for (const i of ins) expect(i.title.length).toBeGreaterThan(5);
  });
});

import { backtestRules } from "../src/core/guardrails";
describe("rule backtest", () => {
  it("drops trades after a stop and keeps the rest", () => {
    const g = { ...DEFAULT_SETTINGS.guardrails, dailyLossLimit: 1000, scaleWithReadiness: false, maxConsecutiveLosses: 2, maxTradesOnRedDays: 0 };
    const ts = [T("2026-11-02", "09:40", -100), T("2026-11-02", "10:00", -100), T("2026-11-02", "10:20", -300), T("2026-11-03", "09:40", 50)];
    const r = backtestRules(g, ts, new Map());
    expect(r.actual).toBe(-450);
    expect(r.withRules).toBe(-150);
    expect(r.tradesSkipped).toBe(1);
    expect(r.daysStopped).toBe(1);
  });
});

describe("tilt sizing", () => {
  it("measures size against your usual size per symbol, not the previous trade", () => {
    // after losses you trade 2 lots; after wins 1 lot; usual is 1 lot
    const ts = [
      T("2026-11-02", "09:30", -50, 1), T("2026-11-02", "09:40", 80, 2), T("2026-11-02", "10:30", 40, 1), T("2026-11-02", "11:00", 30, 1),
      T("2026-11-03", "09:30", -50, 1), T("2026-11-03", "09:40", 80, 2), T("2026-11-03", "10:30", 40, 1), T("2026-11-03", "11:00", 30, 1),
    ];
    expect(tiltReport(ts).sizeAfterLoss).toBeCloseTo(2, 5);
  });
});
