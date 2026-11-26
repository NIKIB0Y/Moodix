import { describe, expect, it } from "vitest";
import { corrP, linreg, mean, quantile, ranks, sd, spearman, welchP, addDays, daysBetween } from "../src/core/stats";
import { baselineAt, byDate, summarize, series, formatMetric } from "../src/core/metrics";
import { classify, readinessFor, readinessSeries } from "../src/core/readiness";
import { dailyTrading, tiltReport, tradeStats, overtradingDays } from "../src/core/trading";
import { evaluateGuardrails, type RuleContext } from "../src/core/guardrails";
import { tripDays } from "../src/core/portfolio";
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
  ({ id: `${date}${time}`, openedAt: `${date}T${time}:00`, closedAt: `${date}T${time}:30`, symbol: "ES", side: "long", qty, entry, pnl, source: "demo" });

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

describe("rules for opening and adding", () => {
  const g = DEFAULT_SETTINGS.guardrails;
  const base: RuleContext = { entriesToday: [], value: 10_000, drawdown: { amount: 0, pct: 0 }, exposure: { notional: 0 }, now: Date.now() };
  const low = { score: 38, mood: "stressed" } as RuleContext["readiness"];
  const rule = (c: RuleContext, id: string) => evaluateGuardrails(g, c).rules.find((x) => x.id === id)!;
  it("is fine to open on a good morning", () => {
    const r = evaluateGuardrails(g, { ...base, readiness: { score: 70, mood: "calm" } as RuleContext["readiness"], health: { date: "2026-11-26", sleepHours: 7.5, source: "demo" } });
    expect(r.holdOff).toBe(false);
    expect(r.headline).toMatch(/Fine to open/);
  });
  it("says hold off on a low morning, and stop once you opened anyway; closing is never flagged", () => {
    expect(rule({ ...base, readiness: low }, "readiness").state).toBe("warn");
    expect(rule({ ...base, readiness: low, entriesToday: [{ coin: "BTC", kind: "open", t: Date.now() }] }, "readiness").state).toBe("stop");
    expect(rule({ ...base, health: { date: "2026-11-26", sleepHours: 5.1, source: "demo" } }, "sleep").state).toBe("warn");
  });
  it("watches drawdown, exposure, position size and the pause after a big loss", () => {
    expect(rule({ ...base, drawdown: { amount: 1600, pct: 16 } }, "drawdown").state).toBe("stop");
    expect(rule({ ...base, drawdown: { amount: 1100, pct: 11 } }, "drawdown").state).toBe("warn");
    expect(rule({ ...base, exposure: { notional: 35_000 } }, "leverage").state).toBe("stop");
    expect(rule({ ...base, exposure: { notional: 6_000, largest: { coin: "ETH", notional: 6_000 } } }, "size").state).toBe("stop");
    const loss = { coin: "SOL", pnl: -700, share: 0.07, closedAt: Date.now() - 3_600_000 };
    expect(rule({ ...base, bigLoss: loss }, "cooloff").state).toBe("warn");
    expect(rule({ ...base, bigLoss: loss, entriesToday: [{ coin: "SOL", kind: "open", t: Date.now() }] }, "cooloff").state).toBe("stop");
  });
});

describe("demo data + edge analysis", () => {
  const demo = generateDemo("2026-11-26");
  const joined = joinDays(demo.health, tripDays(demo.trips), demo.checkins);

  it("is deterministic and complete", () => {
    expect(demo.health).toHaveLength(180);
    expect(demo.health.at(-1)!.date).toBe("2026-11-26");
    expect(generateDemo("2026-11-26").trips.length).toBe(demo.trips.length);
    expect(demo.trips.length).toBeGreaterThan(60);
    // a mix of short swings and long holds
    const held = demo.trips.filter((t) => t.closedAt).map((t) => (t.closedAt! - t.openedAt) / 86_400_000);
    expect(held.some((h) => h < 1)).toBe(true);
    expect(held.some((h) => h > 14)).toBe(true);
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
      tradingDays: tripDays(demo.trips), readiness: readinessSeries(demo.health),
    });
    expect(ins.length).toBeGreaterThan(3);
    for (const i of ins) expect(i.title.length).toBeGreaterThan(5);
  });
});

import { backtestRules } from "../src/core/guardrails";
import { toISODate } from "../src/core/stats";
describe("rule backtest", () => {
  it("leaves out positions opened on hold-off mornings or during a cool-off", () => {
    const g = DEFAULT_SETTINGS.guardrails;
    const at = (d: number, h = 10) => new Date(2026, 10, d, h).getTime();
    const trip = (id: string, open: number, close: number, pnl: number) => ({ id, accountId: "a", coin: "BTC", side: "long" as const, openedAt: open, closedAt: close, decisions: [], maxSize: 1, realized: pnl, fees: 0, funding: 0, pnl });
    const trips = [
      trip("ok", at(2), at(5), 300),
      trip("low", at(3), at(6), -200),          // opened on a low-index morning
      trip("big", at(7), at(8), -800),          // 8% loss → 2-day pause
      trip("revenge", at(9), at(12), -150),     // opened the next day
      trip("later", at(11), at(14), 100),       // after the pause
    ];
    const readiness = new Map([["2026-11-03", { score: 35, mood: "low" }]]) as Parameters<typeof backtestRules>[2];
    const r = backtestRules(g, trips, readiness, new Map(), (ms) => toISODate(new Date(ms)), () => 10_000);
    expect(r.actual).toBe(-750);
    expect(r.skipped).toBe(2);
    expect(r.byReason.readiness).toEqual({ n: 1, pnl: -200 });
    expect(r.byReason.cooloff).toEqual({ n: 1, pnl: -150 });
    expect(r.withRules).toBe(-400);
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
