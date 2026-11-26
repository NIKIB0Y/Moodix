import { useMemo } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { backtestRules, budgetShare } from "../../core/guardrails";
import { MOOD_META } from "../../core/readiness";
import { money, pct, plural } from "../../core/format";
import { Badge, StateIcon, Widget, Stat } from "../kit";
import { Stepper, Switch } from "../controls";
import { AreaLine } from "../charts/charts";

export function RulesScreen() {
  const { settings, updateSettings, trades } = useStore();
  const a = useAnalytics();
  const g = settings.guardrails;
  const set = (patch: Partial<typeof g>) => updateSettings({ guardrails: { ...g, ...patch } });
  const bt = useMemo(() => backtestRules(g, trades, a.readiness), [g, trades, a.readiness]);
  const diff = bt.withRules - bt.actual;
  const r = a.todayReadiness;
  const curve = useMemo(() => Array.from({ length: 81 }, (_, i) => {
    const s = 20 + i;
    return { key: String(s), title: `Index ${s}`, v: g.dailyLossLimit * (g.scaleWithReadiness ? budgetShare(s) : 1), display: money(g.dailyLossLimit * (g.scaleWithReadiness ? budgetShare(s) : 1)) };
  }), [g.dailyLossLimit, g.scaleWithReadiness]);

  return (
    <div className="mx-stack">
      <header className="mx-intro">
        <h2 className="halo-display">Rules you set, sized by your body.</h2>
        <p>Moodix doesn't trade and doesn't tell you what to trade. It keeps score of the rules you choose here, and scales your loss limit with how ready you are.</p>
      </header>

      <div className="mx-grid mx-grid--2">
        <Widget white title="Today" badge={<Badge tone={a.guardrails.state === "stop" ? "neg" : a.guardrails.state === "warn" ? "neutral" : "pos"}>{a.guardrails.state === "stop" ? "Stop for today" : a.guardrails.state === "warn" ? "Careful" : "On track"}</Badge>}>
          <ul className="halo-rows mx-rulelist">
            {a.guardrails.rules.map((x) => (
              <li key={x.id} className={`is-${x.state}`}>
                <StateIcon state={x.state} />
                <span className="grow"><b>{x.label}</b><small>{x.detail}</small></span>
              </li>
            ))}
          </ul>
          {r && <span className="mx-foot">Morning: {MOOD_META[r.mood].label}, index {Math.round(r.score)}.</span>}
        </Widget>

        <Widget title="On your history" badge={<Badge value={diff}>{money(diff, { sign: true })}</Badge>}>
          <p className="mx-lead">If these rules had been on for every day in your journal:</p>
          <div className="mx-stats">
            <Stat label="Actual" value={money(bt.actual, { sign: true })} />
            <Stat label="With rules" value={money(bt.withRules, { sign: true })} />
            <Stat label="Days cut short" value={bt.daysStopped} />
            <Stat label="Trades skipped" value={bt.tradesSkipped} delta={<span className="mx-foot">they made {money(bt.skippedPnl, { sign: true })}</span>} />
          </div>
          <span className="mx-foot">A replay of your own trades: after a rule says stop, the rest of that day's trades are left out. It can't know what you'd have done instead.</span>
        </Widget>
      </div>

      <Widget title="Your rules">
        <ul className="halo-rows mx-settings">
          <li>
            <span className="grow"><b>Daily loss limit</b><small>The most you're willing to lose on a normal day</small></span>
            <Stepper label="daily loss limit" value={g.dailyLossLimit} step={50} min={50} max={100000} onChange={(v) => set({ dailyLossLimit: v })} format={(v) => money(v)} />
          </li>
          <li>
            <span className="grow"><b>Scale with readiness</b><small>Full limit at index 80+, down to 40% at 30 or below</small></span>
            <Switch label="Scale loss limit with readiness" checked={g.scaleWithReadiness} onChange={(v) => set({ scaleWithReadiness: v })} />
          </li>
          <li>
            <span className="grow"><b>Losing streak stop</b><small>Done for the day after this many losses in a row (0 = off)</small></span>
            <Stepper label="losing streak stop" value={g.maxConsecutiveLosses} min={0} max={10} onChange={(v) => set({ maxConsecutiveLosses: v })} format={(v) => (v ? String(v) : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Trade cap on red days</b><small>Max trades when you wake up Stressed or Low (0 = off)</small></span>
            <Stepper label="trade cap on red days" value={g.maxTradesOnRedDays} min={0} max={20} onChange={(v) => set({ maxTradesOnRedDays: v })} format={(v) => (v ? String(v) : "Off")} />
          </li>
          <li>
            <span className="grow"><b>Sleep minimum</b><small>Warn when last night was shorter (0 = off)</small></span>
            <Stepper label="sleep minimum" value={g.minSleepHours} min={0} max={9} step={0.5} onChange={(v) => set({ minSleepHours: v })} format={(v) => (v ? `${v} h` : "Off")} />
          </li>
        </ul>
      </Widget>

      <Widget title="Loss limit by readiness" badge={r ? <span className="mx-foot">today: {money(a.guardrails.lossLimit)} ({pct(a.guardrails.budgetShare)})</span> : undefined}>
        <AreaLine data={curve} height={150} axis label="Daily loss limit at each Moodix index from 20 to 100" seriesLabel="Loss limit" />
        <span className="mx-foot">Across {plural(a.readiness.size, "morning")}, your index averaged {a.readiness.size ? Math.round([...a.readiness.values()].reduce((s, x) => s + x.score, 0) / a.readiness.size) : "–"}.</span>
      </Widget>
    </div>
  );
}
