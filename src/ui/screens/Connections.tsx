import { useRef } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { bridge } from "../../store/bridge";
import { useActions } from "../actions";
import { METRICS, TREND_METRICS, coverage } from "../../core/metrics";
import { ACCOUNT_KINDS } from "../../core/portfolio";
import { longDate, pct, plural } from "../../core/format";
import { Badge, Widget } from "../kit";
import { GlassButton, Switch } from "../controls";
import { Icon, type IconName } from "../icons";
import { timeAgo } from "./Portfolio";

export function ConnectionsScreen({ onGarmin, onAdd }: { onGarmin(): void; onAdd(): void }) {
  const s = useStore();
  const a = useAnalytics();
  const actions = useActions();
  const fileRef = useRef<HTMLInputElement>(null);
  const g = s.garmin;
  const first = s.health[0]?.date, last = s.health.at(-1)?.date;

  return (
    <div className="mx-stack">
      <div className="mx-grid mx-grid--2">
        <Widget title="Garmin" badge={g.connected ? <Badge tone={g.error ? "neg" : "pos"}>{g.error ? "Problem" : "Connected"}</Badge> : <Badge tone="neutral">Not connected</Badge>}>
          <ul className="halo-rows">
            <Row icon="watch" tint="#111" title={g.connected ? (g.displayName ?? g.email ?? "Garmin Connect") : "Garmin Connect"}
              sub={g.connected ? `${g.email ?? ""}${g.lastSync ? ` · synced ${timeAgo(g.lastSync)}` : " · first sync running"}` : "HRV, sleep and naps, stress, Body Battery, SpO2, skin temperature, VO2 max, endurance score and your activities, synced automatically."}>
              {g.connected
                ? <><GlassButton small onClick={() => bridge.syncNow({ garmin: true })} disabled={s.sync.running}>Sync</GlassButton><GlassButton small onClick={() => bridge.garminDisconnect()}>Disconnect</GlassButton></>
                : <GlassButton small prominent onClick={onGarmin}>Connect</GlassButton>}
            </Row>
          </ul>
          {g.error && <div className="mx-callout mx-callout--warn"><b>Garmin sync</b><span>{g.error}</span></div>}
          <p className="mx-foot">Moodix syncs every {s.settings.syncEveryHours} h while unlocked and refreshes the last 3 days each time. Your Garmin password is never stored, only a sign-in token inside the encrypted vault. {s.settings.network.tor === "off" ? "" : s.settings.network.garminDirect ? "Garmin connects directly (set in Security); everything else uses Tor." : "Garmin is set to go through Tor, which Garmin blocks. To sync Garmin, let Garmin alone connect directly in Security."}</p>
          <div className="mx-coverage" aria-label="Coverage of each metric over the last 30 days" title="Share of the last 30 days with a value. Metrics at 0% aren't recorded by your watch, or the feature is off on it.">
            {TREND_METRICS.map((k) => {
              const c = coverage(a.health, k, a.asOf);
              return (
                <div key={k} className="mx-coverage__row">
                  <span>{METRICS[k].short}</span>
                  <span className="mx-coverage__track"><i style={{ width: `${c * 100}%` }} /></span>
                  <span className="mx-coverage__pct">{pct(c)}</span>
                </div>
              );
            })}
          </div>
          <span className="mx-foot">{s.health.length ? `${plural(s.health.length, "day")} of health data, ${longDate(first!)} to ${longDate(last!)}.` : "No health data yet."}</span>
        </Widget>

        <Widget title="Wallets and DEX accounts" action={<GlassButton small icon="plus" onClick={onAdd}>Add</GlassButton>}>
          {s.accounts.length ? (
            <ul className="halo-rows">
              {s.accounts.map((x) => {
                const st = s.states[x.id];
                return (
                  <Row key={x.id} icon="bars" tint={x.demo ? "#a99cf2" : "#0a5cf5"} title={x.label}
                    sub={`${ACCOUNT_KINDS.find((k) => k.kind === x.kind)?.name}${x.inEdge ? " · counts toward Edge" : ""} · ${st?.error ? `problem: ${st.error}` : st?.syncedAt ? `synced ${timeAgo(st.syncedAt)}` : x.demo ? "demo" : "waiting to sync"}`}>
                    <a className="mx-iconlink" href="#/portfolio" aria-label={`Open ${x.label}`}><Icon name="chevron" size={16} /></a>
                  </Row>
                );
              })}
            </ul>
          ) : <p className="mx-lead">No accounts yet. Add Hyperliquid, dYdX, or a wallet on Ethereum and other EVM chains, Bitcoin or Solana.</p>}
          <p className="mx-foot">Read-only: public addresses, no keys. {s.settings.network.tor !== "off" ? "Each address syncs over its own Tor circuit, in random order with random pauses, so providers can't link your addresses." : "Turn on Tor in Security to hide your IP and keep providers from linking your addresses."}</p>
        </Widget>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="Demo">
          <ul className="halo-rows">
            <Row icon="sparkles" tint="#a99cf2" title="Demo data" sub={s.isDemo ? "On: a demo perps account, a demo wallet and 180 days of health data." : "Explore the app with generated data. Real data is never mixed in."}>
              <Switch label="Demo data" checked={s.isDemo} onChange={(on) => s.setDemo(on)} />
            </Row>
          </ul>
        </Widget>
        <Widget title="Import a file instead">
          <ul className="halo-rows">
            <Row icon="upload" tint="#636366" title="Garmin export or health CSV" sub="Only needed if Garmin blocks sign-in. Use the ZIP from Garmin Connect › Data Management › Export your data.">
              <GlassButton small onClick={() => fileRef.current?.click()}>Choose file</GlassButton>
              <input ref={fileRef} type="file" multiple accept=".zip,.json,.csv" hidden onChange={(e) => { actions.handleFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            </Row>
          </ul>
        </Widget>
      </div>
    </div>
  );
}

export function Row({ icon, tint, title, sub, children }: { icon: IconName; tint: string; title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <li>
      <span className="halo-icon" style={{ background: tint }}><Icon name={icon} /></span>
      <span className="grow"><b>{title}</b>{sub && <small>{sub}</small>}</span>
      {children}
    </li>
  );
}
