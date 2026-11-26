/*
 * Bitcoin wallets: a list of addresses, or an extended public key (xpub/ypub/zpub).
 *
 * Source: mempool.space's Esplora API — its onion service on Tor (clearnet mempool.space
 * stalls Tor exits), blockstream.info as the fallback.
 *
 * Extended keys are scanned the standard way (BIP44 gap limit): receive (0/i) and change (1/i)
 * addresses are derived locally until `gap` consecutive unused ones are found, with a hard
 * ceiling. The extended key never leaves this computer. Every address is looked up on its own
 * Tor circuit, in random order, with random pauses, so the provider sees unrelated single-address
 * queries. Used addresses are checked every sync; the unused gap is re-scanned twice a day.
 * Transactions are fetched incrementally and kept in the vault.
 */
import type { Account, AccountState, ISODate } from "../../core/types";
import { markToMarket } from "../../core/portfolio";
import { HttpError, pause } from "../http";
import { type SyncCtx } from "./common";
import { addDays, toISODate } from "../../core/stats";
import { deriveAddress, isExtendedKey, parseXpub, MAX_INDEX, type BtcScript } from "../../core/xpub";
import { randomInt } from "node:crypto";

export const MEMPOOL = "https://mempool.space/api";
export const MEMPOOL_ONION = "http://mempoolhqx4isw62xs7abwphsq7ldayuidyx2v2oethdhhj6mlo2r6ad.onion/api";
export const BLOCKSTREAM = "https://blockstream.info/api";

interface Stats { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }
export interface EsploraTx {
  txid: string;
  status: { confirmed: boolean; block_time?: number };
  vin: { prevout: { scriptpubkey_address?: string; value: number } | null }[];
  vout: { scriptpubkey_address?: string; value: number }[];
}
/** What Moodix keeps per address: confirmed transactions as (txid, time, net sats). */
/** `resume`: oldest txid fetched so far while older history is still missing (continued next sync). */
interface AddrInfo { txCount: number; confirmed: number; mempool: number; txs: { id: string; t: number; d: number }[]; resume?: string; truncated?: boolean }
interface BtcRaw { addrs: Record<string, AddrInfo>; xpub?: { usedMax: [number, number]; lastGapScan: number; checked: [number, number] } }

const GAP_RESCAN_MS = 12 * 3_600_000;
const TX_PAGES = 12; // 25 per page → up to 300 transactions per address per sync; the rest continues next sync

export async function syncBitcoin(a: Account, prev: AccountState, ctx: SyncCtx): Promise<AccountState> {
  const raw: BtcRaw = (prev.raw as BtcRaw | undefined)?.addrs ? (prev.raw as BtcRaw) : { addrs: {} };
  const bases = ctx.http.getMode().kind === "tor" ? [MEMPOOL_ONION, BLOCKSTREAM] : [MEMPOOL, BLOCKSTREAM];
  let checked = 0;

  /** One address: summary on its own circuit, new transactions if its count changed. Returns whether it's used. */
  const lookup = async (addr: string): Promise<boolean> => {
    if (checked++ > 0) await ctx.jitter(true);
    const iso = ctx.isolationFor(addr);
    let base = 0;
    const get = async <T>(path: string): Promise<T> => {
      for (;;) {
        try { return await ctx.http.json<T>(`${bases[base]}${path}`, { isolation: iso }); }
        catch (e) { if (base + 1 < bases.length && !(e instanceof HttpError && e.status === 400)) { base++; continue; } throw e; }
      }
    };
    const s = await get<{ chain_stats: Stats; mempool_stats: Stats }>(`/address/${addr}`);
    const info: AddrInfo = raw.addrs[addr] ?? { txCount: 0, confirmed: 0, mempool: 0, txs: [] };
    const txCount = s.chain_stats.tx_count;
    info.confirmed = s.chain_stats.funded_txo_sum - s.chain_stats.spent_txo_sum;
    info.mempool = s.mempool_stats.funded_txo_sum - s.mempool_stats.spent_txo_sum;
    if (txCount > info.txCount || info.resume) {
      const known = new Set(info.txs.map((t) => t.id));
      const fresh: { id: string; t: number; d: number }[] = [];
      let pages = 0;
      /** Walks newest → older from `start` until a known tx, the end, or the page budget. Returns the txid to resume from, if any. */
      const walk = async (start: string | undefined): Promise<string | undefined> => {
        let last = start;
        while (pages < TX_PAGES) {
          pages++;
          const txs = await get<EsploraTx[]>(`/address/${addr}/txs/chain${last ? `/${last}` : ""}`);
          for (const t of txs) {
            if (known.has(t.txid)) return undefined;
            if (t.status.confirmed && t.status.block_time) { fresh.push({ id: t.txid, t: t.status.block_time, d: netSats(t, addr) }); known.add(t.txid); }
          }
          if (txs.length < 25) return undefined;
          last = txs[txs.length - 1].txid;
          await pause(150);
        }
        return last;
      };
      // 1) anything new since last time, 2) continue older history that's still missing
      const pendingOlder = info.resume;
      const newStop = txCount > info.txCount ? await walk(undefined) : undefined;
      let resume = newStop ?? pendingOlder;
      if (!newStop && pendingOlder) resume = await walk(pendingOlder);
      info.resume = resume;
      info.truncated = !!resume;
      info.txs = [...info.txs, ...fresh].sort((x, y) => x.t - y.t);
      info.txCount = txCount;
    }
    raw.addrs[addr] = info;
    return txCount + s.mempool_stats.tx_count > 0;
  };

  let notes: string[] = [];
  let mine: string[];
  if (isExtendedKey(a.addresses[0])) {
    const p = parseXpub(a.addresses[0]);
    if ("error" in p) throw new Error(p.error);
    const script: BtcScript = a.btc?.script ?? p.defaultScript;
    const gap = a.btc?.gap ?? 20;
    const xs = raw.xpub ?? { usedMax: [-1, -1] as [number, number], lastGapScan: 0, checked: [0, 0] as [number, number] };
    const addrOf = (chain: 0 | 1, i: number) => deriveAddress(p.key, script, chain, i);

    // 1. Addresses up to the highest known used index, both chains, shuffled.
    ctx.progress("addresses in use");
    const known: [0 | 1, number][] = [];
    for (const chain of [0, 1] as const) for (let i = 0; i <= xs.usedMax[chain]; i++) known.push([chain, i]);
    for (const [chain, i] of shuffle(known)) if (await lookup(addrOf(chain, i))) xs.usedMax[chain] = Math.max(xs.usedMax[chain], i);

    // 2. The gap beyond them: on first sync and twice a day after, in shuffled batches.
    if (Date.now() - xs.lastGapScan > GAP_RESCAN_MS) {
      for (const chain of [0, 1] as const) {
        let next = xs.usedMax[chain] + 1;
        while (next <= xs.usedMax[chain] + gap && next < MAX_INDEX) {
          const end = Math.min(xs.usedMax[chain] + gap + 1, MAX_INDEX);
          const batch = Array.from({ length: end - next }, (_, k) => next + k);
          ctx.progress(`${chain === 0 ? "receive" : "change"} addresses from #${next}`);
          for (const i of shuffle([...batch])) if (await lookup(addrOf(chain, i))) xs.usedMax[chain] = Math.max(xs.usedMax[chain], i);
          next = end;
        }
        xs.checked[chain] = Math.max(xs.checked[chain], Math.min(xs.usedMax[chain] + gap, MAX_INDEX));
      }
      xs.lastGapScan = Date.now();
    }
    raw.xpub = xs;
    mine = [];
    for (const chain of [0, 1] as const) for (let i = 0; i <= xs.usedMax[chain]; i++) mine.push(addrOf(chain, i));
    const inUse = mine.filter((m) => (raw.addrs[m]?.txCount ?? 0) > 0 || (raw.addrs[m]?.mempool ?? 0) !== 0).length;
    notes = [
      `${inUse} addresses in use (up to receive #${xs.usedMax[0]} and change #${xs.usedMax[1]}), gap limit ${gap}.`,
      "Your extended key stays on this computer; each address is looked up separately" + (ctx.http.getMode().kind === "tor" ? ", over its own Tor circuit." : "."),
      ...(Math.max(...xs.usedMax) + gap >= MAX_INDEX ? [`Stopped at the ${MAX_INDEX}-address ceiling.`] : []),
    ];
  } else {
    mine = a.addresses;
    for (const addr of shuffle([...mine])) await lookup(addr);
  }

  // Balance history from every address's transactions, walked back from today's balance.
  const infos = mine.map((m) => raw.addrs[m]).filter(Boolean) as AddrInfo[];
  const confirmed = infos.reduce((s, i) => s + i.confirmed, 0);
  const pending = infos.reduce((s, i) => s + i.mempool, 0);
  const balance = btcDailyBalance(infos.flatMap((i) => i.txs), confirmed, ctx.today);
  balance.set(ctx.today, (confirmed + pending) / 1e8);
  const prices = await ctx.prices.history("BTC");
  const pxNow = (await ctx.prices.current("BTC")) ?? [...prices.values()].pop();
  const btcNow = (confirmed + pending) / 1e8;
  const from = addDays(ctx.today, -365);
  const first = [...balance.keys()].sort()[0] ?? ctx.today;
  const mtm = markToMarket(balance, prices, first > from ? first : from, ctx.today);
  return {
    ...prev, accountId: a.id, syncedAt: new Date().toISOString(), error: undefined,
    value: pxNow !== undefined ? btcNow * pxNow : undefined, positions: [],
    holdings: [{ asset: "BTC", chain: "Bitcoin", amount: btcNow, price: pxNow, value: pxNow !== undefined ? btcNow * pxNow : undefined }],
    daily: mtm.daily, equity: mtm.equity, trades: [], snapshots: [], raw,
    notes: ["P&L is holding P&L: what your BTC gained or lost from price moves. Transfers don't count.", ...notes,
      ...(infos.some((i) => i.resume) ? ["Older transaction history is still loading; the next syncs fill it in (balances are already exact)."] : [])],
  };
}

/** Net effect of a transaction on one address, in sats. */
function netSats(t: EsploraTx, addr: string): number {
  return t.vout.filter((o) => o.scriptpubkey_address === addr).reduce((s, o) => s + o.value, 0)
    - t.vin.filter((i) => i.prevout?.scriptpubkey_address === addr).reduce((s, i) => s + i.prevout!.value, 0);
}

/**
 * End-of-day balances (BTC) from per-address transaction deltas, walked backwards from the
 * current confirmed balance (sats). Transfers between two of your own addresses net out
 * because both sides are counted. Exported for tests.
 */
export function btcDailyBalance(txs: { id: string; t: number; d: number }[], confirmedSats: number, today: ISODate): Map<ISODate, number> {
  const byDay = new Map<ISODate, number>();
  for (const t of txs) {
    const day = toISODate(new Date(t.t * 1000));
    byDay.set(day, (byDay.get(day) ?? 0) + t.d);
  }
  const m = new Map<ISODate, number>();
  let bal = confirmedSats;
  m.set(today, bal / 1e8);
  for (const day of [...byDay.keys()].sort().reverse()) {
    if (!m.has(day)) m.set(day, bal / 1e8); // end of that day
    bal -= byDay.get(day)!;
    m.set(addDays(day, -1), Math.max(0, bal) / 1e8); // end of the day before
  }
  return m;
}

/** Whole-wallet balance history from full transactions (used by the parsing tests). */
export function btcBalanceByDay(txs: EsploraTx[], mine: Set<string>, currentBtc: number, today: ISODate): Map<ISODate, number> {
  const seen = new Set<string>();
  const deltas = txs.filter((t) => t.status.confirmed && t.status.block_time && !seen.has(t.txid) && seen.add(t.txid)).map((t) => ({
    id: t.txid, t: t.status.block_time!, d: [...mine].reduce((s, a) => s + netSats(t, a), 0),
  }));
  return btcDailyBalance(deltas, Math.round(currentBtc * 1e8), today);
}

function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}
