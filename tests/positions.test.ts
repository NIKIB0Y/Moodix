import { describe, expect, it } from "vitest";
import { buildTrips, entryDecisions, tripsToTrades, type TripFill } from "../src/core/positions";
import { dailyFromSeries, pointAt, seriesFromDaily, summarizeRange, thinSeries } from "../src/core/history";
import { hlFlows, hlSeries, type HlPortfolio } from "../src/main/accounts/hyperliquid";
import { dayOf, localIso } from "../src/main/accounts/common";
import { emptyState, type Account, type AccountState } from "../src/core/types";

const H = 3_600_000, D = 24 * H;
const t0 = new Date(2026, 9, 1, 10, 0).getTime();
const fill = (o: Partial<TripFill> & { side: "A" | "B"; sz: number; time: number }): TripFill => ({ coin: "BTC", px: 100, closedPnl: 0, fee: 1, tid: o.time, ...o });

describe("positions from fills", () => {
  it("tracks a swing position through open, add, reduce and close, with funding", () => {
    const fills = [
      fill({ side: "B", sz: 1, time: t0, px: 100, startPosition: 0 }),
      fill({ side: "B", sz: 1, time: t0 + 2 * D, px: 110, startPosition: 1 }),
      fill({ side: "A", sz: 0.5, time: t0 + 5 * D, px: 130, startPosition: 2, closedPnl: 12.5 }),
      fill({ side: "A", sz: 1.5, time: t0 + 9 * D, px: 120, startPosition: 1.5, closedPnl: 22.5 }),
    ];
    const trips = buildTrips(fills, [{ time: t0 + D, coin: "BTC", usd: -3 }, { time: t0 + 20 * D, coin: "BTC", usd: -99 }], "a");
    expect(trips).toHaveLength(1);
    const t = trips[0];
    expect(t.decisions.map((d) => d.kind)).toEqual(["open", "add", "reduce", "close"]);
    expect(t).toMatchObject({ side: "long", maxSize: 2, entry: 105, realized: 35, fees: 4, funding: -3, pnl: 28 });
    expect(t.exit).toBeCloseTo(122.5);
    expect(t.closedAt).toBe(t0 + 9 * D);
    const [trade] = tripsToTrades(trips, localIso, "hyperliquid");
    expect(trade).toMatchObject({ side: "long", qty: 2, pnl: 28 });
    expect(entryDecisions(trips, dayOf).map((e) => e.kind)).toEqual(["open", "add"]);
  });

  it("splits a flip into a closed position and a new one, and keeps open ones with live unrealised P&L", () => {
    const fills = [
      fill({ side: "A", sz: 2, time: t0, startPosition: 0 }),
      fill({ side: "B", sz: 5, time: t0 + D, startPosition: -2, closedPnl: -10, fee: 5 }),
    ];
    const trips = buildTrips(fills, [], "a", new Map([["BTC", { size: 3, unrealized: 40 }]]));
    expect(trips.map((t) => [t.side, t.closedAt !== undefined])).toEqual([["short", true], ["long", false]]);
    expect(trips[0].fees).toBeCloseTo(1 + 2); // its open fee + 2/5 of the flip fee
    expect(trips[1]).toMatchObject({ maxSize: 3, unrealized: 40 });
    expect(trips[1].fees).toBeCloseTo(3);
    expect(trips[1].pnl).toBeCloseTo(37);
  });

  it("marks positions whose opening fills are older than the history as partial", () => {
    const trips = buildTrips([fill({ side: "A", sz: 1, time: t0, startPosition: 1, closedPnl: 5 })], [], "a",
      new Map([["ETH", { size: -2, unrealized: -7, entry: 3000 }]]));
    expect(trips.find((t) => t.coin === "BTC")).toMatchObject({ partial: true, side: "long", realized: 5 });
    expect(trips.find((t) => t.coin === "ETH")).toMatchObject({ partial: true, side: "short", pnl: -7, entry: 3000 });
  });
});

describe("account history", () => {
  const port = (now: number): HlPortfolio => [
    ["allTime", { accountValueHistory: [[now - 60 * D, "0"], [now - 30 * D, "1000"], [now, "1500"]], pnlHistory: [[now - 60 * D, "0"], [now - 30 * D, "0"], [now, "300"]] }],
    ["week", { accountValueHistory: [[now - 7 * D, "1300"], [now - D, "1450"], [now, "1500"]], pnlHistory: [[now - 7 * D, "0"], [now - D, "80"], [now, "100"]] }],
  ];
  it("stitches Hyperliquid's windows onto one P&L scale", () => {
    const now = t0 + 90 * D;
    const s = hlSeries(port(now), []);
    // week P&L 0 → 100 lines up with all-time 200 → 300
    expect(pointAt(s, now - 7 * D)).toEqual({ t: now - 7 * D, v: 1300, p: 200 });
    expect(pointAt(s, now - D)!.p).toBe(280);
    expect(s[s.length - 1]).toEqual({ t: now, v: 1500, p: 300 });
    // stored points survive a later sync
    const later = hlSeries(port(now + D), s);
    expect(later.some((p) => p.t === now - D)).toBe(true);
  });

  it("reconciles value, P&L and deposits for any range", () => {
    const now = t0 + 90 * D;
    const s = hlSeries(port(now), []);
    const acct: Account = { id: "h", kind: "hyperliquid", label: "HL", addresses: ["0x1"], inEdge: true, addedAt: "2026-10-01" };
    const st: AccountState = { ...emptyState("h"), series: s, value: 1500 };
    const r = summarizeRange([acct], { h: st }, now - 7 * D, now);
    expect(r.pnl).toBeCloseTo(100);
    expect(r.startValue).toBe(1300);
    expect(r.endValue).toBe(1500);
    expect(r.netFlows).toBeCloseTo(100); // 200 more value, 100 of it P&L → 100 deposited
    expect(r.startValue + r.netFlows + r.pnl).toBeCloseTo(r.endValue);
  });

  it("books daily P&L and flags multi-day steps as coarse", () => {
    const d = (day: number, h: number) => new Date(2026, 10, day, h).getTime();
    const daily = dailyFromSeries([{ t: d(1, 12), v: 100, p: 0 }, { t: d(10, 12), v: 150, p: 50 }, { t: d(11, 9), v: 140, p: 40 }, { t: d(11, 20), v: 145, p: 45 }]);
    expect(daily).toEqual([{ date: "2026-11-10", pnl: 50, value: 150, coarse: true }, { date: "2026-11-11", pnl: -5, value: 145 }]);
  });

  it("builds end-of-day points for accounts without a fine history, and thins old points", () => {
    const pts = seriesFromDaily([{ date: "2026-11-01", pnl: 10 }, { date: "2026-11-02", pnl: -4 }], [{ date: "2026-11-01", value: 110 }, { date: "2026-11-02", value: 106 }]);
    expect(pts.map((p) => [p.v, p.p])).toEqual([[110, 10], [106, 6]]);
    const dense = Array.from({ length: 48 }, (_, i) => ({ t: t0 + i * H, v: i, p: i }));
    expect(thinSeries(dense, t0 + 400 * D).length).toBeLessThanOrEqual(10);
    expect(thinSeries(dense, t0 + 10 * D)).toHaveLength(48);
  });
});

describe("Hyperliquid deposits and withdrawals", () => {
  it("counts money in and out of the account, not moves inside it", () => {
    const me = "0xaaaa000000000000000000000000000000000001", other = "0xbbbb000000000000000000000000000000000002";
    const f = hlFlows([
      { time: 1, delta: { type: "deposit", usdc: "1000" } },
      { time: 2, delta: { type: "accountClassTransfer", usdc: "500", toPerp: false } },
      { time: 3, delta: { type: "vaultDeposit", vault: other, usdc: "300" } },
      { time: 4, delta: { type: "spotTransfer", token: "HYPE", amount: "10", usdcValue: "0", user: other, destination: me } },
      { time: 5, delta: { type: "internalTransfer", usdc: "50", user: me, destination: other } },
      { time: 6, delta: { type: "withdraw", usdc: "200", fee: "1" } },
      { time: 7, delta: { type: "send", user: me, destination: me, token: "USDC", amount: "5", usdcValue: "5" } },
      { time: 8, delta: { type: "cStakingTransfer", token: "HYPE", amount: "3", isDeposit: true } },
    ], me, (t) => (t === "HYPE" ? 40 : undefined));
    expect(f.map((x) => [x.kind, x.usd])).toEqual([["deposit", 1000], ["transfer-in", 400], ["transfer-out", -50], ["withdrawal", -200]]);
  });
});
