import { useEffect, useRef, useState } from "react";
import { useStore } from "../../store/store";
import { bridge, errText, DEVICE } from "../../store/bridge";
import { Orb } from "../kit";
import { Switch } from "../controls";
import { passwordStrength, MIN_LENGTH } from "../../core/password";
import { useActions } from "../actions";
import type { Mood } from "../../core/types";
import { Icon } from "../icons";

const CYCLE: Mood[] = ["calm", "balanced", "stressed", "low", "energised"];
function useCycle() {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI((x) => (x + 1) % CYCLE.length), 2400); return () => clearInterval(t); }, []);
  return CYCLE[i];
}

export function StrengthMeter({ value }: { value: string }) {
  const s = passwordStrength(value);
  return (
    <div className="mx-strength" aria-live="polite">
      <div className="mx-strength__bars" data-score={value ? s.score : -1}>{[0, 1, 2, 3].map((i) => <i key={i} />)}</div>
      <span>{value ? `${s.label}${s.hint ? ` · ${s.hint}` : ""}` : `At least ${MIN_LENGTH} characters, or five or more unrelated words.`}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- first run: create the vault */
export function SetupScreen() {
  const { create } = useStore();
  const mood = useCycle();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [tor, setTor] = useState(true);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = passwordStrength(pw);
  const ok = s.ok && pw === pw2 && understood;
  const submit = async () => {
    if (!ok) return;
    setBusy(true); setErr(null);
    try { await create(pw, { tor: tor ? "builtin" : "off", garminDirect: true }); } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <div className="mx-gate">
      <div className="mx-gate__stage halo-blur-in">
        <Orb mood={mood} size={110} label="Moodix" />
        <h1 className="halo-display">Your data, locked<br />with your password.</h1>
        <p>Moodix keeps your health data, wallets and accounts in one encrypted file on this {DEVICE}. Nothing opens without this password.</p>
      </div>
      <form className="mx-gate__form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input className="halo-field" type="password" autoComplete="new-password" placeholder="Choose a password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus aria-label="New password" />
        <StrengthMeter value={pw} />
        <input className="halo-field" type="password" autoComplete="new-password" placeholder="Type it again" value={pw2} onChange={(e) => setPw2(e.target.value)} aria-label="Repeat password" />
        {pw2 && pw !== pw2 && <span className="mx-gate__err">The two passwords don't match.</span>}
        <label className="mx-gate__check">
          <Switch label="Route all connections through Tor" checked={tor} onChange={setTor} />
          <span><b>Route everything through Tor</b><small>Uses the Tor built into Moodix. Wallets, DEX accounts and prices never leave this {DEVICE} outside Tor. Garmin blocks Tor, so Garmin alone connects directly. You can change both later in Security.</small></span>
        </label>
        <label className="mx-gate__check">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          <span><b>I understand there is no password reset</b><small>If you forget it, nobody can open your data. Not even us.</small></span>
        </label>
        {err && <span className="mx-gate__err">{err}</span>}
        <button className="halo-btn halo-btn--dark halo-btn--block" disabled={!ok || busy} type="submit">{busy ? "Encrypting…" : "Create encrypted vault"}</button>
      </form>
    </div>
  );
}

/* ---------------------------------------------------------------- lock screen */
export function LockScreen() {
  const { unlock, net } = useStore();
  const mood = useCycle();
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true); setErr(null);
    try { await unlock(pw); } catch (e) { setErr(errText(e)); setBusy(false); setPw(""); ref.current?.focus(); }
  };
  const reason = net.message && net.message !== "Locked" ? net.message : undefined;
  return (
    <div className="mx-gate mx-gate--lock">
      <div className="mx-gate__stage halo-blur-in">
        <Orb mood={mood} size={120} label="Moodix is locked" />
        <h1 className="halo-display">Moodix is locked.</h1>
        {reason && <p>{reason}</p>}
      </div>
      <form className="mx-gate__form mx-gate__form--narrow" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="mx-gate__pw">
          <input ref={ref} className="halo-field" type="password" autoComplete="current-password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus aria-label="Password" />
          <button className="halo-btn halo-btn--dark mx-gate__go" disabled={!pw || busy} type="submit" aria-label="Unlock">{busy ? <span className="mx-spinner" /> : <Icon name="forward" size={18} />}</button>
        </div>
        {err && <span className="mx-gate__err">{err}</span>}
        <span className="mx-gate__foot"><Icon name="shield" size={13} /> Encrypted with AES-256 · key from scrypt</span>
      </form>
    </div>
  );
}

/* ---------------------------------------------------------------- first-run welcome */
export function Welcome({ onGarmin, onAccount }: { onGarmin(): void; onAccount(): void }) {
  const { setDemo, garmin, accounts } = useStore();
  const actions = useActions();
  const mood = useCycle();
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-gate mx-gate--welcome">
      <div className="mx-gate__stage halo-blur-in">
        <Orb mood={mood} size={130} label="Moodix" />
        <h1 className="halo-display">Know your state<br />before you trade.</h1>
        <p>Connect your Garmin and your trading accounts. Moodix syncs them on its own and shows how your sleep, HRV and stress line up with your P&L.</p>
      </div>
      <div className="mx-gate__choices">
        <button className="mx-choice" onClick={onGarmin}>
          <span className="halo-icon" style={{ background: "#111" }}><Icon name="watch" /></span>
          <span><b>Connect Garmin</b><small>{garmin.connected ? `Connected as ${garmin.email}` : "Sign in once; Moodix keeps your health data in sync."}</small></span>
          {garmin.connected ? <Icon name="check" /> : <Icon name="chevron" />}
        </button>
        <button className="mx-choice" onClick={onAccount}>
          <span className="halo-icon" style={{ background: "#0a5cf5" }}><Icon name="bars" /></span>
          <span><b>Add a wallet or DEX account</b><small>{accounts.length ? `${accounts.length} added` : "Hyperliquid, dYdX, EVM, Bitcoin or Solana. Addresses only, never keys."}</small></span>
          {accounts.length ? <Icon name="check" /> : <Icon name="chevron" />}
        </button>
        <div className="mx-choice__row">
          <button className="halo-btn halo-btn--white" disabled={busy} onClick={async () => { setBusy(true); await setDemo(true).catch((e) => actions.toast(errText(e))); }}>Explore with demo data</button>
          {(garmin.connected || accounts.length > 0) && <button className="halo-btn halo-btn--dark" onClick={() => void bridge.onboarded()}>Continue</button>}
        </div>
      </div>
    </div>
  );
}
