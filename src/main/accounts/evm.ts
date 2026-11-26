/*
 * EVM wallets. For chains with a public Blockscout instance:
 *   /addresses/{a}                         → native balance + price
 *   /addresses/{a}/token-balances          → ERC-20 balances with USD prices (unpriced/spam tokens skipped)
 *   /addresses/{a}/coin-balance-history    → native balance after each change (→ daily balances)
 *   /stats/charts/market                   → native price history (POL); ETH-native chains use HL candles
 * BNB Chain has no public Blockscout, so it's the native balance via JSON-RPC only.
 *
 * P&L is holding P&L: start-of-day holdings × the day's price change. Transfers aren't P&L.
 * Native coins get full history; tokens are tracked from the day the wallet was added.
 */
import type { Account, AccountState, DailyPnl, Holding, ISODate } from "../../core/types";
import { EVM_CHAINS, markToMarket, mergeDaily, mergeEquity, snapshotPnl, type EvmChain } from "../../core/portfolio";
import { HttpError, pause } from "../http";
import { num, type SyncCtx } from "./common";
import { addDays, toISODate } from "../../core/stats";

interface BsAddress { coin_balance: string | null; exchange_rate: string | null }
interface BsToken { token: null | { address_hash?: string; address?: string; symbol: string | null; decimals: string | null; exchange_rate: string | null; type: string; name?: string }; value: string }
interface BsBalanceChange { block_timestamp: string; value: string }

interface ChainResult { holdings: Holding[]; daily?: DailyPnl[]; equity?: { date: ISODate; value: number }[] }
type BsPage = { items: BsBalanceChange[]; next_page_params: Record<string, string> | null };

const wei = (v: string | null | undefined, decimals = 18) => (v ? Number(BigInt(v)) / 10 ** decimals : 0);

export async function syncEvm(a: Account, prev: AccountState, ctx: SyncCtx): Promise<AccountState> {
  const addr = a.addresses[0];
  const chains = EVM_CHAINS.filter((c) => !a.chains?.length || a.chains.includes(c.id));
  const holdings: Holding[] = [];
  const nativeDaily: DailyPnl[][] = [];
  const nativeEquity: { date: ISODate; value: number }[][] = [];
  const errors: string[] = [];
  const from = addDays(ctx.today, -365);

  for (const c of chains) {
    ctx.progress(c.name);
    try {
      const r: ChainResult = c.blockscout ? await blockscoutChain(c, addr, ctx, from) : await rpcChain(c, addr, ctx);
      holdings.push(...r.holdings);
      if (r.daily) nativeDaily.push(r.daily);
      if (r.equity) nativeEquity.push(r.equity);
    } catch (e) {
      errors.push(`${c.name}: ${(e as Error).message}`);
    }
    await pause(150);
  }
  if (errors.length === chains.length) throw new Error(errors[0]);

  // Snapshot today's holdings so token P&L can be followed from now on.
  const snaps = (prev.snapshots ?? []).filter((s) => s.date !== ctx.today);
  snaps.push({ date: ctx.today, holdings: holdings.map((h) => ({ asset: h.asset, chain: h.chain, amount: h.amount, price: h.price })) });
  const tokenSnaps = snaps.slice(-400).map((s) => ({ date: s.date, holdings: s.holdings.filter((h) => !hasHistory(h)) }));
  const tokenEquity = tokenSnaps.map((s) => ({ date: s.date, value: s.holdings.reduce((x, h) => x + h.amount * (h.price ?? 0), 0) }));

  const value = holdings.reduce((s, h) => s + (h.value ?? 0), 0);
  return {
    ...prev, accountId: a.id, syncedAt: new Date().toISOString(), error: errors.length ? errors.join(" · ") : undefined,
    value, positions: [], holdings: holdings.sort((x, y) => (y.value ?? 0) - (x.value ?? 0)),
    daily: mergeDaily(...nativeDaily, snapshotPnl(tokenSnaps)),
    equity: mergeEquity(...nativeEquity, tokenEquity),
    trades: [], snapshots: snaps.slice(-400),
    notes: ["P&L is holding P&L: what your coins gained or lost from price moves. Deposits and withdrawals don't count.",
      `Native coins on ${EVM_CHAINS.filter((c) => c.blockscout).length} Blockscout chains go back up to a year; tokens, and coins on RPC-only chains (${EVM_CHAINS.filter((c) => !c.blockscout).map((c) => c.name).join(", ")}), are tracked from ${a.addedAt}.`,
      ...(chains.some((c) => !c.blockscout) ? ["On RPC-only chains only the native coin is seen, not tokens."] : [])],
  };
}

/** Native coins on Blockscout chains get full balance history; every other holding is followed forward from snapshots. */
const hasHistory = (h: Pick<Holding, "asset" | "chain">) => EVM_CHAINS.some((c) => c.name === h.chain && c.native === h.asset && !!c.blockscout);

async function blockscoutChain(c: EvmChain, addr: string, ctx: SyncCtx, from: ISODate): Promise<ChainResult> {
  const get = <T>(path: string) => ctx.http.json<T>(`${c.blockscout}/api/v2${path}`, { isolation: ctx.isolation });
  let info: BsAddress;
  try { info = await get<BsAddress>(`/addresses/${addr}`); } catch (e) {
    if (e instanceof HttpError && e.status === 404) return { holdings: [] as Holding[] }; // never used on this chain
    throw e;
  }
  const holdings: Holding[] = [];
  const bal = wei(info.coin_balance);
  const px = info.exchange_rate ? num(info.exchange_rate) : c.native === "xDAI" ? 1 : undefined;
  if (bal > 0) holdings.push({ asset: c.native, chain: c.name, amount: bal, price: px, value: px !== undefined ? bal * px : undefined });

  const tokens = await get<BsToken[]>(`/addresses/${addr}/token-balances`).catch(() => [] as BsToken[]);
  holdings.push(...parseTokens(tokens, c.name));

  // native balance history → daily balances
  const changes: BsBalanceChange[] = [];
  let next: Record<string, string> | null = null;
  for (let i = 0; i < 8; i++) {
    const q: string = next ? `?${new URLSearchParams(next)}` : "";
    const page: BsPage | null = await get<BsPage>(`/addresses/${addr}/coin-balance-history${q}`).catch(() => null);
    if (!page) break;
    changes.push(...page.items);
    next = page.next_page_params;
    if (!next || page.items.some((x) => x.block_timestamp.slice(0, 10) < from)) break;
    await pause(150);
  }
  const balanceByDay = nativeBalanceByDay(changes, bal, ctx.today);
  const prices = c.native === "xDAI" ? constant(from, ctx.today, 1)
    : c.priceCoin ? await ctx.prices.history(c.priceCoin).then((m) => (m.size ? m : marketChart(c, ctx))).catch(() => marketChart(c, ctx))
    : await marketChart(c, ctx);
  const firstDay = balanceByDay.size ? [...balanceByDay.keys()].sort()[0] : ctx.today;
  const start = firstDay > from ? firstDay : from;
  const mtm = markToMarket(balanceByDay, prices, start, ctx.today);
  return { holdings, daily: mtm.daily, equity: mtm.equity };
}

/** ERC-20 balances with a known price, worth at least a cent. Exported for tests. */
export function parseTokens(tokens: BsToken[], chain: string): Holding[] {
  const out: Holding[] = [];
  for (const t of tokens) {
    if (!t?.token || t.token.type !== "ERC-20" || !t.token.exchange_rate || !t.token.symbol || !t.value) continue;
    const amount = wei(t.value, Number(t.token.decimals ?? 18));
    const price = num(t.token.exchange_rate);
    if (amount * price < 0.01) continue;
    out.push({ asset: t.token.symbol, chain, amount, price, value: amount * price });
  }
  return out;
}

/** Balance at the end of each day that had a change; today's balance anchors the latest value. Exported for tests. */
export function nativeBalanceByDay(changes: BsBalanceChange[], current: number, today: ISODate): Map<ISODate, number> {
  const m = new Map<ISODate, number>();
  for (const ch of [...changes].sort((a, b) => a.block_timestamp.localeCompare(b.block_timestamp))) {
    m.set(toISODate(new Date(ch.block_timestamp)), wei(ch.value));
  }
  m.set(today, current);
  return m;
}

async function marketChart(c: EvmChain, ctx: SyncCtx): Promise<Map<ISODate, number>> {
  const r = await ctx.http.json<{ chart_data: { date: string; closing_price: string | null }[] }>(`${c.blockscout}/api/v2/stats/charts/market`, { isolation: ctx.isolation }).catch(() => null);
  return new Map((r?.chart_data ?? []).filter((x) => x.closing_price).map((x) => [x.date, num(x.closing_price)]));
}

function constant(from: ISODate, to: ISODate, v: number) {
  const m = new Map<ISODate, number>();
  for (let d = from; d <= to; d = addDays(d, 1)) m.set(d, v);
  return m;
}

async function rpcChain(c: EvmChain, addr: string, ctx: SyncCtx): Promise<ChainResult> {
  const r = await ctx.http.json<{ result?: string; error?: { message: string } }>(c.rpc!, { isolation: ctx.isolation, json: { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [addr, "latest"] } });
  if (r.error) throw new Error(r.error.message);
  const bal = wei(r.result ?? "0x0");
  if (bal <= 0) return { holdings: [] as Holding[] };
  const px = c.priceCoin ? await ctx.prices.current(c.priceCoin) : undefined;
  return { holdings: [{ asset: c.native, chain: c.name, amount: bal, price: px, value: px !== undefined ? bal * px : undefined }] };
}
