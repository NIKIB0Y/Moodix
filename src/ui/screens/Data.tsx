import { useRef, useState, type ReactNode } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { useActions } from "../actions";
import { METRICS, TREND_METRICS, coverage } from "../../core/metrics";
import { longDate, pct, plural } from "../../core/format";
import { Badge, Widget } from "../kit";
import { GlassButton, Segmented, Sheet, Switch } from "../controls";
import { Icon, type IconName } from "../icons";

const CURRENCIES = ["USD", "EUR", "GBP", "CHF", "JPY", "AUD", "CAD"];

export function DataScreen() {
  const s = useStore();
  const a = useAnalytics();
  const actions = useActions();
  const restoreRef = useRef<HTMLInputElement>(null);
  const [confirmErase, setConfirmErase] = useState(false);
  const real = s.health.filter((d) => d.source !== "demo");
  const first = s.health[0]?.date, last = s.health.at(-1)?.date;

  const backup = () => {
    const blob = new Blob([s.exportBackup()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const el = document.createElement("a");
    el.href = url;
    el.download = `moodix-backup-${a.asOf}.json`;
    el.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="mx-stack">
      <div className="mx-grid mx-grid--2">
        <Widget title="Connections">
          <ul className="halo-rows">
            <Row icon="watch" tint="#111" title="Garmin Connect export" sub="The ZIP from Account › Data Management › Export your data, or any JSON inside it">
              <GlassButton small onClick={actions.pickFiles}>Import</GlassButton>
            </Row>
            <Row icon="pulse" tint="#0a5cf5" title="Garmin sync script" sub="tools/garmin_sync.py writes moodix-garmin.json with daily HRV, sleep, stress and Body Battery">
              <GlassButton small onClick={actions.pickFiles}>Import file</GlassButton>
            </Row>
            <Row icon="book" tint="#ff9f0a" title="Broker or platform CSV" sub="Trades with a date, symbol and P&L (or entry and exit prices). You confirm the columns.">
              <GlassButton small onClick={actions.pickFiles}>Import</GlassButton>
            </Row>
            <Row icon="sparkles" tint="#a99cf2" title="Demo data" sub={s.isDemo ? "On. Importing real data replaces it." : "180 generated days to explore with"}>
              <Switch label="Demo data" checked={s.isDemo} onChange={(on) => (on ? s.loadDemo() : s.clearDemo())} />
            </Row>
          </ul>
          <p className="mx-foot">You can also drop files anywhere on the window. Everything stays on this computer: Moodix makes no network requests with your data.</p>
        </Widget>

        <Widget title="What's here" badge={s.health.length ? <Badge tone="neutral">{plural(s.health.length, "day")}</Badge> : undefined}>
          <div className="mx-stats">
            <div className="mx-stat"><span className="mx-stat__label">Health days</span><span className="mx-stat__value">{s.health.length}</span><span className="mx-foot">{first ? `${longDate(first)} to ${longDate(last!)}` : "none"}</span></div>
            <div className="mx-stat"><span className="mx-stat__label">Trades</span><span className="mx-stat__value">{s.trades.length}</span><span className="mx-foot">{plural(a.tradingDays.length, "trading day")}</span></div>
            <div className="mx-stat"><span className="mx-stat__label">Check-ins</span><span className="mx-stat__value">{s.checkins.length}</span></div>
          </div>
          <div className="mx-coverage" aria-label="Coverage of each metric over the last 30 days">
            {TREND_METRICS.map((k) => {
              const c = coverage(s.health, k, a.asOf);
              return (
                <div key={k} className="mx-coverage__row">
                  <span>{METRICS[k].short}</span>
                  <span className="mx-coverage__track"><i style={{ width: `${c * 100}%` }} /></span>
                  <span className="mx-coverage__pct">{pct(c)}</span>
                </div>
              );
            })}
          </div>
          <span className="mx-foot">Share of the last 30 days with a value.{real.length === 0 && s.health.length ? " This is demo data." : ""}</span>
        </Widget>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="Preferences">
          <ul className="halo-rows">
            <Row icon="sun" tint="#636366" title="Appearance">
              <Segmented label="Appearance" value={s.settings.theme} onChange={(theme) => s.updateSettings({ theme })} options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} className="mx-seg--sm" />
            </Row>
            <Row icon="bars" tint="#1fb141" title="Account currency" sub="Used for P&L and loss limits">
              <select className="mx-select" value={s.settings.currency} onChange={(e) => s.updateSettings({ currency: e.target.value })} aria-label="Account currency">
                {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </Row>
          </ul>
        </Widget>

        <Widget title="Your data">
          <ul className="halo-rows">
            <Row icon="download" tint="#30c8a3" title="Back up" sub="Everything in one JSON file">
              <GlassButton small onClick={backup}>Export</GlassButton>
            </Row>
            <Row icon="upload" tint="#5e5ce6" title="Restore" sub="Replaces what's here with a backup">
              <GlassButton small onClick={() => restoreRef.current?.click()}>Choose file</GlassButton>
              <input ref={restoreRef} type="file" accept=".json" hidden onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try { await s.restoreBackup(await f.text()); actions.toast("Backup restored."); } catch (err) { actions.toast(err instanceof Error ? err.message : "Couldn't read that backup."); }
              }} />
            </Row>
            <Row icon="trash" tint="#ff453a" title="Erase everything" sub="Health data, trades, check-ins and settings">
              <GlassButton small onClick={() => setConfirmErase(true)}>Erase</GlassButton>
            </Row>
          </ul>
        </Widget>
      </div>

      <Widget title="Keyboard">
        <ul className="mx-keys">
          {[["Ctrl 1–5", "Switch screens"], ["Ctrl K", "Check in"], ["Ctrl N", "Log a trade"], ["Ctrl I", "Import files"], ["Ctrl ,", "Data & settings"], ["← →", "Read a focused chart"]].map(([k, v]) => <li key={k}><kbd>{k}</kbd>{v}</li>)}
        </ul>
      </Widget>

      <Sheet open={confirmErase} onClose={() => setConfirmErase(false)} title="Erase everything?" width={440}
        actions={<><button className="halo-btn halo-btn--gray halo-btn--pill" onClick={() => setConfirmErase(false)}>Keep my data</button>
          <button className="halo-btn halo-btn--pill mx-danger" onClick={async () => { await s.eraseAll(); setConfirmErase(false); }}>Erase</button></>}>
        <p className="mx-lead">This deletes {plural(s.health.length, "health day")}, {plural(s.trades.length, "trade")} and {plural(s.checkins.length, "check-in")} from this computer. It can't be undone. Export a backup first if you might want them back.</p>
      </Sheet>
    </div>
  );
}

function Row({ icon, tint, title, sub, children }: { icon: IconName; tint: string; title: string; sub?: string; children?: ReactNode }) {
  return (
    <li>
      <span className="halo-icon" style={{ background: tint }}><Icon name={icon} /></span>
      <span className="grow"><b>{title}</b>{sub && <small>{sub}</small>}</span>
      {children}
    </li>
  );
}
