import { useMemo, useState } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { useActions } from "../actions";
import { equityCurve, overtradingDays, sortTrades, tiltReport, tradeDate, tradeStats } from "../../core/trading";
import { MOOD_META } from "../../core/readiness";
import { addDays } from "../../core/stats";
import { longDate, money, pct, plural } from "../../core/format";
import { Badge, Empty, MoodDot, Stat, Widget } from "../kit";
import { GlassButton, Segmented } from "../controls";
import { AreaLine, PnlBars } from "../charts/charts";
import { ChartFrame } from "../charts/base";
import { Icon } from "../icons";
import type { Trade } from "../../core/types";

type Range = "30" | "90" | "all";

export function JournalScreen() {
  const { trades, deleteTrade } = useStore();
  const a = useAnalytics();
  const actions = useActions();
  const [range, setRange] = useState<Range>("90");
  const [shown, setShown] = useState(12);
  const [table, setTable] = useState(false);

  const lastDate = useMemo(() => trades.reduce((m, t) => (tradeDate(t) > m ? tradeDate(t) : m), a.asOf), [trades, a.asOf]);
  const from = range === "all" ? "0000" : addDays(lastDate, -Number(range) + 1);
  const scoped = useMemo(() => trades.filter((t) => tradeDate(t) >= from), [trades, from]);
  const st = tradeStats(scoped);
  const eq = equityCurve(scoped);
  const days = a.tradingDays.filter((d) => d.date >= from);
  const tilt = tiltReport(scoped);
  const ot = days.length >= 10 ? overtradingDays(days) : null;

  const grouped = useMemo(() => {
    const m = new Map<string, Trade[]>();
    for (const t of sortTrades(scoped).reverse()) {
      const d = tradeDate(t);
      (m.get(d) ?? m.set(d, []).get(d)!).push(t);
    }
    return [...m.entries()];
  }, [scoped]);

  if (!trades.length) {
    return (
      <Empty icon="book" title="Your journal is empty" action={<div className="mx-row-gap"><GlassButton icon="upload" onClick={actions.pickFiles}>Import broker CSV</GlassButton><GlassButton icon="plus" onClick={actions.logTrade}>Log a trade</GlassButton></div>}>
        Moodix reads trade exports from most brokers and platforms. It only reads them. It never connects to a broker or places orders.
      </Empty>
    );
  }

  return (
    <div className="mx-stack">
      <div className="mx-filters">
        <Segmented label="Date range" value={range} onChange={setRange} options={[{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "all", label: "All" }]} className="mx-seg--range" />
        <span className="mx-filters__spacer" />
        <GlassButton small icon="upload" onClick={actions.pickFiles}>Import CSV</GlassButton>
        <GlassButton small icon="plus" onClick={actions.logTrade}>Log trade</GlassButton>
      </div>

      <div className="mx-stats mx-stats--tiles">
        <Stat label="Net P&L" value={money(st.net, { sign: true })} delta={<Badge value={st.net}>{plural(st.days, "day")}</Badge>} />
        <Stat label="Win rate" value={pct(st.winRate)} delta={<span className="mx-foot">{plural(st.trades, "trade")}</span>} />
        <Stat label="Profit factor" value={Number.isFinite(st.profitFactor) ? st.profitFactor.toFixed(2) : "–"} hint="Gross wins divided by gross losses" />
        <Stat label="Per trade" value={money(st.expectancy, { sign: true })} delta={<span className="mx-foot">win {money(st.avgWin)} · loss {money(st.avgLoss)}</span>} />
        <Stat label="Max drawdown" value={money(-st.maxDrawdown)} hint="Largest drop from a running peak" />
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="Equity" action={<GlassButton small icon="table" label={table ? "Show charts" : "Show as table"} onClick={() => setTable((v) => !v)} />}>
          <ChartFrame showTable={table} caption="Cumulative P&L by day" table={{ head: ["Date", "Day P&L", "Cumulative"], rows: [...eq].reverse().map((e) => [longDate(e.date), money(e.pnl, { sign: true }), money(e.equity, { sign: true })]) }}>
            <AreaLine data={eq.map((e) => ({ key: e.date, title: longDate(e.date), v: e.equity, display: money(e.equity, { sign: true }) }))} height={200} axis zero label="Cumulative P&L" seriesLabel="Cumulative" />
          </ChartFrame>
        </Widget>
        <Widget title="Daily P&L" badge={<span className="mx-foot">mood in the tooltip</span>}>
          {table ? (
            <ChartFrame showTable caption="Daily P&L with morning mood" table={{ head: ["Date", "P&L", "Trades", "Mood"], rows: [...days].reverse().map((d) => [longDate(d.date), money(d.pnl, { sign: true }), d.trades, a.readiness.get(d.date) ? MOOD_META[a.readiness.get(d.date)!.mood].label : "–"]) }}>{null}</ChartFrame>
          ) : (
            <PnlBars axis height={200} label="Daily P&L" data={days.map((d) => {
              const r = a.readiness.get(d.date);
              return { key: d.date, title: longDate(d.date), v: d.pnl, display: money(d.pnl, { sign: true }), extra: [{ label: "trades", value: String(d.trades) }, ...(r ? [{ label: "morning", value: `${MOOD_META[r.mood].label} ${Math.round(r.score)}` }] : [])] };
            })} />
          )}
        </Widget>
      </div>

      <Widget title="After a loss" badge={tilt.sizeAfterLoss >= 1.2 ? <Badge tone="neg">Sizing up</Badge> : tilt.revengeTrades.length >= 5 && tilt.revengePnl < 0 ? <Badge tone="neg">Fast re-entries</Badge> : tilt.samples ? <Badge tone="pos">Steady</Badge> : undefined}>
        {tilt.samples >= 8 ? (
          <div className="mx-stats">
            <Stat label="Next trade size" value={`${tilt.sizeAfterLoss.toFixed(2)}×`} hint="Average size of the trade after a loss, compared with the trade after a win" delta={<span className="mx-foot">vs after a win</span>} />
            <Stat label="Time to re-enter" value={Number.isFinite(tilt.gapAfterLoss) ? Math.round(tilt.gapAfterLoss) : "–"} unit="min" delta={<span className="mx-foot">{Number.isFinite(tilt.gapAfterWin) ? `${Math.round(tilt.gapAfterWin)} min after a win` : ""}</span>} />
            <Stat label="Win rate after a loss" value={pct(tilt.winRateAfterLoss)} delta={<span className="mx-foot">{pct(tilt.winRateAfterWin)} after a win</span>} />
            <Stat label="Fast, bigger re-entries" value={tilt.revengeTrades.length} delta={<Badge value={tilt.revengePnl}>{money(tilt.revengePnl, { sign: true })}</Badge>} hint="Within 10 minutes of a loss, at least 1.3× the size" />
            {ot && <Stat label={`Days with ${ot.threshold + 1}+ trades`} value={ot.days.length} delta={<Badge value={ot.avgPnl}>{money(ot.avgPnl, { sign: true })} avg</Badge>} hint={`Other days average ${money(ot.normalAvgPnl, { sign: true })}`} />}
          </div>
        ) : <Empty title="Not enough trades in this range">Needs a few days with more than one trade.</Empty>}
      </Widget>

      <section className="mx-daylist" aria-label="Trades by day">
        {grouped.slice(0, shown).map(([date, ts]) => {
          const pnl = ts.reduce((s, t) => s + t.pnl, 0);
          const r = a.readiness.get(date);
          return (
            <div key={date} className="mx-day">
              <header>
                <b>{longDate(date)}</b>
                {r && <span className="mx-day__mood"><MoodDot mood={r.mood} />{MOOD_META[r.mood].label} · {Math.round(r.score)}</span>}
                <span className="mx-filters__spacer" />
                <Badge value={pnl}>{money(pnl, { sign: true })}</Badge>
              </header>
              <ul className="halo-rows mx-trades">
                {ts.map((t) => (
                  <li key={t.id}>
                    <span className="mx-trade__sym">{t.symbol}</span>
                    <span className={`mx-side mx-side--${t.side}`}>{t.side === "long" ? "Long" : "Short"}</span>
                    <span className="mx-trade__meta">{t.qty} @ {t.entry ?? "–"}{t.exit !== undefined ? ` → ${t.exit}` : ""}</span>
                    <span className="mx-trade__time">{t.openedAt.slice(11, 16)}</span>
                    {t.followedPlan === false && <span className="mx-flag" title="Marked as off-plan"><Icon name="warn" size={14} />Off plan</span>}
                    <span className="grow" />
                    <span className={`mx-trade__pnl ${t.pnl >= 0 ? "pos" : "neg"}`}>{money(t.pnl, { sign: true, cents: true })}</span>
                    {t.source === "manual" && <button className="mx-iconlink" aria-label={`Delete ${t.symbol} trade`} onClick={() => deleteTrade(t.id)}><Icon name="trash" size={16} /></button>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        {grouped.length > shown && <div className="mx-more"><GlassButton onClick={() => setShown((n) => n + 20)}>Show more days</GlassButton></div>}
      </section>
    </div>
  );
}
