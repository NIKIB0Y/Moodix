import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";
import { useStore } from "./store";
import { byDate, summarize, TREND_METRICS, type TrendSummary } from "../core/metrics";
import { readinessSeries, type Readiness } from "../core/readiness";
import { joinDays, forecastEdge, type JoinedDay, type EdgeForecast } from "../core/edge";
import { dailyTrading, tradeDate, type TradingDay } from "../core/trading";
import { evaluateGuardrails, type GuardrailReport } from "../core/guardrails";
import { buildInsights, type Insight } from "../core/insights";
import { today } from "../core/stats";
import type { HealthDay, ISODate, MetricKey, Trade } from "../core/types";

export interface Analytics {
  /** The day the dashboard describes: today, or the latest day with health data. */
  asOf: ISODate;
  isToday: boolean;
  todayHealth?: HealthDay;
  todayReadiness?: Readiness;
  todayTrades: Trade[];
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
  const { health, trades, checkins, settings } = useStore();

  const base = useMemo(() => {
    const now = today();
    const latest = health.length ? health[health.length - 1].date : now;
    const asOf = latest > now ? now : latest;
    const hmap = byDate(health);
    const readiness = readinessSeries(health, checkins);
    const joined = joinDays(health, trades, checkins);
    const tradingDays = [...dailyTrading(trades).values()].sort((a, b) => a.date.localeCompare(b.date));
    const trends = Object.fromEntries(TREND_METRICS.map((k) => [k, summarize(health, k, asOf)])) as Record<MetricKey, TrendSummary>;
    return { asOf, isToday: asOf === now, hmap, readiness, joined, tradingDays, trends };
  }, [health, trades, checkins]);

  const derived = useMemo(() => {
    const { asOf, hmap, readiness, joined, tradingDays } = base;
    const todayHealth = hmap.get(asOf);
    const todayReadiness = readiness.get(asOf);
    const todayTrades = trades.filter((t) => tradeDate(t) === today());
    // Forecast from history only: exclude today's own (unfinished) session.
    const history = joined.filter((j) => j.date < asOf);
    const forecast = forecastEdge(history, todayHealth, todayReadiness);
    const insights = buildInsights({ asOf, health, trades, checkins, joined: history, tradingDays, readiness });
    return { todayHealth, todayReadiness, todayTrades, forecast, insights };
  }, [base, health, trades, checkins]);

  const guardrails = useMemo(
    () => evaluateGuardrails(settings.guardrails, derived.todayReadiness, derived.todayHealth, derived.todayTrades),
    [settings.guardrails, derived],
  );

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
