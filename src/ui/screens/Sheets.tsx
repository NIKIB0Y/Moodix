import { useEffect, useState } from "react";
import { useStore } from "../../store/store";
import { useAnalytics } from "../../store/analytics";
import { bridge, errText, DEVICE } from "../../store/bridge";
import { useActions } from "../actions";
import { Field, Segmented, Sheet, Slider } from "../controls";
import { deriveAddress, isExtendedKey, parseXpub, GAP_LIMITS, type BtcScript } from "../../core/xpub";
import { ACCOUNT_KINDS, EVM_CHAINS, splitAddresses, validateAddress } from "../../core/portfolio";
import { passwordStrength } from "../../core/password";
import { today } from "../../core/stats";
import type { Account } from "../../core/types";
import { StrengthMeter } from "./Gate";

/* ---------------- Check-in ---------------- */
export function CheckInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { checkins, saveCheckIn } = useStore();
  const a = useAnalytics();
  const actions = useActions();
  const existing = checkins.find((c) => c.date === today());
  const [focus, setFocus] = useState(60);
  const [calm, setCalm] = useState(60);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    setFocus(existing?.focus ?? 60); setCalm(existing?.calm ?? 60); setNote(existing?.note ?? "");
  }, [open, existing]);
  const save = async () => {
    await saveCheckIn({ date: today(), focus, calm, note: note.trim() || undefined });
    onClose();
    actions.toast("Checked in. Today's Moodix index now includes how you feel.");
  };
  return (
    <Sheet open={open} onClose={onClose} title="Check in" onDone={save} doneLabel="Save check-in">
      <div className="mx-form">
        <p className="mx-lead">Your watch knows your body. Only you know your head. This nudges today's index by up to 6 points.</p>
        <Field label={`How focused do you feel? ${focus}`}><Slider label="Focus" value={focus} onChange={setFocus} /></Field>
        <Field label={`How calm do you feel? ${calm}`}><Slider label="Calm" value={calm} onChange={setCalm} /></Field>
        <Field label="Anything on your mind?"><input className="halo-field" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note" maxLength={200} /></Field>
        {a.todayReadiness && <span className="mx-foot">Body only: {Math.round(a.todayReadiness.score)}.</span>}
      </div>
    </Sheet>
  );
}

/* ---------------- Add a wallet or DEX account ---------------- */
export function AddAccountSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addAccount, net } = useStore();
  const actions = useActions();
  const [kind, setKind] = useState<Account["kind"]>("hyperliquid");
  const [label, setLabel] = useState("");
  const [addr, setAddr] = useState("");
  const [chains, setChains] = useState<string[]>(EVM_CHAINS.map((c) => c.id));
  const [script, setScript] = useState<BtcScript | null>(null);
  const [gap, setGap] = useState<string>("20");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setLabel(""); setAddr(""); setErr(null); setBusy(false); setScript(null); setGap("20"); } }, [open]);
  const k = ACCOUNT_KINDS.find((x) => x.kind === kind)!;
  const list = splitAddresses(addr);
  const problems = list.map((a) => validateAddress(kind, a)).filter(Boolean) as string[];
  const xp = kind === "bitcoin" && list.length === 1 && isExtendedKey(list[0]) ? parseXpub(list[0]) : null;
  const xpOk = xp && !("error" in xp) ? xp : null;
  const scriptUsed: BtcScript | null = xpOk ? script ?? xpOk.defaultScript : null;
  const firstAddr = xpOk && scriptUsed ? deriveAddress(xpOk.key, scriptUsed, 0, 0) : null;
  const mixedXpub = kind === "bitcoin" && list.length > 1 && list.some(isExtendedKey);
  const valid = list.length > 0 && problems.length === 0 && !mixedXpub && (kind === "bitcoin" || list.length === 1) && (kind !== "evm" || chains.length > 0);
  const save = async () => {
    if (!valid) return;
    setBusy(true); setErr(null);
    try {
      await addAccount({ kind, label: label.trim() || undefined, addresses: addr, chains: kind === "evm" ? chains : undefined, btc: scriptUsed ? { script: scriptUsed, gap: Number(gap) } : undefined });
      onClose();
      actions.toast(`${label.trim() || k.name} added. Syncing${net.mode !== "off" ? " over Tor" : ""}…`);
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add an account" width={600} onDone={save} doneLabel="Add account" doneDisabled={!valid || busy}>
      <div className="mx-form">
        <div className="mx-kinds" role="radiogroup" aria-label="Account type">
          {ACCOUNT_KINDS.map((x) => (
            <button key={x.kind} role="radio" aria-checked={x.kind === kind} className={x.kind === kind ? "is-on" : ""} onClick={() => setKind(x.kind)}>{x.name}</button>
          ))}
        </div>
        <p className="mx-lead">{k.hint}</p>
        <Field label={kind === "bitcoin" ? "Addresses" : "Address"} hint={kind === "bitcoin" ? "Each address is queried over its own Tor circuit." : undefined}>
          {kind === "bitcoin"
            ? <textarea className="halo-field mx-textarea" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={k.placeholder} spellCheck={false} />
            : <input className="halo-field mx-mono" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={k.placeholder} spellCheck={false} autoFocus />}
        </Field>
        {addr && problems.length > 0 && <span className="mx-gate__err">{problems[0]}</span>}
        {kind !== "bitcoin" && list.length > 1 && <span className="mx-gate__err">One address per account. Add the others as separate accounts.</span>}
        {mixedXpub && <span className="mx-gate__err">Add an extended key on its own, as its own account.</span>}
        {xpOk && scriptUsed && (
          <>
            <Field label="Address type" hint={xpOk.prefix === "xpub" ? "Many wallets export a plain xpub for SegWit or Taproot too. Pick the type whose first address matches your wallet." : undefined}>
              <Segmented<BtcScript> label="Address type" value={scriptUsed} onChange={setScript}
                options={[{ value: "p2pkh", label: "Legacy" }, { value: "p2sh-p2wpkh", label: "Nested" }, { value: "p2wpkh", label: "SegWit" }, { value: "p2tr", label: "Taproot" }]} />
            </Field>
            <Field label="Gap limit" hint="How many unused addresses in a row to check before stopping. 20 is the standard; raise it if your wallet skipped many addresses.">
              <Segmented label="Gap limit" value={gap} onChange={setGap} options={GAP_LIMITS.map((g) => ({ value: String(g), label: String(g) }))} />
            </Field>
            <div className="mx-callout">
              <b>First receive address</b>
              <span className="mx-mono">{firstAddr}</span>
              <span>It should match the first receive address in your wallet. {xpOk.depth >= 4 ? "This key looks like it belongs to a single address, not an account; use the account's key (usually shown as xpub/zpub in the wallet's details)." : ""}</span>
            </div>
          </>
        )}
        {kind === "evm" && (
          <Field label="Chains">
            <div className="mx-chips">
              {EVM_CHAINS.map((c) => (
                <button key={c.id} className={chains.includes(c.id) ? "is-on" : ""} aria-pressed={chains.includes(c.id)}
                  onClick={() => setChains((cs) => (cs.includes(c.id) ? cs.filter((x) => x !== c.id) : [...cs, c.id]))}>{c.name}</button>
              ))}
            </div>
          </Field>
        )}
        <Field label="Name (optional)"><input className="halo-field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={k.name} maxLength={60} /></Field>
        <div className="mx-callout">
          <b>Read-only, address only</b>
          <span>Moodix never asks for private keys or seed phrases and can't move funds.{xpOk ? ` Your extended key stays on this ${DEVICE}: Moodix derives the addresses itself and looks each one up separately` + (net.mode !== "off" ? ", each over its own Tor circuit, in random order." : ".") : net.mode !== "off" ? " This address gets its own Tor circuit, so providers can't link it to your other addresses." : " Turn on Tor in Security to hide your IP from these providers."}</span>
        </div>
        {err && <span className="mx-gate__err">{err}</span>}
      </div>
    </Sheet>
  );
}

/* ---------------- Connect Garmin (sign-in + MFA) ---------------- */
export function GarminSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { connectGarmin, mfaPending, submitMfa, cancelMfa, net, garmin, updateSettings } = useStore();
  const actions = useActions();
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [blockedErr, setBlockedErr] = useState(false);
  useEffect(() => { if (open) { setEmail(garmin.email ?? ""); setPw(""); setCode(""); setErr(null); setBlockedErr(false); setBusy(false); } }, [open, garmin.email]);
  const { settings } = useStore();
  const blocked = net.state !== "direct" && net.state !== "ready" && !settings.network.garminDirect;
  const connect = async () => {
    if (!email || !pw || busy) return;
    setBusy(true); setErr(null);
    try {
      await connectGarmin(email.trim(), pw);
      setPw("");
      onClose();
      actions.toast("Garmin connected. Your history is syncing.");
    } catch (e) {
      const t = errText(e);
      setBlockedErr(t.startsWith("[blocked]"));
      setErr(t.replace(/^\[blocked\]\s*/, ""));
      setBusy(false); setPw("");
    }
  };
  const close = () => { if (mfaPending) void cancelMfa(); onClose(); };
  const viaTor = net.mode !== "off" && !settings.network.garminDirect;
  if (mfaPending) {
    return (
      <Sheet open={open} onClose={close} title="Garmin verification" width={440} onDone={() => code.trim() && submitMfa(code.trim())} doneLabel="Verify" doneDisabled={!code.trim()}>
        <form className="mx-form" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void submitMfa(code.trim()); }}>
          <p className="mx-lead">Garmin sent a code to your email or phone. Enter it to finish signing in.</p>
          <Field label="Code"><input className="halo-field mx-mono" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus maxLength={12} /></Field>
          <button type="submit" hidden />
        </form>
      </Sheet>
    );
  }
  return (
    <Sheet open={open} onClose={close} title="Connect Garmin" width={480} onDone={connect} doneLabel="Sign in" doneDisabled={!email || !pw || busy || blocked}>
      <form className="mx-form" onSubmit={(e) => { e.preventDefault(); connect(); }}>
        <p className="mx-lead">Sign in with your Garmin Connect account. Moodix uses your password once to get a sign-in token and never stores it.</p>
        <Field label="Email"><input className="halo-field" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
        <Field label="Password"><input className="halo-field" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {blocked && <span className="mx-gate__err">{net.state === "starting" ? "Waiting for Tor to connect…" : "Tor isn't connected. Fix it in Security first."}</span>}
        {busy && <span className="mx-foot">Signing in{net.mode !== "off" && !settings.network.garminDirect ? " over Tor (can take a minute)" : ""}…</span>}
        {err && <span className="mx-gate__err">{err}</span>}
        {err && blockedErr && viaTor && (
          <div className="mx-callout">
            <b>Garmin blocks Tor</b>
            <span>You can let only Garmin connect directly from your own connection, the way the Garmin app does. Your wallets and accounts keep using Tor. Garmin will then see your IP address, which it can link to your account anyway.</span>
            <button type="button" className="halo-btn halo-btn--dark halo-btn--pill mx-btn-sm" onClick={async () => {
              await updateSettings({ network: { ...settings.network, garminDirect: true } });
              setErr(null); setBlockedErr(false);
            }}>Connect to Garmin without Tor</button>
          </div>
        )}
        {err && blockedErr && !viaTor && (
          <div className="mx-callout">
            <b>Garmin is refusing this sign-in</b>
            <span>This happens even without Tor, so Garmin is blocking unofficial sign-ins right now. Moodix won't disguise itself to get around that. You can import Garmin's own data export instead (Connections → Import a file).</span>
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

/* ---------------- Change password ---------------- */
export function ChangePasswordSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const actions = useActions();
  const [old, setOld] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setOld(""); setPw(""); setPw2(""); setErr(null); setBusy(false); } }, [open]);
  const ok = !!old && passwordStrength(pw).ok && pw === pw2;
  const save = async () => {
    if (!ok) return;
    setBusy(true); setErr(null);
    try { await bridge.changePassword(old, pw); onClose(); actions.toast("Password changed. The vault was re-encrypted with a new key."); }
    catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Change password" width={460} onDone={save} doneLabel="Change password" doneDisabled={!ok || busy}>
      <form className="mx-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Current password"><input className="halo-field" type="password" autoComplete="current-password" value={old} onChange={(e) => setOld(e.target.value)} autoFocus /></Field>
        <Field label="New password"><input className="halo-field" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <StrengthMeter value={pw} />
        <Field label="New password again"><input className="halo-field" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
        {pw2 && pw !== pw2 && <span className="mx-gate__err">The new passwords don't match.</span>}
        {err && <span className="mx-gate__err">{err}</span>}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

/* ---------------- Erase everything ---------------- */
export function EraseSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { health, accounts } = useStore();
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setPw(""); setErr(null); } }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Erase everything?" width={460}
      actions={<>
        <button className="halo-btn halo-btn--gray halo-btn--pill" onClick={onClose}>Keep my data</button>
        <button className="halo-btn halo-btn--pill mx-danger" disabled={!pw} onClick={async () => { try { await bridge.erase(pw); } catch (e) { setErr(errText(e)); } }}>Erase</button>
      </>}>
      <div className="mx-form">
        <p className="mx-lead">This deletes the vault with {health.length} health days, {accounts.length} accounts and your Garmin connection from this {DEVICE}. It can't be undone. Export a backup first if you might want it back.</p>
        <Field label="Password"><input className="halo-field" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></Field>
        {err && <span className="mx-gate__err">{err}</span>}
      </div>
    </Sheet>
  );
}

/* ---------------- Restore backup ---------------- */
export function RestoreSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) { setPw(""); setErr(null); } }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Restore a backup" width={460} onDone={async () => { try { if (await bridge.restoreBackup(pw)) onClose(); } catch (e) { setErr(errText(e)); } }} doneLabel="Choose backup file" doneDisabled={!pw}>
      <div className="mx-form">
        <p className="mx-lead">This replaces everything here with the backup. Enter the password the backup was made with; you'll pick the file next.</p>
        <Field label="Backup password"><input className="halo-field" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></Field>
        {err && <span className="mx-gate__err">{err}</span>}
      </div>
    </Sheet>
  );
}
