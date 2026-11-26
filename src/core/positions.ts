/*
 * Positions as a swing or position trader thinks of them: from the fill that opened a position to
 * the fill that brought it back to flat, with every decision in between (open, add, reduce, close).
 *
 * A position's result is realised P&L − fees + funding over its whole life, plus unrealised P&L
 * while it's still open. Edge and Rules judge decisions by these results, not by day-by-day P&L.
 */
import type { Decision, ISODate, PositionTrip, Side, Trade } from "./types";

export interface TripFill {
  coin: string;
  px: number;
  /** Unsigned size. */
  sz: number;
  /** "B" buys, "A" sells. */
  side: "A" | "B";
  time: number;
  /** Position size before this fill (signed), if the venue reports it. */
  startPosition?: number;
  closedPnl: number;
  /** Fee in USD (negative for rebates). */
  fee: number;
  tid: number | string;
}
export interface TripFunding { time: number; coin: string; usd: number }

const EPS = 1e-9;
const sign = (v: number) => (v > EPS ? 1 : v < -EPS ? -1 : 0);

/**
 * Rebuilds positions from fills (perps only: pass only perp fills). `current` is the live size and
 * unrealised P&L per coin, used to finish open positions and to add ones whose fills are older
 * than the available history.
 */
export function buildTrips(fills: TripFill[], funding: TripFunding[], accountId: string,
  current: Map<string, { size: number; unrealized: number; entry?: number }> = new Map(), now = Date.now()): PositionTrip[] {
  const byCoin = new Map<string, TripFill[]>();
  for (const f of fills) (byCoin.get(f.coin) ?? byCoin.set(f.coin, []).get(f.coin)!).push(f);
  const trips: PositionTrip[] = [];

  for (const [coin, fs] of byCoin) {
    fs.sort((a, b) => a.time - b.time || String(a.tid).localeCompare(String(b.tid), undefined, { numeric: true }));
    let cur: (PositionTrip & { _in: number; _inQty: number; _out: number; _outQty: number }) | undefined;
    let pos = 0;
    const start = (side: Side, t: number, partial: boolean) => {
      cur = { id: `${accountId}:${coin}:${t}`, accountId, coin, side, openedAt: t, partial: partial || undefined, decisions: [], maxSize: 0, realized: 0, fees: 0, funding: 0, pnl: 0, _in: 0, _inQty: 0, _out: 0, _outQty: 0 };
    };
    const finish = (t?: number) => {
      if (!cur) return;
      cur.closedAt = t;
      trips.push(cur);
      cur = undefined;
    };
    for (const f of fs) {
      const delta = f.side === "B" ? f.sz : -f.sz;
      const before = f.startPosition ?? pos;
      const after = round(before + delta);
      // A position we only see the end of: it was opened before the first fill we have.
      if (!cur && sign(before) !== 0) start(sign(before) > 0 ? "long" : "short", f.time, true);
      if (sign(before) !== 0 && sign(after) !== 0 && sign(after) !== sign(before)) {
        // Flip: close the old position, open a new one with the rest. Fee splits by size.
        const closePart = Math.abs(before) / f.sz;
        apply(cur!, { t: f.time, kind: "close", size: -before, px: f.px }, f.closedPnl, f.fee * closePart, before, 0);
        finish(f.time);
        start(after > 0 ? "long" : "short", f.time, false);
        apply(cur!, { t: f.time, kind: "open", size: after, px: f.px }, 0, f.fee * (1 - closePart), 0, after);
      } else {
        if (!cur) start(delta > 0 ? "long" : "short", f.time, false);
        const kind: Decision["kind"] = sign(before) === 0 ? "open" : sign(after) === 0 ? "close" : Math.abs(after) > Math.abs(before) ? "add" : "reduce";
        apply(cur!, { t: f.time, kind, size: delta, px: f.px }, f.closedPnl, f.fee, before, after);
        if (sign(after) === 0) finish(f.time);
      }
      pos = after;
    }
    // Still open per the fills: attach the live unrealised P&L (or close it if the venue says flat).
    const live = current.get(coin);
    if (cur) {
      if (live && sign(live.size) !== 0) { cur.unrealized = live.unrealized; trips.push(cur); cur = undefined; }
      else finish(fs[fs.length - 1].time); // fills ended without reaching flat but the position is gone (e.g. liquidated)
    }
  }

  // Live positions with no fills in the history at all.
  for (const [coin, live] of current) {
    if (sign(live.size) === 0 || trips.some((t) => t.coin === coin && t.closedAt === undefined)) continue;
    // Opened before the fill history: funding starts within the hour of opening, so its first payment
    // after the last closed position in this coin is a close estimate of when.
    const lastClose = Math.max(0, ...trips.filter((t) => t.coin === coin).map((t) => t.closedAt ?? 0));
    const firstFunding = funding.filter((f) => f.coin === coin && f.time > lastClose).reduce((m, f) => Math.min(m, f.time), Infinity);
    const openedAt = Number.isFinite(firstFunding) ? firstFunding : now;
    trips.push({ id: `${accountId}:${coin}:live`, accountId, coin, side: live.size > 0 ? "long" : "short", openedAt, partial: true, decisions: [],
      maxSize: Math.abs(live.size), entry: live.entry, realized: 0, fees: 0, funding: 0, unrealized: live.unrealized, pnl: live.unrealized });
  }

  // Funding belongs to whichever position in that coin was open at the time.
  const open = new Map<string, PositionTrip[]>();
  for (const t of trips) (open.get(t.coin) ?? open.set(t.coin, []).get(t.coin)!).push(t);
  for (const ts of open.values()) ts.sort((a, b) => a.openedAt - b.openedAt);
  for (const f of funding) {
    const ts = open.get(f.coin);
    const t = ts?.find((x) => f.time >= x.openedAt && (x.closedAt === undefined || f.time <= x.closedAt));
    if (t) t.funding += f.usd;
  }

  return trips.map((t) => {
    const x = t as PositionTrip & { _in?: number; _inQty?: number; _out?: number; _outQty?: number };
    const { _in, _inQty, _out, _outQty, ...clean } = x;
    const entry = _inQty ? _in! / _inQty : clean.entry;
    const exit = _outQty ? _out! / _outQty : undefined;
    const pnl = clean.realized - clean.fees + clean.funding + (clean.unrealized ?? 0);
    return { ...clean, entry: entry !== undefined ? round(entry, 8) : undefined, exit: exit !== undefined ? round(exit, 8) : undefined,
      realized: round(clean.realized, 6), fees: round(clean.fees, 6), funding: round(clean.funding, 6), pnl: round(pnl, 6) };
  }).sort((a, b) => a.openedAt - b.openedAt);
}

function apply(t: PositionTrip & { _in: number; _inQty: number; _out: number; _outQty: number }, d: Decision, closedPnl: number, fee: number, before: number, after: number) {
  t.decisions.push(d);
  t.realized += closedPnl;
  t.fees += fee;
  const qty = Math.abs(d.size);
  if (d.kind === "open" || d.kind === "add") { t._in += d.px * qty; t._inQty += qty; }
  else { t._out += d.px * qty; t._outQty += qty; }
  t.maxSize = Math.max(t.maxSize, Math.abs(before), Math.abs(after));
}

const round = (v: number, d = 10) => Math.round(v * 10 ** d) / 10 ** d;

/** Closed positions as Trades, so the existing stats (win rate, profit factor, size after a loss) work per position. */
export function tripsToTrades(trips: PositionTrip[], localIso: (ms: number) => string, source: Trade["source"]): Trade[] {
  return trips.filter((t) => t.closedAt !== undefined).map((t) => ({
    id: t.id, accountId: t.accountId, openedAt: localIso(t.openedAt), closedAt: localIso(t.closedAt!), symbol: t.coin, side: t.side,
    qty: t.maxSize, entry: t.entry, exit: t.exit, pnl: Math.round(t.pnl * 100) / 100, fees: Math.round(t.fees * 100) / 100, source,
  }));
}

/** Days a position was held (fractional). */
export const heldDays = (t: PositionTrip, now = Date.now()) => ((t.closedAt ?? now) - t.openedAt) / 86_400_000;

/** Every open/add decision, with the local day it was made on. */
export function entryDecisions(trips: PositionTrip[], dayOf: (ms: number) => ISODate): { date: ISODate; t: number; trip: PositionTrip; kind: "open" | "add" }[] {
  const out: { date: ISODate; t: number; trip: PositionTrip; kind: "open" | "add" }[] = [];
  for (const trip of trips) for (const d of trip.decisions) if (d.kind === "open" || d.kind === "add") out.push({ date: dayOf(d.t), t: d.t, trip, kind: d.kind });
  return out.sort((a, b) => a.t - b.t);
}
