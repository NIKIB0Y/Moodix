import type { Account, AccountState, DailyPnl, Holding, ISODate, PositionTrip, Trade } from "./types";
import type { TradingDay } from "./trading";
import { addDays, toISODate } from "./stats";
import { isExtendedKey, parseXpub } from "./xpub";

/* ---------------------------------------------------------------- chains */

export interface EvmChain { id: string; name: string; native: string; blockscout?: string; rpc?: string; priceCoin?: string }

/**
 * EVM chains (all checked to answer). With a public Blockscout instance Moodix gets native and
 * token balances plus native balance history; chains without one are read over public JSON-RPC
 * (native coin only, tracked from the day the wallet is added). Native prices: Hyperliquid candles.
 */
export const EVM_CHAINS: EvmChain[] = [
  { id: "ethereum", name: "Ethereum", native: "ETH", blockscout: "https://eth.blockscout.com", priceCoin: "ETH" },
  { id: "arbitrum", name: "Arbitrum", native: "ETH", blockscout: "https://arbitrum.blockscout.com", priceCoin: "ETH" },
  { id: "polygon", name: "Polygon", native: "POL", blockscout: "https://polygon.blockscout.com", priceCoin: "POL" },
  { id: "base", name: "Base", native: "ETH", blockscout: "https://base.blockscout.com", priceCoin: "ETH" },
  { id: "optimism", name: "Optimism", native: "ETH", blockscout: "https://optimism.blockscout.com", priceCoin: "ETH" },
  { id: "bnb", name: "BNB Chain", native: "BNB", rpc: "https://bsc-rpc.publicnode.com", priceCoin: "BNB" },
  { id: "avalanche", name: "Avalanche", native: "AVAX", rpc: "https://avalanche-c-chain-rpc.publicnode.com", priceCoin: "AVAX" },
  { id: "zksync", name: "zkSync Era", native: "ETH", blockscout: "https://zksync.blockscout.com", priceCoin: "ETH" },
  { id: "linea", name: "Linea", native: "ETH", rpc: "https://linea-rpc.publicnode.com", priceCoin: "ETH" },
  { id: "scroll", name: "Scroll", native: "ETH", rpc: "https://scroll-rpc.publicnode.com", priceCoin: "ETH" },
  { id: "unichain", name: "Unichain", native: "ETH", blockscout: "https://unichain.blockscout.com", priceCoin: "ETH" },
  { id: "arbitrum-nova", name: "Arbitrum Nova", native: "ETH", blockscout: "https://arbitrum-nova.blockscout.com", priceCoin: "ETH" },
  { id: "ink", name: "Ink", native: "ETH", blockscout: "https://explorer.inkonchain.com", priceCoin: "ETH" },
  { id: "soneium", name: "Soneium", native: "ETH", blockscout: "https://soneium.blockscout.com", priceCoin: "ETH" },
  { id: "mode", name: "Mode", native: "ETH", blockscout: "https://explorer.mode.network", priceCoin: "ETH" },
  { id: "mantle", name: "Mantle", native: "MNT", rpc: "https://mantle-rpc.publicnode.com", priceCoin: "MNT" },
  { id: "sonic", name: "Sonic", native: "S", rpc: "https://sonic-rpc.publicnode.com", priceCoin: "S" },
  { id: "celo", name: "Celo", native: "CELO", blockscout: "https://celo.blockscout.com", priceCoin: "CELO" },
  { id: "gnosis", name: "Gnosis", native: "xDAI", blockscout: "https://gnosis.blockscout.com" },
];

export const ACCOUNT_KINDS: { kind: Account["kind"]; name: string; hint: string; placeholder: string; inEdge: boolean }[] = [
  { kind: "hyperliquid", name: "Hyperliquid", hint: "Perps account address. Read-only: no keys, no signing.", placeholder: "0x…", inEdge: true },
  { kind: "dydx", name: "dYdX v4", hint: "Your dydx1… address. Subaccount 0 is tracked.", placeholder: "dydx1…", inEdge: true },
  { kind: "evm", name: "Ethereum & EVM", hint: "One 0x address, tracked on every chain you pick below: Ethereum, Arbitrum, Polygon, Base, Optimism, BNB Chain, Avalanche and more.", placeholder: "0x…", inEdge: false },
  { kind: "bitcoin", name: "Bitcoin wallet", hint: "An xpub/ypub/zpub (from your wallet's account info), or one or more addresses separated by spaces or new lines.", placeholder: "zpub… or bc1…", inEdge: false },
  { kind: "solana", name: "Solana wallet", hint: "Your wallet address. SOL and SPL tokens.", placeholder: "Base58 address", inEdge: false },
];

/* ---------------------------------------------------------------- address validation */

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function validateAddress(kind: Account["kind"], a: string): string | null {
  const s = a.trim();
  switch (kind) {
    case "hyperliquid":
    case "evm":
      return /^0x[0-9a-fA-F]{40}$/.test(s) ? null : "Expected a 0x address with 40 hex characters.";
    case "dydx":
      return /^dydx1[02-9ac-hj-np-z]{38,58}$/.test(s) ? null : "Expected a dydx1… address.";
    case "bitcoin":
      if (/^(bc1|tb1)[02-9ac-hj-np-z]{11,87}$/i.test(s)) return null;
      if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) return null;
      if (isExtendedKey(s)) { const x = parseXpub(s); return "error" in x ? x.error : null; }
      return "Expected a Bitcoin address (bc1…, 3… or 1…).";
    case "solana":
      return B58.test(s) && s.length >= 32 && s.length <= 44 ? null : "Expected a base58 Solana address.";
  }
}

export function splitAddresses(raw: string): string[] {
  return [...new Set(raw.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
}

/* ---------------------------------------------------------------- combining accounts */

/**
 * Decision-based Edge: one record per closed position from the accounts that count toward Edge,
 * dated by the day it was opened (the decision the morning's body state is judged against).
 * Its P&L is the position's whole result: realised − fees + funding. Positions whose opening
 * fill is older than the available history are left out (their opening day is unknown).
 */
export function edgeDays(accounts: Account[], states: Record<string, AccountState>): TradingDay[] {
  return tripDays(accounts.filter((a) => a.inEdge).flatMap((a) => states[a.id]?.trips ?? []));
}

/** Closed positions with a known opening day, as Edge records dated by that day. */
export function tripDays(trips: PositionTrip[]): TradingDay[] {
  const out: TradingDay[] = [];
  for (const t of trips) {
    if (t.closedAt === undefined || t.partial) continue;
    const win = t.pnl > 0, loss = t.pnl < 0;
    out.push({
      date: toISODate(new Date(t.openedAt)), pnl: t.pnl, trades: 1, wins: win ? 1 : 0, losses: loss ? 1 : 0,
      grossWin: win ? t.pnl : 0, grossLoss: loss ? -t.pnl : 0, maxLossStreak: loss ? 1 : 0, planBreaks: 0,
      position: { id: t.id, coin: t.coin, side: t.side, heldDays: (t.closedAt - t.openedAt) / 86_400_000, decisions: t.decisions.length },
    });
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || x.position!.id.localeCompare(y.position!.id));
}

export function edgeTrades(accounts: Account[], states: Record<string, AccountState>): Trade[] {
  return accounts.filter((a) => a.inEdge).flatMap((a) => states[a.id]?.trades ?? []);
}

/**
 * Running total of daily P&L across accounts. Unlike a value chart this has no
 * jumps from deposits or from history that starts later for some accounts.
 */
export function cumulativePnl(accounts: Account[], states: Record<string, AccountState>, from: ISODate, to: ISODate): { date: ISODate; value: number; day: number }[] {
  const byDay = new Map<ISODate, number>();
  for (const a of accounts) for (const d of states[a.id]?.daily ?? []) if (d.date >= from && d.date <= to) byDay.set(d.date, (byDay.get(d.date) ?? 0) + d.pnl);
  const out: { date: ISODate; value: number; day: number }[] = [];
  let run = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = byDay.get(d) ?? 0;
    run += day;
    out.push({ date: d, value: run, day });
  }
  return out;
}

/** Total value over time, carrying each account's last known value forward. */
export function combinedEquity(accounts: Account[], states: Record<string, AccountState>, from: ISODate, to: ISODate): { date: ISODate; value: number }[] {
  const series = accounts.map((a) => new Map((states[a.id]?.equity ?? []).map((e) => [e.date, e.value])));
  const last = new Array<number | undefined>(series.length).fill(undefined);
  // seed with the last value before `from`
  series.forEach((m, i) => {
    let best: ISODate | undefined;
    for (const d of m.keys()) if (d < from && (!best || d > best)) best = d;
    if (best) last[i] = m.get(best);
  });
  const out: { date: ISODate; value: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    series.forEach((m, i) => { if (m.has(d)) last[i] = m.get(d); });
    if (last.some((v) => v !== undefined)) out.push({ date: d, value: last.reduce<number>((s, v) => s + (v ?? 0), 0) });
  }
  return out;
}

export function sumDaily(states: AccountState[], from: ISODate): number {
  return states.reduce((s, st) => s + st.daily.filter((d) => d.date >= from).reduce((x, d) => x + d.pnl, 0), 0);
}

/* ---------------------------------------------------------------- mark-to-market */

/**
 * Holding P&L: what the coins you held at the start of each day gained or lost
 * from price moves. Deposits and withdrawals are not P&L, so they never count.
 * `balance` and `price` are daily series; gaps carry the last value forward.
 */
export function markToMarket(balance: Map<ISODate, number>, price: Map<ISODate, number>, from: ISODate, to: ISODate): { daily: DailyPnl[]; equity: { date: ISODate; value: number }[] } {
  const daily: DailyPnl[] = [];
  const equity: { date: ISODate; value: number }[] = [];
  let bal: number | undefined, px: number | undefined;
  // seed balance and price from before `from`
  for (const [d, v] of [...balance].sort()) if (d < from) bal = v;
  for (const [d, v] of [...price].sort()) if (d < from) px = v;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const prevBal = bal, prevPx = px;
    if (balance.has(d)) bal = balance.get(d);
    if (price.has(d)) px = price.get(d);
    if (prevBal !== undefined && prevPx !== undefined && px !== undefined && prevBal !== 0) {
      const pnl = prevBal * (px - prevPx);
      if (Math.abs(pnl) > 1e-9) daily.push({ date: d, pnl });
    }
    if (bal !== undefined && px !== undefined) equity.push({ date: d, value: bal * px });
  }
  return { daily, equity };
}

/** Forward-only holding P&L from daily snapshots (used for tokens without price history). */
export function snapshotPnl(snaps: { date: ISODate; holdings: Holding[] }[]): DailyPnl[] {
  const sorted = [...snaps].sort((a, b) => a.date.localeCompare(b.date));
  const out: DailyPnl[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = new Map(sorted[i - 1].holdings.map((h) => [`${h.chain ?? ""}:${h.asset}`, h]));
    let pnl = 0;
    for (const h of sorted[i].holdings) {
      const p = prev.get(`${h.chain ?? ""}:${h.asset}`);
      if (!p || p.price === undefined || h.price === undefined) continue;
      pnl += p.amount * (h.price - p.price);
    }
    if (Math.abs(pnl) > 1e-9) out.push({ date: sorted[i].date, pnl });
  }
  return out;
}

/** Merges daily P&L lists by date. */
export function mergeDaily(...lists: DailyPnl[][]): DailyPnl[] {
  const m = new Map<ISODate, DailyPnl>();
  for (const l of lists) for (const d of l) {
    const c = m.get(d.date) ?? { date: d.date, pnl: 0 };
    c.pnl += d.pnl;
    if (d.realized !== undefined) c.realized = (c.realized ?? 0) + d.realized;
    if (d.funding !== undefined) c.funding = (c.funding ?? 0) + d.funding;
    if (d.fees !== undefined) c.fees = (c.fees ?? 0) + d.fees;
    if (d.trades !== undefined) c.trades = (c.trades ?? 0) + d.trades;
    m.set(d.date, c);
  }
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function mergeEquity(...lists: { date: ISODate; value: number }[][]): { date: ISODate; value: number }[] {
  const m = new Map<ISODate, number>();
  for (const l of lists) for (const e of l) m.set(e.date, (m.get(e.date) ?? 0) + e.value);
  return [...m].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
}
