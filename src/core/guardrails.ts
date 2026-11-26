/*
 * Rules for swing and position traders. They're about when to take on new risk, never about
 * managing what you hold: closing or reducing a position is always fine.
 *
 *   readiness  hold off on opening or adding when the morning's Moodix index is low
 *   sleep      … or when last night was short
 *   drawdown   stop adding risk when your P&L is too far below its recent peak
 *   leverage   total perp exposure ÷ account value
 *   size       the largest single position as a share of account value
 *   cool-off   after a position closes with a big loss, wait before opening again
 *   strain     … or when the night shows signs of strain or oncoming illness
 */
import type { Guardrails, HealthDay, ISODate, PositionTrip } from "./types";
import { bodySignals, effectiveSleep, type BodySignal, type Readiness } from "./readiness";
import { money, pct } from "./format";

export type RuleState = "ok" | "warn" | "stop" | "off";

export interface RuleStatus {
  id: "readiness" | "sleep" | "strain" | "drawdown" | "leverage" | "size" | "cooloff";
  label: string;
  state: RuleState;
  detail: string;
}

export interface GuardrailReport {
  rules: RuleStatus[];
  /** Overall: the worst rule state. */
  state: RuleState;
  /** A rule says not to open or add today. */
  holdOff: boolean;
  /** One line for Today. */
  headline: string;
}

export interface RuleContext {
  readiness?: Readiness;
  health?: HealthDay;
  /** Overnight strain signals this morning. */
  signals?: BodySignal[];
  /** Opening/adding decisions made today in Edge accounts. */
  entriesToday: { coin: string; kind: "open" | "add"; t: number }[];
  /** Edge accounts' value now. */
  value: number;
  /** Drawdown of Edge accounts' P&L from its peak over the last 90 days. */
  drawdown: { amount: number; pct: number; peakAt?: number };
  /** Open perp exposure (notional) and the largest position. */
  exposure: { notional: number; largest?: { coin: string; notional: number } };
  /** The most recent losing position closed in the cool-off window, with its loss as a share of account value. */
  bigLoss?: { coin: string; pnl: number; share: number; closedAt: number };
  now: number;
}

/** Is a morning a hold-off morning under the readiness, sleep and strain rules? Exported for the backtest. */
export function holdOffReason(g: Guardrails, r?: Readiness, h?: HealthDay, signals: BodySignal[] = []): "readiness" | "sleep" | "strain" | null {
  if (g.minReadinessToOpen > 0 && r && r.score < g.minReadinessToOpen) return "readiness";
  const sleep = effectiveSleep(h);
  if (g.minSleepHours > 0 && sleep !== undefined && sleep < g.minSleepHours) return "sleep";
  if (g.strainSignals > 0 && signals.length >= g.strainSignals) return "strain";
  return null;
}

const listSignals = (s: BodySignal[]) => {
  const t = s.map((x) => x.text);
  const joined = t.length > 1 ? `${t.slice(0, -1).join(", ")} and ${t.at(-1)}` : t[0];
  return joined[0].toUpperCase() + joined.slice(1);
};

export function evaluateGuardrails(g: Guardrails, c: RuleContext): GuardrailReport {
  const rules: RuleStatus[] = [];
  const entries = c.entriesToday.length;
  const acted = entries ? `You opened or added ${entries === 1 ? "once" : `${entries} times`} today (${[...new Set(c.entriesToday.map((e) => e.coin))].join(", ")}).` : "";

  if (g.minReadinessToOpen > 0) {
    const s = c.readiness?.score;
    const low = s !== undefined && s < g.minReadinessToOpen;
    rules.push({
      id: "readiness", label: `Moodix index ${g.minReadinessToOpen}+ to open or add`,
      state: !low ? "ok" : entries ? "stop" : "warn",
      detail: s === undefined ? "No reading this morning" : low
        ? `${acted || "Hold off on new positions and adds today."} Index ${Math.round(s)}, below ${g.minReadinessToOpen}. Managing and closing is fine.`
        : `Index ${Math.round(s)}: fine to open or add.`,
    });
  } else rules.push({ id: "readiness", label: "Readiness to open", state: "off", detail: "Off" });

  if (g.minSleepHours > 0) {
    const night = c.health?.sleepHours, h = effectiveSleep(c.health), nap = Math.round(c.health?.napMin ?? 0);
    const short = h !== undefined && h < g.minSleepHours;
    const slept = night === undefined ? "" : `${night.toFixed(1)} h last night${nap ? ` + ${nap} min nap` : ""}`;
    rules.push({
      id: "sleep", label: `Sleep ${g.minSleepHours} h+ to open or add`,
      state: !short ? "ok" : entries ? "stop" : "warn",
      detail: h === undefined ? "No sleep data for last night" : short
        ? `${acted || "Hold off on new positions today."} ${slept}.`
        : `${slept}.`,
    });
  } else rules.push({ id: "sleep", label: "Sleep to open", state: "off", detail: "Off" });

  if (g.strainSignals > 0) {
    const s = c.signals ?? [];
    const hit = s.length >= g.strainSignals;
    rules.push({
      id: "strain", label: g.strainSignals === 1 ? "No sign of strain to open or add" : `Fewer than ${g.strainSignals} strain signals to open or add`,
      state: !hit ? "ok" : entries ? "stop" : "warn",
      detail: hit ? `${acted || "Hold off on new positions today."} ${listSignals(s)}: your body may be fighting something.`
        : s.length ? `${listSignals(s)}. Worth watching.` : c.health ? "Skin temperature, blood oxygen and breathing look normal." : "No overnight data yet.",
    });
  } else rules.push({ id: "strain", label: "Body signals", state: "off", detail: "Off" });

  if (g.maxDrawdownPct > 0) {
    const d = c.drawdown;
    const share = d.pct / g.maxDrawdownPct;
    rules.push({
      id: "drawdown", label: `Drawdown under ${g.maxDrawdownPct}%`,
      state: share >= 1 ? "stop" : share >= 0.7 ? "warn" : "ok",
      detail: d.amount < 0.005 ? "At your 90-day high." : `${money(d.amount)} (${pct(d.pct / 100, 1)}) below your 90-day high${d.peakAt ? ` of ${new Date(d.peakAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}.${share >= 1 ? " No new risk until you've reviewed." : ""}`,
    });
  } else rules.push({ id: "drawdown", label: "Drawdown limit", state: "off", detail: "Off" });

  if (g.maxLeverage > 0) {
    const lev = c.value > 0 ? c.exposure.notional / c.value : 0;
    rules.push({
      id: "leverage", label: `Exposure under ${g.maxLeverage}× account value`,
      state: lev > g.maxLeverage ? "stop" : lev >= g.maxLeverage * 0.8 ? "warn" : "ok",
      detail: c.exposure.notional ? `${lev.toFixed(2)}×: ${money(c.exposure.notional)} open on ${money(c.value)}.` : "No open perp positions.",
    });
  } else rules.push({ id: "leverage", label: "Exposure limit", state: "off", detail: "Off" });

  if (g.maxPositionPct > 0) {
    const big = c.exposure.largest;
    const share = big && c.value > 0 ? (big.notional / c.value) * 100 : 0;
    rules.push({
      id: "size", label: `Largest position under ${g.maxPositionPct}% of account`,
      state: share > g.maxPositionPct ? "stop" : share >= g.maxPositionPct * 0.8 ? "warn" : "ok",
      detail: big ? `${big.coin}: ${Math.round(share)}% of account value.` : "No open perp positions.",
    });
  } else rules.push({ id: "size", label: "Position size limit", state: "off", detail: "Off" });

  if (g.bigLossPct > 0 && g.coolOffDays > 0) {
    const b = c.bigLoss;
    const until = b ? b.closedAt + g.coolOffDays * 86_400_000 : 0;
    const reopened = b ? c.entriesToday.some((e) => e.t > b.closedAt) : false;
    rules.push({
      id: "cooloff", label: `${g.coolOffDays}-day pause after a ${g.bigLossPct}%+ loss`,
      state: !b ? "ok" : reopened ? "stop" : "warn",
      detail: !b ? `No loss of ${g.bigLossPct}% or more in the last ${g.coolOffDays} days.`
        : `${b.coin} closed at ${money(b.pnl, { sign: true })} (${pct(-b.share, 1)}). ${reopened ? "You've opened again since." : `Pause until ${new Date(until).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })}.`}`,
    });
  } else rules.push({ id: "cooloff", label: "Pause after a big loss", state: "off", detail: "Off" });

  const order: RuleState[] = ["off", "ok", "warn", "stop"];
  const state = rules.reduce<RuleState>((w, r) => (order.indexOf(r.state) > order.indexOf(w) ? r.state : w), "ok");
  const blocking = rules.filter((r) => r.state === "warn" || r.state === "stop");
  const holdOff = blocking.length > 0;
  const headline = !holdOff ? "Fine to open or add today" : state === "stop" ? "Stop adding risk" : "Hold off on new positions";
  return { rules, state, holdOff, headline };
}

export interface RuleBacktest {
  /** Result of all closed positions with a known opening day. */
  actual: number;
  /** Without the positions the rules would have held you back from. */
  withRules: number;
  skipped: number;
  skippedPnl: number;
  byReason: Record<"readiness" | "sleep" | "strain" | "cooloff", { n: number; pnl: number }>;
  positions: number;
}

/**
 * Replays your closed positions: a position opened on a hold-off morning (low index, short sleep or strain),
 * or within the cool-off after a big losing close, is one the rules would have kept you out of.
 * `valueAt` gives the account value at a time (to size "big" losses). It can't know what you'd
 * have done instead.
 */
export function backtestRules(g: Guardrails, trips: PositionTrip[], readiness: Map<ISODate, Readiness>, health: Map<ISODate, HealthDay>,
  dayOf: (ms: number) => ISODate, valueAt: (t: number) => number): RuleBacktest {
  const closed = trips.filter((t) => t.closedAt !== undefined && !t.partial).sort((a, b) => a.openedAt - b.openedAt);
  const byReason = { readiness: { n: 0, pnl: 0 }, sleep: { n: 0, pnl: 0 }, strain: { n: 0, pnl: 0 }, cooloff: { n: 0, pnl: 0 } };
  const bigLosses = closed.filter((t) => t.pnl < 0 && g.bigLossPct > 0 && -t.pnl >= (g.bigLossPct / 100) * Math.max(1, valueAt(t.closedAt!)));
  let actual = 0, kept = 0, skipped = 0, skippedPnl = 0;
  for (const t of closed) {
    actual += t.pnl;
    const day = dayOf(t.openedAt);
    let reason: "readiness" | "sleep" | "strain" | "cooloff" | null = holdOffReason(g, readiness.get(day), health.get(day), g.strainSignals > 0 ? bodySignals(day, health) : []);
    if (!reason && g.coolOffDays > 0 && bigLosses.some((b) => b.closedAt! <= t.openedAt && t.openedAt - b.closedAt! < g.coolOffDays * 86_400_000)) reason = "cooloff";
    if (reason) { skipped++; skippedPnl += t.pnl; byReason[reason].n++; byReason[reason].pnl += t.pnl; }
    else kept += t.pnl;
  }
  return { actual, withRules: kept, skipped, skippedPnl, byReason, positions: closed.length };
}
