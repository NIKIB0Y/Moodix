/*
 * Value and P&L over any time range, for every account kind.
 *
 * Accounts with a fine-grained history (Hyperliquid) bring `series` points; the rest are turned
 * into end-of-day points from their daily P&L and value. For any range [a, b]:
 *   P&L        = p(b) − p(a)                       (fees, funding, open positions included)
 *   net flows  = (v(b) − v(a)) − P&L               (deposits − withdrawals, exactly reconciling)
 * so start value + net flows + P&L = end value, always.
 */
import type { Account, AccountState, DailyPnl, Flow, ISODate, ValuePoint } from "./types";
import { addDays, toISODate } from "./stats";

export type RangeKey = "24h" | "7d" | "30d" | "90d" | "all" | "custom";
export const RANGES: { value: RangeKey; label: string }[] = [
  { value: "24h", label: "24H" }, { value: "7d", label: "7D" }, { value: "30d", label: "30D" }, { value: "90d", label: "90D" }, { value: "all", label: "All-time" }, { value: "custom", label: "Custom" },
];

const DAY = 86_400_000;
/** Local midnight at the end of `d` (= start of the next day). */
export const endOfDay = (d: ISODate) => { const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd + 1).getTime(); };
export const startOfDay = (d: ISODate) => endOfDay(addDays(d, -1));

/** Last point at or before t (step function). Undefined before the first point. */
export function pointAt(series: ValuePoint[], t: number): ValuePoint | undefined {
  let lo = 0, hi = series.length - 1, best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (series[mid].t <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  return best >= 0 ? series[best] : undefined;
}

/** End-of-day points from daily P&L and daily value, for accounts without a fine series. */
export function seriesFromDaily(daily: DailyPnl[], equity: { date: ISODate; value: number }[]): ValuePoint[] {
  const days = [...new Set([...daily.map((d) => d.date), ...equity.map((e) => e.date)])].sort();
  const pnl = new Map(daily.map((d) => [d.date, d.pnl]));
  const val = new Map(equity.map((e) => [e.date, e.value]));
  const out: ValuePoint[] = [];
  let p = 0, v: number | undefined;
  for (const d of days) {
    p += pnl.get(d) ?? 0;
    if (val.has(d)) v = val.get(d);
    // Today isn't over: its point is "now", so ranges ending now include it.
    if (v !== undefined) out.push({ t: Math.min(endOfDay(d) - 1, Date.now() - 60_000), v, p });
  }
  return out;
}

/** The account's history as points: its own fine series, else built from daily data. */
export function accountSeries(s: AccountState | undefined): ValuePoint[] {
  if (!s) return [];
  return s.series?.length ? s.series : seriesFromDaily(s.daily, s.equity);
}

/** Time bounds of a range. `all` starts at the oldest point of any account. */
export function rangeBounds(range: RangeKey, now: number, custom?: { from: ISODate; to: ISODate }, oldest?: number): { from: number; to: number } {
  switch (range) {
    case "24h": return { from: now - DAY, to: now };
    case "7d": return { from: now - 7 * DAY, to: now };
    case "30d": return { from: now - 30 * DAY, to: now };
    case "90d": return { from: now - 90 * DAY, to: now };
    case "all": return { from: oldest ?? now - 365 * DAY, to: now };
    case "custom": {
      const from = custom ? startOfDay(custom.from) : now - 30 * DAY;
      const to = custom ? Math.min(endOfDay(custom.to), now) : now;
      return { from, to: Math.max(to, from + 3_600_000) };
    }
  }
}

/** Evenly spaced sample times across [from, to], ~`n` of them (always including both ends). */
export function grid(from: number, to: number, n = 160): number[] {
  const step = Math.max(60_000, (to - from) / n);
  const out: number[] = [];
  for (let t = from; t < to; t += step) out.push(t);
  out.push(to);
  return out;
}

export interface RangeRow { t: number; value: number; pnl: number }
export interface RangeSummary {
  from: number;
  to: number;
  rows: RangeRow[];
  startValue: number;
  endValue: number;
  pnl: number;
  /** Deposits − withdrawals in the range, reconciled from value and P&L. */
  netFlows: number;
  /** Realised, fees and funding in the range (accounts that report them), and the rest: price moves. */
  realized: number;
  fees: number;
  funding: number;
  moves: number;
  flows: (Flow & { accountId: string })[];
}

/** Value and P&L across accounts for a range, plus the breakdown and the flows in it. */
export function summarizeRange(accounts: Account[], states: Record<string, AccountState>, from: number, to: number, n = 160): RangeSummary {
  const series = accounts.map((a) => accountSeries(states[a.id]));
  const times = grid(from, to, n);
  // An account counts from its first point; before that it is simply absent (no jump to zero in P&L).
  const at = (i: number, t: number) => pointAt(series[i], t);
  const base = series.map((_, i) => at(i, from));
  const rows = times.map((t) => {
    let value = 0, pnl = 0;
    series.forEach((s, i) => {
      const p = at(i, t);
      if (!p) return;
      value += p.v;
      pnl += p.p - (base[i]?.p ?? s[0].p);
    });
    return { t, value, pnl };
  });
  const startValue = series.reduce((sum, _s, i) => sum + (base[i]?.v ?? 0), 0);
  const last = rows[rows.length - 1];
  const endValue = last?.value ?? 0;
  const pnl = last?.pnl ?? 0;
  // Money that came in with accounts that start inside the range counts as a deposit.
  const netFlows = endValue - startValue - pnl;

  let realized = 0, fees = 0, funding = 0, have = false;
  for (const a of accounts) {
    const s = states[a.id];
    if (s?.parts?.length) {
      have = true;
      for (const [t, r, f, fu] of s.parts) if (t >= from - 3_599_999 && t < to) { realized += r; fees += f; funding += fu; }
    } else if (s) {
      for (const d of s.daily) {
        const t = startOfDay(d.date);
        if (t >= from - DAY + 1 && t < to && (d.realized !== undefined || d.funding !== undefined || d.fees !== undefined)) {
          have = true; realized += d.realized ?? 0; fees += d.fees ?? 0; funding += d.funding ?? 0;
        }
      }
    }
  }
  const flows = accounts.flatMap((a) => (states[a.id]?.flows ?? []).filter((f) => f.t >= from && f.t <= to).map((f) => ({ ...f, accountId: a.id })))
    .sort((x, y) => y.t - x.t);
  return { from, to, rows, startValue, endValue, pnl, netFlows, realized, fees, funding, moves: have ? pnl - (realized - fees + funding) : pnl, flows };
}

/** Oldest point across accounts (for the all-time range). */
export function oldestPoint(accounts: Account[], states: Record<string, AccountState>): number | undefined {
  let m: number | undefined;
  for (const a of accounts) { const s = accountSeries(states[a.id]); if (s.length && (m === undefined || s[0].t < m)) m = s[0].t; }
  return m;
}

/**
 * Daily P&L from a fine series. A change between two points is booked on the later point's day;
 * when the points are more than 36 h apart (old history), the step is flagged coarse.
 */
export function dailyFromSeries(series: ValuePoint[]): { date: ISODate; pnl: number; value: number; coarse?: boolean }[] {
  const out = new Map<ISODate, { date: ISODate; pnl: number; value: number; coarse?: boolean }>();
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    const day = toISODate(new Date(b.t));
    const row = out.get(day) ?? { date: day, pnl: 0, value: b.v };
    row.pnl += b.p - a.p;
    row.value = b.v;
    if (b.t - a.t > 36 * 3_600_000) row.coarse = true; // a multi-day step: can't be split into days
    out.set(day, row);
  }
  return [...out.values()].sort((x, y) => x.date.localeCompare(y.date));
}

/** Drops points that are too dense: full detail for `fineDays`, then the last point of every `bucketH` hours. */
export function thinSeries(series: ValuePoint[], now: number, fineDays = 90, bucketH = 6): ValuePoint[] {
  const cut = now - fineDays * DAY;
  const bucket = (t: number) => Math.floor(t / (bucketH * 3_600_000));
  return series.filter((p, i) => {
    if (p.t >= cut || i === 0) return true;
    const next = series[i + 1];
    return !next || next.t >= cut || bucket(next.t) !== bucket(p.t);
  });
}
