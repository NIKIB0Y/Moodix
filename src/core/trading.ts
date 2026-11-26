import type { ISODate, Trade } from "./types";
import { mean, median, sd } from "./stats";

export const tradeDate = (t: Trade): ISODate => (t.closedAt ?? t.openedAt).slice(0, 10);

export interface TradingDay {
  date: ISODate;
  pnl: number;
  trades: number;
  wins: number;
  losses: number;
  grossWin: number;
  grossLoss: number;
  /** Longest run of consecutive losing trades within the day. */
  maxLossStreak: number;
  planBreaks: number;
  /** Set when this record is one position (decision-based Edge) rather than a whole day. */
  position?: { id: string; coin: string; side: "long" | "short"; heldDays: number; decisions: number };
}

export function sortTrades(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

export function dailyTrading(trades: Trade[]): Map<ISODate, TradingDay> {
  const out = new Map<ISODate, TradingDay>();
  const streak = new Map<ISODate, number>();
  for (const t of sortTrades(trades)) {
    const d = tradeDate(t);
    let day = out.get(d);
    if (!day) {
      day = { date: d, pnl: 0, trades: 0, wins: 0, losses: 0, grossWin: 0, grossLoss: 0, maxLossStreak: 0, planBreaks: 0 };
      out.set(d, day);
    }
    day.pnl += t.pnl;
    day.trades++;
    if (t.pnl > 0) { day.wins++; day.grossWin += t.pnl; streak.set(d, 0); }
    else if (t.pnl < 0) {
      day.losses++; day.grossLoss += -t.pnl;
      const s = (streak.get(d) ?? 0) + 1;
      streak.set(d, s);
      day.maxLossStreak = Math.max(day.maxLossStreak, s);
    }
  }
  return out;
}

export interface TradeStats {
  trades: number;
  days: number;
  net: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  /** Average P&L per trade. */
  expectancy: number;
  avgDay: number;
  bestDay?: TradingDay;
  worstDay?: TradingDay;
  maxDrawdown: number;
}

export function tradeStats(trades: Trade[]): TradeStats {
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl < 0);
  const gw = wins.reduce((s, t) => s + t.pnl, 0), gl = -losses.reduce((s, t) => s + t.pnl, 0);
  const days = [...dailyTrading(trades).values()];
  let best: TradingDay | undefined, worst: TradingDay | undefined;
  for (const d of days) {
    if (!best || d.pnl > best.pnl) best = d;
    if (!worst || d.pnl < worst.pnl) worst = d;
  }
  let peak = 0, eq = 0, dd = 0;
  for (const t of sortTrades(trades)) {
    eq += t.pnl;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const net = gw - gl;
  return {
    trades: trades.length,
    days: days.length,
    net,
    winRate: trades.length ? wins.length / trades.length : NaN,
    avgWin: wins.length ? gw / wins.length : 0,
    avgLoss: losses.length ? gl / losses.length : 0,
    profitFactor: gl ? gw / gl : gw ? Infinity : NaN,
    expectancy: trades.length ? net / trades.length : NaN,
    avgDay: days.length ? net / days.length : NaN,
    bestDay: best,
    worstDay: worst,
    maxDrawdown: dd,
  };
}

export function equityCurve(trades: Trade[]): { date: ISODate; equity: number; pnl: number }[] {
  const daily = [...dailyTrading(trades).values()].sort((a, b) => a.date.localeCompare(b.date));
  let eq = 0;
  return daily.map((d) => ({ date: d.date, pnl: d.pnl, equity: (eq += d.pnl) }));
}

/* --- behaviour after a loss ------------------------------------------- */

const notional = (t: Trade) => Math.abs(t.qty * (t.entry ?? 1));
const minutesBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 60000;

export interface TiltReport {
  /** Average size (vs your usual size for that symbol) of the trade after a loss, relative to after a win (1 = same). */
  sizeAfterLoss: number;
  /** Median minutes until the next trade after a loss / after a win. */
  gapAfterLoss: number;
  gapAfterWin: number;
  /** Positions opened within 48 h of a losing close at ≥ 1.3× your usual size for that market. */
  revengeTrades: Trade[];
  revengePnl: number;
  /** Win rate of trades taken straight after a loss vs after a win. */
  winRateAfterLoss: number;
  winRateAfterWin: number;
  samples: number;
}

export function tiltReport(trades: Trade[]): TiltReport {
  const sorted = sortTrades(trades);
  // Your typical size per symbol, so "bigger" means bigger than usual, not just bigger than the last trade.
  const bySym = new Map<string, number[]>();
  for (const t of sorted) (bySym.get(t.symbol) ?? bySym.set(t.symbol, []).get(t.symbol)!).push(notional(t));
  const typical = new Map([...bySym].map(([k, v]) => [k, median(v)]));
  const relSize = (t: Trade) => notional(t) / Math.max(typical.get(t.symbol) ?? notional(t), 1e-9);
  const afterLoss: Trade[] = [], afterWin: Trade[] = [];
  const sizeL: number[] = [], sizeW: number[] = [], gapL: number[] = [], gapW: number[] = [];
  const revenge: Trade[] = [];
  // Each position against the last one you closed before opening it (within a week): positions
  // overlap for swing traders, so "after a loss" means after the most recent losing close.
  const byClose = sorted.filter((t) => t.closedAt).sort((a, b) => a.closedAt!.localeCompare(b.closedAt!));
  for (const cur of sorted) {
    let prev: Trade | undefined;
    for (const t of byClose) { if (t.closedAt! <= cur.openedAt && t !== cur) prev = t; else if (t.closedAt! > cur.openedAt) break; }
    if (!prev) continue;
    const gap = minutesBetween(prev.closedAt!, cur.openedAt);
    if (gap > 7 * 24 * 60) continue;
    if (prev.pnl < 0) {
      afterLoss.push(cur); sizeL.push(relSize(cur)); gapL.push(gap);
      if (gap <= 48 * 60 && relSize(cur) >= 1.3) revenge.push(cur);
    } else if (prev.pnl > 0) {
      afterWin.push(cur); sizeW.push(relSize(cur)); gapW.push(gap);
    }
  }
  const wr = (ts: Trade[]) => (ts.length ? ts.filter((t) => t.pnl > 0).length / ts.length : NaN);
  // Mean of clipped sizes: a median would hide a habit that shows up on a minority of trades.
  const clipMean = (xs: number[]) => mean(xs.map((x) => Math.min(5, Math.max(0.2, x))));
  const mL = clipMean(sizeL), mW = clipMean(sizeW);
  return {
    sizeAfterLoss: Number.isFinite(mL) && Number.isFinite(mW) && mW > 0 ? mL / mW : NaN,
    gapAfterLoss: median(gapL),
    gapAfterWin: median(gapW),
    revengeTrades: revenge,
    revengePnl: revenge.reduce((s, t) => s + t.pnl, 0),
    winRateAfterLoss: wr(afterLoss),
    winRateAfterWin: wr(afterWin),
    samples: afterLoss.length + afterWin.length,
  };
}

/** Days with unusually many trades (> mean + 1 SD of your trade count). */
export function overtradingDays(days: TradingDay[]): { threshold: number; days: TradingDay[]; avgPnl: number; normalAvgPnl: number } {
  const counts = days.map((d) => d.trades);
  const threshold = Math.ceil(mean(counts) + sd(counts));
  const over = days.filter((d) => d.trades > threshold), normal = days.filter((d) => d.trades <= threshold);
  return { threshold, days: over, avgPnl: mean(over.map((d) => d.pnl)), normalAvgPnl: mean(normal.map((d) => d.pnl)) };
}
