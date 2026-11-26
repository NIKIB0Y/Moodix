import type { Guardrails, HealthDay, Trade } from "./types";
import type { Readiness } from "./readiness";
import { clamp } from "./stats";
import { sortTrades } from "./trading";
import { money } from "./format";

export type RuleState = "ok" | "warn" | "stop" | "off";

export interface RuleStatus {
  id: string;
  label: string;
  state: RuleState;
  detail: string;
}

export interface GuardrailReport {
  /** Today's loss limit after readiness scaling. */
  lossLimit: number;
  /** 0–1 share of the normal limit. */
  budgetShare: number;
  pnlToday: number;
  /** How much of today's loss limit has been used, 0–1+. */
  used: number;
  rules: RuleStatus[];
  /** Overall: the worst rule state. */
  state: RuleState;
}

/**
 * Readiness → share of your normal daily loss limit.
 * 80+ → 100%, 50 → 70%, 30 or below → 40%. Linear in between.
 */
export function budgetShare(score: number | undefined): number {
  if (score === undefined) return 1;
  if (score >= 80) return 1;
  if (score <= 30) return 0.4;
  return clamp(0.4 + ((score - 30) / 50) * 0.6, 0.4, 1);
}

export function evaluateGuardrails(g: Guardrails, readiness: Readiness | undefined, health: HealthDay | undefined, todaysTrades: Trade[]): GuardrailReport {
  const share = g.scaleWithReadiness ? budgetShare(readiness?.score) : 1;
  const lossLimit = Math.round(g.dailyLossLimit * share);
  const sorted = sortTrades(todaysTrades);
  const pnl = sorted.reduce((s, t) => s + t.pnl, 0);
  const used = pnl < 0 ? -pnl / Math.max(lossLimit, 1) : 0;
  const rules: RuleStatus[] = [];

  rules.push({
    id: "loss",
    label: "Daily loss limit",
    state: used >= 1 ? "stop" : used >= 0.7 ? "warn" : "ok",
    detail: used >= 1
      ? `Limit of ${money(lossLimit)} reached. Done for today.`
      : `${money(Math.max(0, lossLimit + Math.min(0, pnl)))} of ${money(lossLimit)} left${share < 1 ? ` (${Math.round(share * 100)}% of normal)` : ""}`,
  });

  if (g.maxConsecutiveLosses > 0) {
    let run = 0;
    for (const t of sorted) run = t.pnl < 0 ? run + 1 : t.pnl > 0 ? 0 : run;
    rules.push({
      id: "streak",
      label: `Stop after ${g.maxConsecutiveLosses} losses in a row`,
      state: run >= g.maxConsecutiveLosses ? "stop" : run === g.maxConsecutiveLosses - 1 && run > 0 ? "warn" : "ok",
      detail: run ? `${run} loss${run > 1 ? "es" : ""} in a row right now` : "No losing streak",
    });
  } else rules.push({ id: "streak", label: "Losing-streak stop", state: "off", detail: "Off" });

  if (g.maxTradesOnRedDays > 0) {
    const red = readiness && (readiness.mood === "stressed" || readiness.mood === "low");
    const n = sorted.length;
    rules.push({
      id: "count",
      label: `Max ${g.maxTradesOnRedDays} trades on Stressed or Low days`,
      state: !red ? "ok" : n >= g.maxTradesOnRedDays ? "stop" : n === g.maxTradesOnRedDays - 1 ? "warn" : "ok",
      detail: red ? `${n} of ${g.maxTradesOnRedDays} trades used` : "Doesn't apply today",
    });
  } else rules.push({ id: "count", label: "Trade cap on red days", state: "off", detail: "Off" });

  if (g.minSleepHours > 0) {
    const h = health?.sleepHours;
    rules.push({
      id: "sleep",
      label: `Sleep at least ${g.minSleepHours} h`,
      state: h === undefined ? "ok" : h < g.minSleepHours ? "warn" : "ok",
      detail: h === undefined ? "No sleep data for last night" : `${h.toFixed(1)} h last night`,
    });
  } else rules.push({ id: "sleep", label: "Sleep minimum", state: "off", detail: "Off" });

  const order: RuleState[] = ["off", "ok", "warn", "stop"];
  const state = rules.reduce<RuleState>((w, r) => (order.indexOf(r.state) > order.indexOf(w) ? r.state : w), "ok");
  return { lossLimit, budgetShare: share, pnlToday: pnl, used, rules, state };
}

export interface RuleBacktest {
  actual: number;
  withRules: number;
  /** Trading days where a rule would have stopped you early. */
  daysStopped: number;
  tradesSkipped: number;
  /** P&L of the trades that would have been skipped. */
  skippedPnl: number;
}

/**
 * Replays your journal with your rules switched on: on each day, trades after
 * a rule would have said "stop" are dropped. Uses that morning's readiness.
 */
export function backtestRules(g: Guardrails, trades: Trade[], readinessByDate: Map<string, Readiness>): RuleBacktest {
  const byDay = new Map<string, Trade[]>();
  for (const t of sortTrades(trades)) {
    const d = (t.closedAt ?? t.openedAt).slice(0, 10);
    (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(t);
  }
  let actual = 0, kept = 0, daysStopped = 0, skipped = 0, skippedPnl = 0;
  for (const [date, ts] of byDay) {
    const r = readinessByDate.get(date);
    const limit = g.dailyLossLimit * (g.scaleWithReadiness ? budgetShare(r?.score) : 1);
    const red = r && (r.mood === "stressed" || r.mood === "low");
    let pnl = 0, run = 0, n = 0, stopped = false;
    for (const t of ts) {
      actual += t.pnl;
      if (stopped) { skipped++; skippedPnl += t.pnl; continue; }
      pnl += t.pnl; kept += t.pnl; n++;
      run = t.pnl < 0 ? run + 1 : t.pnl > 0 ? 0 : run;
      if (pnl <= -limit || (g.maxConsecutiveLosses > 0 && run >= g.maxConsecutiveLosses) || (red && g.maxTradesOnRedDays > 0 && n >= g.maxTradesOnRedDays)) stopped = true;
    }
    if (stopped && ts.length > n) daysStopped++;
  }
  return { actual, withRules: kept, daysStopped, tradesSkipped: skipped, skippedPnl };
}
