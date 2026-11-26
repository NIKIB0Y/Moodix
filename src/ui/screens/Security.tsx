import { useEffect, useState } from "react";
import { useStore } from "../../store/store";
import { bridge, errText, DEVICE } from "../../store/bridge";
import { useActions } from "../actions";
import { Badge, Widget } from "../kit";
import { GlassButton, Segmented, Switch } from "../controls";
import { Row } from "./Connections";
import type { TorMode } from "../../core/types";

export function SecurityScreen({ onChangePassword, onErase, onRestore }: { onChangePassword(): void; onErase(): void; onRestore(): void }) {
  const s = useStore();
  const actions = useActions();
  const n = s.settings.network;
  const [ext, setExt] = useState(n.externalSocks);
  const [rpc, setRpc] = useState(n.solanaRpc ?? "");
  const [test, setTest] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => { setExt(n.externalSocks); setRpc(n.solanaRpc ?? ""); }, [n.externalSocks, n.solanaRpc]);
  const setNet = (p: Partial<typeof n>) => s.updateSettings({ network: { ...n, ...p } }).catch((e) => actions.toast(errText(e)));
  const net = s.net;
  const stateBadge = net.state === "ready" ? <Badge tone="pos">Connected</Badge> : net.state === "direct" ? <Badge tone="neutral">Tor off</Badge>
    : net.state === "starting" ? <Badge tone="neutral">Connecting {net.progress ?? 0}%</Badge> : <Badge tone="neg">{net.state === "blocked" ? "Blocked" : "Not connected"}</Badge>;

  return (
    <div className="mx-stack">
      <div className="mx-grid mx-grid--2">
        <Widget white title="Tor" badge={stateBadge}>
          <p className="mx-lead">With Tor on, every connection Moodix makes goes through Tor. If Tor isn't connected, nothing goes out at all: there is no fallback to a direct connection.</p>
          <Segmented<TorMode> label="Tor mode" value={n.tor} onChange={(tor) => setNet({ tor })}
            options={[{ value: "off", label: "Off" }, { value: "builtin", label: "Built-in Tor" }, { value: "external", label: "Existing Tor" }]} className="mx-seg--wide" />
          {n.tor === "builtin" && <p className="mx-foot">Moodix runs its own private Tor, separate from any Tor service or Tor Browser on this {DEVICE}, on a random local port.</p>}
          {n.tor === "external" && (
            <form className="mx-inline-form" onSubmit={(e) => { e.preventDefault(); setNet({ externalSocks: ext.trim() }); }}>
              <input className="halo-field mx-mono" value={ext} onChange={(e) => setExt(e.target.value)} aria-label="Tor SOCKS address" placeholder="127.0.0.1:9050" />
              <GlassButton small type="submit">Use</GlassButton>
            </form>
          )}
          {n.tor !== "off" && (
            <ul className="halo-rows mx-settings">
              <li>
                <span className="grow"><b>Connect to Garmin without Tor</b><small>Garmin blocks all Tor traffic, so Garmin sync needs this. With it on, only Garmin's servers are reached directly (they see your IP); wallets, DEX accounts and prices still go only through Tor.</small></span>
                <Switch label="Connect to Garmin without Tor" checked={!!n.garminDirect} onChange={(garminDirect) => setNet({ garminDirect })} />
              </li>
            </ul>
          )}
          {n.tor !== "off" && (
            <div className="mx-torstatus">
              <div className="mx-torstatus__bar"><i style={{ width: `${net.state === "ready" ? 100 : net.progress ?? 0}%` }} /></div>
              <span className="mx-foot">{net.message ?? ""}</span>
            </div>
          )}
          <div className="mx-row-gap mx-row-gap--start">
            <GlassButton small icon="shield" disabled={testing || (net.state !== "ready" && net.state !== "direct")} onClick={async () => {
              setTesting(true); setTest(null);
              try {
                const r = await bridge.netTest();
                setTest(r.isTor ? `Checked with check.torproject.org: traffic exits through Tor (${r.ip}).` : r.message ?? `Not using Tor: check.torproject.org sees ${r.ip}.`);
              } catch (e) { setTest(errText(e)); } finally { setTesting(false); }
            }}>{testing ? "Testing…" : "Test connection"}</GlassButton>
            {n.tor !== "off" && <GlassButton small icon="replay" onClick={() => bridge.newIdentity().then(() => actions.toast("New Tor circuits for everything from now on."))}>New circuits</GlassButton>}
            {net.state === "error" && <GlassButton small onClick={() => bridge.netRetry()}>Retry</GlassButton>}
          </div>
          {test && <p className="mx-foot">{test}</p>}
          {s.violations.length > 0 && (
            <div className="mx-callout mx-callout--warn"><b>Blocked connection attempts</b><span>{s.violations.slice(-3).join(" · ")}</span></div>
          )}
        </Widget>

        <Widget title="Lock">
          <ul className="halo-rows mx-settings">
            <li>
              <span className="grow"><b>Lock after inactivity</b><small>{`The key is wiped from memory and the ${bridge.android ? "screen" : "window"} reloads.`}</small></span>
              <Segmented label="Auto-lock" value={String(s.settings.security.autoLockMinutes)} onChange={(v) => s.updateSettings({ security: { ...s.settings.security, autoLockMinutes: Number(v) } })}
                options={[{ value: "5", label: "5 min" }, { value: "15", label: "15 min" }, { value: "60", label: "1 h" }, { value: "0", label: "Never" }]} className="mx-seg--sm" />
            </li>
            <li>
              <span className="grow"><b>Lock with the screen</b><small>{bridge.android ? "When the phone's screen turns off." : "Also when the computer goes to sleep."}</small></span>
              <Switch label="Lock with the screen" checked={s.settings.security.lockOnSleep} onChange={(v) => s.updateSettings({ security: { ...s.settings.security, lockOnSleep: v } })} />
            </li>
            <li>
              <span className="grow"><b>Password</b><small>Changing it re-encrypts the vault with a new key and salt.</small></span>
              <GlassButton small onClick={onChangePassword}>Change</GlassButton>
            </li>
            <li>
              <span className="grow"><b>Lock now</b>{bridge.desktop && <small>Ctrl+L</small>}</span>
              <GlassButton small icon="shield" onClick={() => s.lock()}>Lock</GlassButton>
            </li>
          </ul>
          <p className="mx-foot">Your data is one file encrypted with AES-256-GCM. The key comes from your password through scrypt (128 MiB, N=2¹⁷), so every guess is slow. There is no reset.</p>
        </Widget>
      </div>

      <div className="mx-grid mx-grid--2">
        <Widget title="Your data">
          <ul className="halo-rows">
            <Row icon="download" tint="#30c8a3" title="Back up" sub="A copy of the encrypted vault. It opens only with your password.">
              <GlassButton small onClick={() => bridge.exportBackup().then((ok) => ok && actions.toast("Encrypted backup saved."))}>Export</GlassButton>
            </Row>
            <Row icon="upload" tint="#5e5ce6" title="Restore" sub="Replaces everything here with a backup.">
              <GlassButton small onClick={onRestore}>Restore</GlassButton>
            </Row>
            <Row icon="trash" tint="#ff453a" title="Erase everything" sub={`Deletes the vault from this ${DEVICE}.`}>
              <GlassButton small onClick={onErase}>Erase</GlassButton>
            </Row>
          </ul>
        </Widget>
        <Widget title="Advanced">
          <ul className="halo-rows mx-settings">
            <li>
              <span className="grow"><b>Solana RPC</b><small>The public endpoint is rate limited and often refuses Tor. A private HTTPS endpoint works better.</small></span>
            </li>
          </ul>
          <form className="mx-inline-form" onSubmit={(e) => { e.preventDefault(); setNet({ solanaRpc: rpc.trim() || undefined }); actions.toast(rpc.trim() ? "Solana RPC saved." : "Using the public Solana RPC."); }}>
            <input className="halo-field mx-mono" value={rpc} onChange={(e) => setRpc(e.target.value)} placeholder="https://api.mainnet-beta.solana.com" aria-label="Solana RPC URL" />
            <GlassButton small type="submit">Save</GlassButton>
          </form>
          <ul className="halo-rows mx-settings">
            <li>
              <span className="grow"><b>Sync every</b><small>While unlocked.</small></span>
              <Segmented label="Sync interval" value={String(s.settings.syncEveryHours)} onChange={(v) => s.updateSettings({ syncEveryHours: Number(v) })}
                options={[{ value: "1", label: "1 h" }, { value: "2", label: "2 h" }, { value: "6", label: "6 h" }, { value: "24", label: "1 day" }]} className="mx-seg--sm" />
            </li>
            <li>
              <span className="grow"><b>Appearance</b></span>
              <Segmented label="Appearance" value={s.settings.theme} onChange={(theme) => s.updateSettings({ theme })} options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} className="mx-seg--sm" />
            </li>
          </ul>
        </Widget>
      </div>

      {bridge.desktop && (
        <Widget title="Keyboard">
          <ul className="mx-keys">
            {[["Ctrl 1–5", "Switch screens"], ["Ctrl K", "Check in"], ["Ctrl L", "Lock"], ["Ctrl R", "Sync now"], ["Ctrl ,", "Security"], ["← →", "Read a focused chart"]].map(([k, v]) => <li key={k}><kbd>{k}</kbd>{v}</li>)}
          </ul>
        </Widget>
      )}
    </div>
  );
}
