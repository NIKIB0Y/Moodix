/*
 * Solana via JSON-RPC (public endpoint by default, or your own in Settings).
 *   getBalance + getTokenAccountsByOwner (SPL + Token-2022) → holdings
 *   getSignaturesForAddress + getTransaction                → SOL balance history (last 100 txs)
 * Token prices from Jupiter's public price API; SOL from HL candles.
 */
import type { Account, AccountState, Holding, ISODate } from "../../core/types";
import { markToMarket, mergeDaily, mergeEquity, snapshotPnl } from "../../core/portfolio";
import { HttpError, pause } from "../http";
import { type SyncCtx } from "./common";
import { addDays, toISODate } from "../../core/stats";

export const SOLANA_RPC = "https://api.mainnet-beta.solana.com";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PQnrwGAWxVF3Qj";
const KNOWN: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  So11111111111111111111111111111111111111112: "wSOL", JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "BONK", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "WETH",
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: "JTO", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
};

export async function syncSolana(a: Account, prev: AccountState, ctx: SyncCtx): Promise<AccountState> {
  const addr = a.addresses[0];
  const rpcUrl = ctx.solanaRpc || SOLANA_RPC;
  let id = 0;
  // The public RPC rate-limits per IP, and a Tor exit is shared, so a 429 is retried after a pause on a
  // fresh circuit (a new exit, still unique to this address).
  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await ctx.http.json<{ result?: T; error?: { code?: number; message: string } }>(rpcUrl, {
          isolation: attempt ? `${ctx.isolation}~r${attempt}` : ctx.isolation, json: { jsonrpc: "2.0", id: ++id, method, params },
        });
        if (r.error?.code === 429 || /too many/i.test(r.error?.message ?? "")) throw new HttpError("rate limited", 429);
        if (r.error) throw new Error(`Solana RPC: ${r.error.message}`);
        return r.result as T;
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 429) || attempt >= 3) throw e;
        await pause(2500 * (attempt + 1));
      }
    }
  };

  ctx.progress("balances");
  const lamports = (await rpc<{ value: number }>("getBalance", [addr])).value;
  const sol = lamports / 1e9;
  type TokAcc = { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } } } };
  const tokAccs: TokAcc[] = [];
  for (const programId of [TOKEN, TOKEN22]) {
    const r = await rpc<{ value: TokAcc[] }>("getTokenAccountsByOwner", [addr, { programId }, { encoding: "jsonParsed" }]).catch(() => ({ value: [] as TokAcc[] }));
    tokAccs.push(...r.value);
  }
  const amounts = new Map<string, number>();
  for (const t of tokAccs) {
    const info = t.account.data.parsed.info;
    const amt = info.tokenAmount.uiAmount ?? 0;
    if (amt > 0) amounts.set(info.mint, (amounts.get(info.mint) ?? 0) + amt);
  }
  const { prices, complete } = await jupiterPrices(ctx, [...amounts.keys()]);
  const solPx = await ctx.prices.current("SOL");
  const holdings: Holding[] = [{ asset: "SOL", chain: "Solana", amount: sol, price: solPx, value: solPx !== undefined ? sol * solPx : undefined }];
  for (const [mint, amt] of amounts) {
    const px = prices[mint];
    if (px === undefined || amt * px < 0.01) continue; // unpriced or dust: likely spam
    holdings.push({ asset: KNOWN[mint] ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`, chain: "Solana", amount: amt, price: px, value: amt * px });
  }

  ctx.progress("history");
  // End-of-day SOL balances. Only the last transaction of each day is needed (its post-balance is the
  // day's closing balance), and days already fetched are kept, so each sync asks for very little.
  const raw = (prev.raw as { solDays?: Record<ISODate, number> } | undefined) ?? {};
  const days: Record<ISODate, number> = { ...(raw.solDays ?? {}) };
  let historyNote: string | undefined;
  try {
    const sigs: { signature: string; blockTime: number | null }[] = [];
    let before: string | undefined;
    const oldest = Date.now() / 1000 - 365 * 86400;
    for (let page = 0; page < 5; page++) {
      const batch = await rpc<{ signature: string; blockTime: number | null }[]>("getSignaturesForAddress", [addr, { limit: 1000, ...(before ? { before } : {}) }]);
      sigs.push(...batch);
      if (batch.length < 1000 || (batch.at(-1)?.blockTime ?? 0) < oldest) break;
      before = batch.at(-1)!.signature;
      await pause(800);
    }
    const lastOfDay = lastSignaturePerDay(sigs).filter((x) => days[x.date] === undefined || x.date >= addDays(ctx.today, -1));
    const todo = lastOfDay.slice(0, 120); // newest first; at most 120 transaction lookups per sync
    for (const [n, s] of todo.entries()) {
      if (n % 10 === 0) ctx.progress(`history ${n + 1}/${todo.length}`);
      const tx = await rpc<{ meta: { postBalances: number[] } | null; transaction: { message: { accountKeys: (string | { pubkey: string })[] } } } | null>(
        "getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }]);
      const keys = tx?.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey)) ?? [];
      const i = keys.indexOf(addr);
      if (tx?.meta && i >= 0) days[s.date] = tx.meta.postBalances[i] / 1e9;
      await pause(1100);
    }
    if (lastOfDay.length > todo.length) historyNote = "Older SOL history is still loading; the next syncs fill it in.";
  } catch (e) {
    historyNote = `The Solana RPC refused history requests (${(e as Error).message}); SOL P&L uses the days fetched so far.`;
  }
  const balance = new Map<ISODate, number>(Object.entries(days));
  balance.set(ctx.today, sol);

  const solPrices = await ctx.prices.history("SOL");
  const from = addDays(ctx.today, -365);
  const first = [...balance.keys()].sort()[0];
  const mtm = markToMarket(balance, solPrices, first > from ? first : from, ctx.today);
  const snaps = (prev.snapshots ?? []).filter((s) => s.date !== ctx.today);
  snaps.push({ date: ctx.today, holdings: holdings.filter((h) => h.asset !== "SOL").map((h) => ({ asset: h.asset, amount: h.amount, price: h.price })) });
  const tokenEquity = snaps.map((s) => ({ date: s.date, value: s.holdings.reduce((x, h) => x + h.amount * (h.price ?? 0), 0) }));
  return {
    ...prev, accountId: a.id, syncedAt: new Date().toISOString(), error: undefined,
    value: holdings.reduce((s, h) => s + (h.value ?? 0), 0), positions: [], holdings: holdings.sort((x, y) => (y.value ?? 0) - (x.value ?? 0)),
    daily: mergeDaily(mtm.daily, snapshotPnl(snaps)), equity: mergeEquity(mtm.equity, tokenEquity), trades: [], snapshots: snaps.slice(-400), raw: { solDays: days },
    notes: ["P&L is holding P&L: what your coins gained or lost from price moves. Transfers don't count.",
      `Token P&L is tracked from ${a.addedAt}.`, ...(historyNote ? [historyNote] : []),
      ...(complete ? [] : ["Jupiter rate-limited some price requests, so a few tokens aren't valued this time."]),
      `Tokens with less than $${MIN_LIQUIDITY.toLocaleString("en-US")} of liquidity aren't valued.`],
  };
}

/** Tokens with less on-chain liquidity than this can't really be sold at their quoted price; they're left out. */
export const MIN_LIQUIDITY = 10_000;

type JupPrice = { usdPrice?: number; liquidity?: number } | null;

async function jupiterPrices(ctx: SyncCtx, mints: string[]): Promise<{ prices: Record<string, number>; complete: boolean }> {
  const out: Record<string, number> = {};
  let complete = true;
  for (let i = 0; i < mints.length; i += 50) {
    const ids = mints.slice(i, i + 50).join(",");
    let r: Record<string, JupPrice> | null = null;
    for (let attempt = 0; attempt < 3 && !r; attempt++) {
      r = await ctx.http.json<Record<string, JupPrice>>(`https://lite-api.jup.ag/price/v3?ids=${ids}`, { isolation: ctx.isolation })
        .catch(async (e) => { if (e instanceof HttpError && e.status === 429) await pause(4000 * (attempt + 1)); return null; });
    }
    if (!r) { complete = false; continue; }
    Object.assign(out, pricedTokens(r));
    await pause(400);
  }
  return { prices: out, complete };
}

/** Keeps prices only for tokens with real liquidity. Exported for tests. */
export function pricedTokens(r: Record<string, JupPrice>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r)) if (v?.usdPrice && (v.liquidity === undefined || v.liquidity >= MIN_LIQUIDITY)) out[k] = v.usdPrice;
  return out;
}

/** End-of-day SOL balance from each transaction's post-balance. Exported for tests. */
export function solBalanceByDay(txs: { blockTime: number; post: number }[], current: number, today: ISODate): Map<ISODate, number> {
  const m = new Map<ISODate, number>();
  for (const t of [...txs].sort((a, b) => a.blockTime - b.blockTime)) m.set(toISODate(new Date(t.blockTime * 1000)), t.post);
  m.set(today, current);
  return m;
}

/** The newest signature of each local day (the RPC lists newest first). Exported for tests. */
export function lastSignaturePerDay(sigs: { signature: string; blockTime: number | null }[]): { signature: string; date: ISODate }[] {
  const seen = new Set<ISODate>();
  const out: { signature: string; date: ISODate }[] = [];
  for (const s of sigs) {
    if (!s.blockTime) continue;
    const date = toISODate(new Date(s.blockTime * 1000));
    if (seen.has(date)) continue;
    seen.add(date);
    out.push({ signature: s.signature, date });
  }
  return out;
}
