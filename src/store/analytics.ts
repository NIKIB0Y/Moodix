import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";
import { useStore } from "./store";
import { byDate, fillLevels, summarize, TREND_METRICS, type TrendSummary } from "../core/metrics";
import { bodySignals, readinessSeries, type BodySignal, type Readiness } from "../core/readiness";
import { joinDays, forecastEdge, type JoinedDay, type EdgeForecast } from "../core/edge";
import { edgeDays, edgeTrades } from "../core/portfolio";
import { tradeDate, type TradingDay } from "../core/trading";
import { evaluateGuardrails, type GuardrailReport, type RuleContext } from "../core/guardrails";
import { buildInsights, type Insight } from "../core/insights";
import { today, toISODate } from "../core/stats";
import { entryDecisions } from "../core/positions";
import { accountSeries, pointAt, startOfDay, summarizeRange } from "../core/history";
import type { HealthDay, ISODate, MetricKey, Trade } from "../core/types";

export interface Analytics {
  /** The day the dashboard describes: today, or the latest day with health data. */
  asOf: ISODate;
  isToday: boolean;
  todayHealth?: HealthDay;
  todayReadiness?: Readiness;
  /** Overnight strain signals this morning. */
  todaySignals: BodySignal[];
  /** Health days with VO2 max and endurance carried forward between Garmin's updates. */
  health: HealthDay[];
  todayTrades: Trade[];
  /** Closed positions from accounts that count toward Edge. */
  trades: Trade[];
  /** P&L since midnight across Edge accounts (fees, funding and open positions included). */
  pnlToday: number;
  readiness: Map<ISODate, Readiness>;
  hmap: Map<ISODate, HealthDay>;
  joined: JoinedDay[];
  tradingDays: TradingDay[];
  forecast: EdgeForecast | null;
  guardrails: GuardrailReport;
  insights: Insight[];
  trends: Record<MetricKey, TrendSummary>;
}

function useComputeAnalytics(): Analytics {
  const { health: stored, checkins, settings, accounts, states } = useStore();
  const health = useMemo(() => fillLevels(stored), [stored]);
  const trades = useMemo(() => edgeTrades(accounts, states), [accounts, states]);
  const days = useMemo(() => edgeDays(accounts, states), [accounts, states]);

  const base = useMemo(() => {
    const now = today();
    const latest = health.length ? health[health.length - 1].date : now;
    const asOf = latest > now ? now : latest;
    const hmap = byDate(health);
    const readiness = readinessSeries(health, checkins);
    const joined = joinDays(health, days, checkins);
    const tradingDays = days;
    const trends = Object.fromEntries(TREND_METRICS.map((k) => [k, summarize(health, k, asOf)])) as Record<MetricKey, TrendSummary>;
    return { asOf, isToday: asOf === now, hmap, readiness, joined, tradingDays, trends, health };
  }, [health, days, checkins]);

  const derived = useMemo(() => {
    const { asOf, hmap, readiness, joined, tradingDays } = base;
    const todayHealth = hmap.get(asOf);
    const todayReadiness = readiness.get(asOf);
    const todaySignals = bodySignals(asOf, hmap);
    const todayTrades = trades.filter((t) => tradeDate(t) === today());
    const edge = accounts.filter((x) => x.inEdge);
    const pnlToday = edge.length ? summarizeRange(edge, states, startOfDay(today()), Date.now(), 24).pnl : 0;
    // Forecast from history only: exclude today's own (unfinished) session.
    const history = joined.filter((j) => j.date < asOf);
    const forecast = forecastEdge(history, todayHealth, todayReadiness);
    const insights = buildInsights({ asOf, health, trades, checkins, joined: history, tradingDays, readiness });
    return { todayHealth, todayReadiness, todaySignals, todayTrades, pnlToday, forecast, insights, trades };
  }, [base, health, trades, checkins, days, accounts, states]);

  const ruleCtx = useMemo((): RuleContext => {
    const now = Date.now();
    const DAY = 86_400_000;
    const g = settings.guardrails;
    const edge = accounts.filter((x) => x.inEdge);
    const trips = edge.flatMap((x) => states[x.id]?.trips ?? []);
    const day = (ms: number) => toISODate(new Date(ms));
    const entriesToday = entryDecisions(trips, day).filter((e) => e.date === today()).map((e) => ({ coin: e.trip.coin, kind: e.kind, t: e.t }));
    const value = edge.reduce((s, x) => s + (states[x.id]?.value ?? 0), 0);
    // Drawdown from P&L, not value, so withdrawals never look like losses.
    const r = summarizeRange(edge, states, now - 90 * DAY, now, 360);
    let peak = 0, peakIdx = -1;
    r.rows.forEach((row, i) => { if (row.pnl >= peak) { peak = row.pnl; peakIdx = i; } });
    const amount = Math.max(0, peak - (r.rows.at(-1)?.pnl ?? 0));
    const peakValue = peakIdx >= 0 ? r.rows[peakIdx].value : value;
    const positions = edge.flatMap((x) => states[x.id]?.positions ?? []);
    const notional = positions.reduce((s, p) => s + Math.abs(p.value ?? 0), 0);
    const largest = positions.reduce<{ coin: string; notional: number } | undefined>((m, p) => (Math.abs(p.value ?? 0) > (m?.notional ?? 0) ? { coin: p.coin, notional: Math.abs(p.value ?? 0) } : m), undefined);
    const big = edge.flatMap((x) => (states[x.id]?.trips ?? []).filter((t) => t.closedAt !== undefined && t.pnl < 0 && now - t.closedAt < g.coolOffDays * DAY).map((t) => {
      const at = pointAt(accountSeries(states[x.id]), t.closedAt!)?.v ?? value;
      return { coin: t.coin, pnl: t.pnl, share: -t.pnl / Math.max(1, at), closedAt: t.closedAt! };
    })).filter((b) => g.bigLossPct > 0 && b.share * 100 >= g.bigLossPct).sort((x, y) => y.closedAt - x.closedAt)[0];
    return {
      readiness: derived.todayReadiness, health: derived.todayHealth, signals: derived.todaySignals, entriesToday, value,
      drawdown: { amount, pct: peakValue > 0 ? (amount / peakValue) * 100 : 0, peakAt: amount > 0 && peakIdx >= 0 ? r.rows[peakIdx].t : undefined },
      exposure: { notional, largest }, bigLoss: big, now,
    };
  }, [settings.guardrails, accounts, states, derived]);
  const guardrails = useMemo(() => evaluateGuardrails(settings.guardrails, ruleCtx), [settings.guardrails, ruleCtx]);

  return { ...base, ...derived, guardrails };
}

const Ctx = createContext<Analytics | null>(null);

/** Computes the analytics once for the whole app. */
export function AnalyticsProvider({ children }: { children: ReactNode }) {
  const a = useComputeAnalytics();
  return createElement(Ctx.Provider, { value: a }, children);
}

export function useAnalytics(): Analytics {
  const a = useContext(Ctx);
  if (!a) throw new Error("useAnalytics outside AnalyticsProvider");
  return a;
}
