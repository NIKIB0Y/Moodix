/*
 * dYdX v4 via the public indexer (read-only, address only).
 *   /addresses/{a}/subaccountNumber/0 → equity, open positions
 *   /historical-pnl                   → equity and cumulative P&L snapshots
 * Daily P&L = change in cumulative P&L between the last snapshots of each day.
 */
import type { Account, AccountState, DailyPnl, Position } from "../../core/types";
import { HttpError, pause } from "../http";
import { num, type SyncCtx } from "./common";
import { toISODate } from "../../core/stats";

export const DYDX_INDEXER = "https://indexer.dydx.trade/v4";

export interface DydxPnlTick { equity: string; totalPnl: string; netTransfers: string; createdAt: string }

export async function syncDydx(a: Account, prev: AccountState, ctx: SyncCtx): Promise<AccountState> {
  const addr = a.addresses[0];
  const get = <T>(path: string) => ctx.http.json<T>(`${DYDX_INDEXER}${path}`, { isolation: ctx.isolation });
  ctx.progress("subaccount");
  let sub: { subaccount: { equity: string; openPerpetualPositions: Record<string, { market: string; size: string; entryPrice: string; unrealizedPnl: string; side: string }> } };
  try {
    sub = await get(`/addresses/${addr}/subaccountNumber/0`);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new Error("dYdX has no subaccount 0 for this address yet.");
    throw e;
  }
  const positions: Position[] = Object.values(sub.subaccount.openPerpetualPositions ?? {}).map((p) => ({
    coin: p.market, size: num(p.size) * (p.side === "SHORT" && num(p.size) > 0 ? -1 : 1), entry: num(p.entryPrice), unrealized: num(p.unrealizedPnl),
  }));

  ctx.progress("history");
  const ticks: DydxPnlTick[] = ((prev.raw as { ticks?: DydxPnlTick[] } | undefined)?.ticks ?? []).slice();
  const known = ticks.length ? ticks.reduce((m, t) => (t.createdAt > m ? t.createdAt : m), "") : "";
  let before: string | undefined;
  const oldest = new Date(Date.now() - 365 * 86_400_000).toISOString();
  for (let i = 0; i < 12; i++) {
    const q = new URLSearchParams({ address: addr, subaccountNumber: "0", limit: "1000", ...(before ? { createdBeforeOrAt: before } : {}) });
    const page = await get<{ historicalPnl: DydxPnlTick[] }>(`/historical-pnl?${q}`);
    const items = page.historicalPnl ?? [];
    ticks.push(...items.filter((t) => t.createdAt > known));
    if (items.length < 1000) break;
    const min = items.reduce((m, t) => (t.createdAt < m ? t.createdAt : m), items[0].createdAt);
    if (min <= known || min <= oldest) break;
    before = new Date(new Date(min).getTime() - 1).toISOString();
    await pause(200);
  }
  const uniq = [...new Map(ticks.map((t) => [t.createdAt, t])).values()].sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  const { daily, equity } = dydxDaily(uniq);
  return {
    ...prev, accountId: a.id, syncedAt: new Date().toISOString(), error: undefined,
    value: num(sub.subaccount.equity), unrealized: positions.reduce((s, p) => s + (p.unrealized ?? 0), 0),
    positions, holdings: [], daily, equity, trades: [], raw: { ticks: uniq },
    notes: ["dYdX P&L includes open positions marked to market (the indexer's total P&L). Individual trades aren't scored."],
  };
}

/** Per-day P&L from cumulative P&L snapshots. Exported for tests. */
export function dydxDaily(ticks: DydxPnlTick[]): { daily: DailyPnl[]; equity: { date: string; value: number }[] } {
  const lastOfDay = new Map<string, DydxPnlTick>();
  for (const t of ticks) lastOfDay.set(toISODate(new Date(t.createdAt)), t);
  const days = [...lastOfDay].sort((a, b) => a[0].localeCompare(b[0]));
  const daily: DailyPnl[] = [];
  for (let i = 1; i < days.length; i++) {
    const pnl = num(days[i][1].totalPnl) - num(days[i - 1][1].totalPnl);
    if (Math.abs(pnl) > 0.005) daily.push({ date: days[i][0], pnl: Math.round(pnl * 100) / 100 });
  }
  return { daily, equity: days.map(([date, t]) => ({ date, value: num(t.equity) })) };
}
