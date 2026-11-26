/*
 * Hyperliquid (read-only, public info API — just the address, no keys). The standard view is the
 * whole account, the way Hyperliquid's own portfolio page shows "Perps + Spot + Vaults":
 *   portfolio                   → account value and P&L history (24h/7d/30d/all-time windows), stitched
 *                                 into one series and kept in the vault so it gets finer with every sync
 *   clearinghouseState          → perp value, open positions, unrealised P&L
 *   spotClearinghouseState      → spot balances with cost basis
 *   userVaultEquities           → vault deposits; vaultDetails → their names and your P&L in them
 *   delegatorSummary            → staked HYPE (part of the account total on Hyperliquid too)
 *   userAbstraction             → "unifiedAccount"/"portfolioMargin": perp margin lives in the spot
 *                                 balance, so perp value must not be added on top of spot
 *   userFillsByTime, userFunding→ positions rebuilt from fills, realised P&L, fees, funding
 *   userNonFundingLedgerUpdates → deposits, withdrawals, transfers
 *
 * P&L is Hyperliquid's own account P&L: value change minus deposits and withdrawals, so fees, funding
 * and open positions are always in it and the numbers reconcile with the account balance.
 */
import type { Account, AccountState, DailyPnl, Flow, Holding, ISODate, PnlParts, Position, Trade, ValuePoint, VaultHolding } from "../../core/types";
import { HL_INFO, dayOf, localIso, num, type SyncCtx } from "./common";
import { pause } from "../http";
import { buildTrips, tripsToTrades, type TripFill } from "../../core/positions";
import { dailyFromSeries, thinSeries } from "../../core/history";

export interface HlFill { coin: string; px: string; sz: string; side: "A" | "B"; time: number; dir: string; closedPnl: string; oid: number; fee: string; tid: number; feeToken?: string; startPosition?: string }
export interface HlFunding { time: number; delta: { type: string; coin: string; usdc: string } }
export interface HlLedger { time: number; hash?: string; delta: Record<string, unknown> & { type: string } }
export interface HlSpotBalance { coin: string; token: number; total: string; entryNtl?: string }
export interface HlSpotMeta {
  tokens: { name: string; index: number }[];
  universe: { name: string; tokens: [number, number]; index: number }[];
}
export type HlSpotCtx = { coin: string; midPx?: string | null; markPx?: string };
export type HlPortfolio = [string, { accountValueHistory?: [number, string][]; pnlHistory?: [number, string][] }][];

interface Raw { fills: HlFill[]; funding: HlFunding[]; ledger?: HlLedger[]; vaultNames?: Record<string, string> }
const YEAR = 365 * 86_400_000;

/** Spot names and USDC prices, built from spotMetaAndAssetCtxs. Exported for tests. */
export function spotIndex(meta: HlSpotMeta, ctxs: HlSpotCtx[]) {
  const tokenName = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const ctxByCoin = new Map(ctxs.filter(Boolean).map((c) => [c.coin, c]));
  const coinToToken = new Map<string, string>(); // "@107" / "PURR/USDC" → "HYPE" / "PURR"
  const price = new Map<string, number>([["USDC", 1]]);
  for (const u of meta.universe) {
    const base = tokenName.get(u.tokens[0]);
    if (!base) continue;
    coinToToken.set(u.name, base);
    if (u.tokens[1] !== 0) continue; // only USDC-quoted markets give a USD price
    const c = ctxByCoin.get(u.name);
    const px = c ? num(c.midPx ?? c.markPx) : 0;
    if (px > 0 && !price.has(base)) price.set(base, px);
  }
  return {
    /** Display name for a fill's coin: perps are already names, spot pairs map to their base token. */
    name: (coin: string) => coinToToken.get(coin) ?? coin,
    price: (token: string) => price.get(token),
  };
}

/** Perp fills say Long/Short in their direction ("Open Long", "Close Short", "Long > Short"); spot fills say Buy/Sell. */
export const isPerpFill = (f: HlFill) => /Long|Short/.test(f.dir);

export async function syncHyperliquid(a: Account, prev: AccountState, ctx: SyncCtx): Promise<AccountState> {
  const user = a.addresses[0].toLowerCase();
  const post = <T>(body: object) => ctx.http.json<T>(HL_INFO, { isolation: ctx.isolation, json: body });
  const raw: Raw = (prev.raw as Raw | undefined) ?? { fills: [], funding: [] };

  ctx.progress("positions");
  const ch = await post<{ marginSummary: { accountValue: string }; assetPositions: { position: { coin: string; szi: string; entryPx: string | null; positionValue: string; unrealizedPnl: string; leverage?: { value: number } } }[] }>({ type: "clearinghouseState", user });
  const spot = await post<{ balances: HlSpotBalance[] }>({ type: "spotClearinghouseState", user });
  const [meta, ctxs] = await ctx.prices.hlSpot();
  const sx = spotIndex(meta, ctxs);
  const positions: Position[] = ch.assetPositions.map(({ position: p }) => ({
    coin: p.coin, size: num(p.szi), entry: p.entryPx ? num(p.entryPx) : undefined, value: num(p.positionValue), unrealized: num(p.unrealizedPnl),
  }));
  const { holdings, unpriced, spotUnrealized } = spotHoldings(spot.balances, sx.price);

  ctx.progress("vaults");
  const vaults = await syncVaults(user, raw, post);
  const mode = await post<string>({ type: "userAbstraction", user }).catch(() => "default");
  const stake = await post<{ delegated: string; undelegated: string; totalPendingWithdrawal: string }>({ type: "delegatorSummary", user }).catch(() => null);
  const stakedHype = stake ? num(stake.delegated) + num(stake.undelegated) + num(stake.totalPendingWithdrawal) : 0;
  const hypePx = sx.price("HYPE");
  if (stakedHype > 0) holdings.push({ asset: "HYPE", chain: "Hyperliquid staking", amount: stakedHype, price: hypePx, value: hypePx !== undefined ? stakedHype * hypePx : undefined });

  ctx.progress("fills");
  const fills = await pageByTime<HlFill>((startTime) => post({ type: "userFillsByTime", user, startTime, endTime: Date.now(), aggregateByTime: false }),
    lastTime(raw.fills) ?? Date.now() - YEAR, 2000);
  raw.fills = dedupe([...raw.fills, ...fills], (f) => f.tid).sort((x, y) => x.time - y.time);

  ctx.progress("funding");
  const funding = await pageByTime<HlFunding>((startTime) => post({ type: "userFunding", user, startTime, endTime: Date.now() }),
    lastTime(raw.funding) ?? Date.now() - YEAR, 500);
  raw.funding = dedupe([...raw.funding, ...funding], (f) => `${f.time}:${f.delta.coin}`).sort((x, y) => x.time - y.time);

  ctx.progress("deposits and withdrawals");
  const ledger = await pageByTime<HlLedger>((startTime) => post({ type: "userNonFundingLedgerUpdates", user, startTime, endTime: Date.now() }),
    lastTime(raw.ledger ?? []) ?? 0, 500);
  raw.ledger = dedupe([...(raw.ledger ?? []), ...ledger], (l) => `${l.time}:${l.hash ?? ""}:${JSON.stringify(l.delta)}`).sort((x, y) => x.time - y.time);

  ctx.progress("history");
  const portfolio = await post<HlPortfolio>({ type: "portfolio", user }).catch(() => [] as HlPortfolio);
  const series = thinSeries(hlSeries(portfolio, prev.series ?? []), Date.now());

  const feeUsd = (f: HlFill) => (!f.feeToken || f.feeToken === "USDC" ? num(f.fee) : num(f.fee) * (sx.price(f.feeToken) ?? 0));
  const trips = buildTrips(raw.fills.filter(isPerpFill).map((f): TripFill => ({
    coin: f.coin, px: num(f.px), sz: num(f.sz), side: f.side, time: f.time, startPosition: f.startPosition !== undefined ? num(f.startPosition) : undefined,
    closedPnl: num(f.closedPnl), fee: feeUsd(f), tid: f.tid,
  })), raw.funding.map((f) => ({ time: f.time, coin: f.delta.coin, usd: num(f.delta.usdc) })), a.id,
  new Map(positions.map((p) => [p.coin, { size: p.size, unrealized: p.unrealized ?? 0, entry: p.entry }])));
  const trades: Trade[] = tripsToTrades(trips, localIso, "hyperliquid");

  const { daily: fillDaily } = hlDaily(raw.fills, raw.funding, a.id, { feeUsd, name: sx.name });
  const closesByDay = new Map<ISODate, number>();
  for (const t of trips) if (t.closedAt) closesByDay.set(dayOf(t.closedAt), (closesByDay.get(dayOf(t.closedAt)) ?? 0) + 1);
  const daily = combineDaily(series, fillDaily, closesByDay);

  const perpValue = num(ch.marginSummary.accountValue);
  const spotValue = holdings.filter((h) => h.chain === "Hyperliquid spot").reduce((s, h) => s + (h.value ?? 0), 0);
  const stakeValue = holdings.filter((h) => h.chain === "Hyperliquid staking").reduce((s, h) => s + (h.value ?? 0), 0);
  const vaultValue = vaults.reduce((s, v) => s + v.equity, 0);
  // Unified / portfolio-margin accounts keep perp collateral in the spot USDC balance.
  const unified = mode === "unifiedAccount" || mode === "portfolioMargin";
  const value = (unified ? 0 : perpValue) + spotValue + vaultValue + stakeValue;
  const reported = series.length ? series[series.length - 1] : undefined;
  const gap = reported && Date.now() - reported.t < 6 * 3_600_000 ? value - reported.v : 0;
  return {
    ...prev,
    accountId: a.id,
    syncedAt: new Date().toISOString(),
    error: undefined,
    value,
    unrealized: positions.reduce((s, p) => s + (p.unrealized ?? 0), 0) + spotUnrealized,
    positions,
    holdings,
    vaults,
    split: [...(unified ? [] : [{ label: "Perps", value: perpValue }]), { label: unified ? "Spot (incl. perp margin)" : "Spot", value: spotValue },
      { label: "Vaults", value: vaultValue }, { label: "Staking", value: stakeValue }].filter((x) => Math.abs(x.value) >= 0.01),
    daily,
    trades,
    trips,
    series,
    flows: hlFlows(raw.ledger, user, sx.price),
    parts: hlParts(raw.fills, raw.funding, feeUsd),
    equity: daily.map((d) => ({ date: d.date, value: d.value })),
    raw,
    notes: [
      "P&L is Hyperliquid's account P&L for perps, spot and vaults together: value change minus deposits and withdrawals, so fees, funding and open positions are included.",
      ...(daily.some((d) => d.coarse) ? ["Older history comes from Hyperliquid in ~2-week steps; it gets finer from the day you added the account."] : []),
      ...(raw.fills.length >= 9900 && !prev.raw ? ["Hyperliquid only serves your last 10,000 fills; positions opened before them are marked as partial. Moodix keeps every fill from now on."] : []),
      ...(unpriced.length ? [`No USDC market for: ${unpriced.join(", ")}; those spot tokens aren't valued.`] : []),
      ...(unified ? ["Unified account: your perp margin is part of the spot USDC balance, so perps aren't counted twice."] : []),
      ...(Math.abs(gap) > Math.max(5, 0.01 * value) ? [`Live value differs from Hyperliquid's last history point by ${gap >= 0 ? "+" : "−"}$${Math.abs(gap).toFixed(2)} (prices moved since that point, or a balance Moodix doesn't see).`] : []),
    ],
  };
}

/** Vault equity per vault, with names and your P&L in each (names are cached). */
async function syncVaults(user: string, raw: Raw, post: <T>(body: object) => Promise<T>): Promise<VaultHolding[]> {
  const eq = await post<{ vaultAddress: string; equity: string; lockedUntilTimestamp?: number }[]>({ type: "userVaultEquities", user }).catch(() => []);
  const out: VaultHolding[] = [];
  raw.vaultNames ??= {};
  for (const v of eq) {
    const equity = num(v.equity);
    if (equity < 0.01) continue;
    const d = await post<{ name?: string; followerState?: { pnl?: string; allTimePnl?: string; lockupUntil?: number } | null }>({ type: "vaultDetails", vaultAddress: v.vaultAddress, user }).catch(() => null);
    if (d?.name) raw.vaultNames[v.vaultAddress] = d.name;
    out.push({
      name: raw.vaultNames[v.vaultAddress] ?? `${v.vaultAddress.slice(0, 8)}…`, address: v.vaultAddress, equity,
      pnl: d?.followerState?.pnl !== undefined ? num(d.followerState.pnl) : undefined,
      allTimePnl: d?.followerState?.allTimePnl !== undefined ? num(d.followerState.allTimePnl) : undefined,
      lockedUntil: v.lockedUntilTimestamp && v.lockedUntilTimestamp > Date.now() ? v.lockedUntilTimestamp : undefined,
    });
    await pause(150);
  }
  return out.sort((x, y) => y.equity - x.equity);
}

/**
 * One value/P&L series from Hyperliquid's windows (all-time, month, week, day) plus what earlier
 * syncs stored. Every window ends at the same "now" point, so each window's P&L is moved onto the
 * all-time scale by matching that last point: p = allTime(now) − window(now) + window(t).
 */
export function hlSeries(portfolio: HlPortfolio, stored: ValuePoint[]): ValuePoint[] {
  const get = (n: string) => portfolio.find(([k]) => k === n)?.[1];
  const all = get("allTime")?.pnlHistory ?? [];
  const pts = new Map<number, ValuePoint>(stored.map((p) => [p.t, p]));
  if (!all.length) return [...pts.values()].sort((x, y) => x.t - y.t);
  const allNow = num(all[all.length - 1][1]);
  for (const name of ["allTime", "month", "week", "day"]) {
    const w = get(name);
    const pnl = w?.pnlHistory ?? [];
    if (!pnl.length) continue;
    const av = new Map((w!.accountValueHistory ?? []).map(([t, v]) => [t, num(v)]));
    const offset = allNow - num(pnl[pnl.length - 1][1]);
    for (const [t, v] of pnl) {
      const value = av.get(t);
      if (value !== undefined) pts.set(t, { t, v: round(value, 6), p: round(offset + num(v), 6) });
    }
  }
  return [...pts.values()].sort((x, y) => x.t - y.t);
}

/** Daily rows: total P&L from the series, components from fills, closed positions from trips. */
function combineDaily(series: ValuePoint[], fillDaily: DailyPnl[], closes: Map<ISODate, number>): (DailyPnl & { value: number })[] {
  const parts = new Map(fillDaily.map((d) => [d.date, d]));
  return dailyFromSeries(series).map((d) => {
    const f = parts.get(d.date);
    const realized = f?.realized ?? 0, fees = f?.fees ?? 0, funding = f?.funding ?? 0;
    return {
      date: d.date, value: d.value, pnl: round(d.pnl, 2), coarse: d.coarse,
      ...(f ? { realized: round(realized, 2), fees: round(fees, 2), funding: round(funding, 2) } : {}),
      ...(d.coarse ? {} : { moves: round(d.pnl - realized + fees - funding, 2) }),
      ...(closes.get(d.date) ? { trades: closes.get(d.date) } : {}),
    };
  });
}

/** Realised P&L, fees and funding per hour. */
export function hlParts(fills: HlFill[], funding: HlFunding[], feeUsd: (f: HlFill) => number): PnlParts[] {
  const m = new Map<number, PnlParts>();
  const at = (t: number) => { const h = Math.floor(t / 3_600_000) * 3_600_000; return m.get(h) ?? (m.set(h, [h, 0, 0, 0]), m.get(h)!); };
  for (const f of fills) { const r = at(f.time); r[1] += num(f.closedPnl); r[2] += feeUsd(f); }
  for (const f of funding) at(f.time)[3] += num(f.delta.usdc);
  return [...m.values()].map(([t, r, f, fu]) => [t, round(r, 6), round(f, 6), round(fu, 6)] as PnlParts).sort((x, y) => x[0] - y[0]);
}

/**
 * Money in and out of the whole account (perps + spot + vaults + staking). Moves inside it —
 * perp↔spot, into or out of a vault or staking — aren't flows.
 */
export function hlFlows(ledger: HlLedger[], user: string, price: (token: string) => number | undefined): Flow[] {
  const me = user.toLowerCase();
  const out: Flow[] = [];
  const s = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");
  for (const { time: t, delta: d } of ledger) {
    const usdc = num(d.usdc);
    switch (d.type) {
      case "deposit": out.push({ t, usd: usdc, kind: "deposit", asset: "USDC", amount: usdc, detail: "Bridge deposit" }); break;
      case "withdraw": out.push({ t, usd: -usdc, kind: "withdrawal", asset: "USDC", amount: usdc, detail: num(d.fee) ? `Withdrawal (fee $${num(d.fee)})` : "Withdrawal" }); break;
      case "internalTransfer":
      case "subAccountTransfer": {
        const incoming = s(d.destination) === me;
        if (incoming && s(d.user) === me) break;
        out.push({ t, usd: incoming ? usdc : -usdc, kind: incoming ? "transfer-in" : "transfer-out", asset: "USDC", amount: usdc,
          detail: `${d.type === "subAccountTransfer" ? "Sub-account" : "Transfer"} ${incoming ? "from" : "to"} ${short(incoming ? s(d.user) : s(d.destination))}` });
        break;
      }
      case "spotTransfer":
      case "send": {
        const incoming = s(d.destination) === me, outgoing = s(d.user) === me;
        if (incoming && outgoing) break; // between your own perp/spot balances
        const token = String(d.token ?? "USDC");
        const amount = num(d.amount);
        const usd = num(d.usdcValue) || amount * (price(token) ?? 0);
        out.push({ t, usd: incoming ? usd : -usd, kind: incoming ? "transfer-in" : "transfer-out", asset: token, amount,
          detail: `${token} ${incoming ? "from" : "to"} ${short(incoming ? s(d.user) : s(d.destination))}` });
        break;
      }
      default: break; // vault and perp↔spot moves, airdrops, liquidations: not deposits or withdrawals
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || "another account");

/** Spot balances valued at Hyperliquid mid prices, with unrealised P&L from the cost basis. Exported for tests. */
export function spotHoldings(balances: HlSpotBalance[], price: (token: string) => number | undefined) {
  const holdings: Holding[] = [];
  const unpriced: string[] = [];
  let spotUnrealized = 0;
  for (const b of balances) {
    const amount = num(b.total);
    if (amount <= 0) continue;
    const px = price(b.coin);
    if (px === undefined) { unpriced.push(b.coin); holdings.push({ asset: b.coin, chain: "Hyperliquid spot", amount }); continue; }
    const value = amount * px;
    if (value < 0.01) continue;
    holdings.push({ asset: b.coin, chain: "Hyperliquid spot", amount, price: px, value });
    const cost = num(b.entryNtl);
    if (b.coin !== "USDC" && cost > 0) spotUnrealized += value - cost;
  }
  holdings.sort((x, y) => (y.value ?? 0) - (x.value ?? 0));
  return { holdings, unpriced, spotUnrealized };
}

async function pageByTime<T extends { time: number }>(fetchPage: (start: number) => Promise<T[]>, start: number, pageSize: number): Promise<T[]> {
  const out: T[] = [];
  let from = start;
  for (let i = 0; i < 20; i++) {
    const page = await fetchPage(from);
    out.push(...page);
    if (page.length < pageSize) break;
    const last = Math.max(...page.map((p) => p.time));
    if (last <= from) break;
    from = last + 1;
    await pause(200);
  }
  return out;
}

const lastTime = (xs: { time: number }[]) => (xs.length ? xs[xs.length - 1].time + 1 : undefined);
function dedupe<T>(xs: T[], key: (x: T) => string | number): T[] {
  const m = new Map<string | number, T>();
  for (const x of xs) m.set(key(x), x);
  return [...m.values()];
}

interface FillOpts { feeUsd?: (f: HlFill) => number; name?: (coin: string) => string }

/** Daily P&L and closing trades from fills + funding. Exported for tests. */
export function hlDaily(fills: HlFill[], funding: HlFunding[], accountId: string, o: FillOpts = {}): { daily: DailyPnl[]; trades: Trade[] } {
  const feeUsd = o.feeUsd ?? ((f: HlFill) => (f.feeToken && f.feeToken !== "USDC" ? 0 : num(f.fee)));
  const name = o.name ?? ((c: string) => c);
  const days = new Map<string, DailyPnl>();
  const day = (d: string) => days.get(d) ?? (days.set(d, { date: d, pnl: 0, realized: 0, fees: 0, funding: 0, trades: 0 }), days.get(d)!);
  const orders = new Map<number, HlFill[]>();
  for (const f of fills) {
    const d = day(dayOf(f.time));
    const fee = feeUsd(f);
    d.realized! += num(f.closedPnl);
    d.fees! += fee;
    d.pnl += num(f.closedPnl) - fee;
    if (closes(f)) (orders.get(f.oid) ?? orders.set(f.oid, []).get(f.oid)!).push(f);
  }
  for (const f of funding) {
    const d = day(dayOf(f.time));
    d.funding! += num(f.delta.usdc);
    d.pnl += num(f.delta.usdc);
  }
  const trades: Trade[] = [];
  for (const [oid, fs] of orders) {
    fs.sort((x, y) => x.time - y.time);
    const qty = fs.reduce((s, f) => s + num(f.sz), 0);
    const vwap = fs.reduce((s, f) => s + num(f.px) * num(f.sz), 0) / (qty || 1);
    const pnl = fs.reduce((s, f) => s + num(f.closedPnl) - feeUsd(f), 0);
    const first = fs[0];
    trades.push({
      id: `hl-${oid}`, accountId, openedAt: localIso(first.time), closedAt: localIso(fs[fs.length - 1].time),
      symbol: name(first.coin), side: /Short/.test(first.dir.split(">")[0]) ? "short" : "long", qty, exit: round(vwap, 6),
      pnl: round(pnl, 2), fees: round(fs.reduce((s, f) => s + feeUsd(f), 0), 4), source: "hyperliquid",
    });
    day(dayOf(first.time)).trades! += 1;
  }
  const daily = [...days.values()].map((d) => ({ ...d, pnl: round(d.pnl, 2), realized: round(d.realized!, 2), fees: round(d.fees!, 2), funding: round(d.funding!, 2) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { daily, trades: trades.sort((a, b) => a.openedAt.localeCompare(b.openedAt)) };
}

/** A fill closes (part of) a position: "Close Long/Short", a flip "Long > Short", or a spot sell with realised P&L. */
const closes = (f: HlFill) => /^Close/.test(f.dir) || f.dir.includes(">") || num(f.closedPnl) !== 0;

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
