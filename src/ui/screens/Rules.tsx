import { useMemo } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { backtestRules } from "../../core/guardrails";
import { accountSeries, pointAt } from "../../core/history";
import { MOOD_META } from "../../core/readiness";
import { toISODate } from "../../core/stats";
import { money, plural } from "../../core/format";
import { Badge, StateIcon, Widget, Stat } from "../kit";
import { Stepper } from "../controls";

export function RulesScreen() {
  const { settings, updateSettings, accounts, states } = useStore();
  const a = useAnalytics();
  const g = settings.guardrails;
  const set = (patch: Partial<typeof g>) => updateSettings({ guardrails: { ...g, ...patch } });
  const edge = useMemo(() => accounts.filter((x) => x.inEdge), [accounts]);
  const bt = useMemo(() => {
    const trips = edge.flatMap((x) => states[x.id]?.trips ?? []);
    const series = edge.map((x) => accountSeries(states[x.id]));
    const valueAt = (t: number) => series.reduce((s, ss) => s + (pointAt(ss, t)?.v ?? 0), 0);
    return backtestRules(g, trips, a.readiness, a.hmap, (ms) => toISODate(new Date(ms)), valueAt);
  }, [g, edge, states, a.readiness, a.hmap]);
  const diff = bt.withRules - bt.actual;
  const r = a.todayReadiness;
  const rep = a.guardrails;

  return (
    <div className="mx-stack">
      <header className="mx-intro">
        <h2 className="halo-display">When to take on new risk.</h2>
        <p>Moodix doesn't trade and doesn't tell you what to trade. These rules are about opening and adding to positions: hold off when you're not at your best, and step back after a drawdown or a big loss. Managing, reducing and closing what you hold is always fine.</p>
      </header>

      <div className="mx-grid mx-grid--2">
        <Widget white title="Today" badge={<Badge tone={rep.state === "stop" ? "neg" : rep.state === "warn" ? "neutral" : "pos"}>{rep.headline}</Badge>}>
          <ul className="halo-rows mx-rulelist">
            {rep.rules.map((x) => (
              <li key={x.id} className={`is-${x.state}`}>
                <StateIcon state={x.state} />
                <span className="grow"><b>{x.label}</b><small>{x.detail}</small></span>
              </li>
            ))}
          </ul>
          {r && <span className="mx-foot">This morning: {MOOD_META[r.mood].label}, index {Math.round(r.score)}.{edge.length ? ` Exposure and drawdown use ${edge.map((x) => x.label).join(", ")}.` : " Mark an account \"Count toward Edge and Rules\" for exposure and drawdown."}</span>}
        </Widget>

        <Widget title="On your history" badge={bt.positions ? <Badge value={diff}>{money(diff, { sign: true })}</Badge> : undefined}>
          {bt.positions ? (
            <>
              <p className="mx-lead">Of your {plural(bt.positions, "closed position")}, these rules would have kept you out of {bt.skipped}:</p>
              <div className="mx-stats">
                <Stat label="Actual" value={money(bt.actual, { sign: true })} />
                <Stat label="With rules" value={money(bt.withRules, { sign: true })} />
                <Stat label="Low-index mornings" value={bt.byReason.readiness.n} delta={<span className="mx-foot">{money(bt.byReason.readiness.pnl, { sign: true })}</span>} />
                <Stat label="Short nights" value={bt.byReason.sleep.n} delta={<span className="mx-foot">{money(bt.byReason.sleep.pnl, { sign: true })}</span>} />
                <Stat label="Strain signals" value={bt.byReason.strain.n} delta={<span className="mx-foot">{money(bt.byReason.strain.pnl, { sign: true })}</span>} />
                <Stat label="During a cool-off" value={bt.byReason.cooloff.n} delta={<span className="mx-foot">{money(bt.byReason.cooloff.pnl, { sign: true })}</span>} />
              </div>
              <span className="mx-foot">A replay of your own positions, judged by the morning you opened them. Results include fees and funding. It can't know what you'd have done instead.</span>
            </>
          ) : <p className="mx-lead">No closed positions with a known opening day yet in accounts marked "Count toward Edge and Rules".</p>}
        </Widget>
      </div>

      <Widget title="Your rules">
        <ul className="halo-rows mx-settings">
          <li>
            <span className="grow"><b>Readiness to open or add</b><small>Hold off on new positions and adds when the morning's Moodix index is below this</small></span>
            <Stepper label="minimum Moodix index" value={g.minReadinessToOpen} step={5} min={0} max={90} onChange={(v) => set({ minReadinessToOpen: v })} format={(v) => (v ? String(v) : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Sleep to open or add</b><small>Hold off after a night shorter than this. A nap that day counts, up to 90 minutes</small></span>
            <Stepper label="minimum sleep" value={g.minSleepHours} min={0} max={9} step={0.5} onChange={(v) => set({ minSleepHours: v })} format={(v) => (v ? `${v} h` : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Body signals</b><small>Hold off when this many show at once overnight: skin temperature +0.5 °C or more, blood oxygen or breathing rate clearly off your usual</small></span>
            <Stepper label="strain signals" value={g.strainSignals} min={0} max={3} step={1} onChange={(v) => set({ strainSignals: v })} format={(v) => (v ? (v === 1 ? "Any 1" : `${v} at once`) : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Drawdown limit</b><small>No new risk when P&L is this far below its 90-day high (share of account value; withdrawals don't count)</small></span>
            <Stepper label="drawdown limit" value={g.maxDrawdownPct} min={0} max={60} step={1} onChange={(v) => set({ maxDrawdownPct: v })} format={(v) => (v ? `${v}%` : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Exposure limit</b><small>Total size of open perp positions as a multiple of account value</small></span>
            <Stepper label="exposure limit" value={g.maxLeverage} min={0} max={20} step={0.5} onChange={(v) => set({ maxLeverage: v })} format={(v) => (v ? `${v}×` : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Largest position</b><small>One position's size as a share of account value</small></span>
            <Stepper label="largest position" value={g.maxPositionPct} min={0} max={300} step={5} onChange={(v) => set({ maxPositionPct: v })} format={(v) => (v ? `${v}%` : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Big loss</b><small>A closed position that lost at least this share of account value starts a pause</small></span>
            <Stepper label="big loss" value={g.bigLossPct} min={0} max={50} step={1} onChange={(v) => set({ bigLossPct: v })} format={(v) => (v ? `${v}%` : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Pause after a big loss</b><small>Days without opening new positions after one</small></span>
            <Stepper label="pause after a big loss" value={g.coolOffDays} min={0} max={14} step={1} onChange={(v) => set({ coolOffDays: v })} format={(v) => (v ? plural(v, "day") : "Off")} />
          </li>
        </ul>
      </Widget>
    </div>
  );
}
