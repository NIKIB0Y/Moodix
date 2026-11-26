/* Development only: an in-memory stand-in for the main process, so the UI runs in a plain browser. */
import { emptyVault, withDefaults, type Snapshot, type VaultData } from "../core/vaultdata";
import { generateDemo, demoAccounts } from "../core/demo";
import { mergeHealth } from "../importers";
import { passwordStrength } from "../core/password";
import { ACCOUNT_KINDS, splitAddresses, validateAddress } from "../core/portfolio";
import { emptyState, type NetStatus, type SyncStatus } from "../core/types";
import { today } from "../core/stats";

export function devBridge() {
  let password: string | null = null;
  let data: VaultData | null = null;
  let net: NetStatus = { mode: "off", state: "blocked", message: "Locked" };
  const sync: SyncStatus = { running: false };
  const subs = new Map<string, Set<(p: unknown) => void>>();
  const emit = (e: string, p?: unknown) => subs.get(e)?.forEach((f) => f(p));
  let mfa: ((c: string) => void) | null = null;
  const snap = (): Snapshot | null => data && ({
    settings: data.settings, health: data.health, activities: data.activities, checkins: data.checkins, accounts: data.accounts,
    states: data.states, garmin: { connected: !!data.garmin.secrets, email: data.garmin.email, lastSync: data.garmin.lastSync, fitness: data.garmin.fitness }, net, sync,
  });
  const push = () => emit("snapshot", snap());
  const applyNet = () => {
    if (!data) return;
    const t = data.settings.network.tor;
    if (t === "off") { net = { mode: "off", state: "direct", message: "Direct connection (Tor is off)" }; emit("net", net); return; }
    net = { mode: t, state: "starting", progress: 10, message: "Starting Tor…" }; emit("net", net);
    let p = 10;
    const iv = setInterval(() => {
      p += 30;
      net = p >= 100 ? { mode: t, state: "ready", progress: 100, message: "Connected to Tor" } : { ...net, progress: p, message: "Loading relay descriptors" };
      emit("net", net);
      if (p >= 100) clearInterval(iv);
    }, 500);
  };
  const need = () => { if (!data) throw new Error("Locked"); return data; };
  const calls: Record<string, (...a: never[]) => unknown> = {
    "vault:status": () => ({ exists: password !== null, unlocked: !!data }),
    "vault:create": (pw: string, n?: Partial<VaultData["settings"]["network"]>) => { if (!passwordStrength(pw).ok) throw new Error("That password is too weak."); password = pw; data = emptyVault(); if (n) data.settings = { ...data.settings, network: { ...data.settings.network, ...n } }; applyNet(); return snap(); },
    "vault:unlock": async (pw: string) => { await new Promise((r) => setTimeout(r, 500)); if (pw !== password) throw new Error("That password doesn't open this vault."); data = withDefaults(data ?? emptyVault()); applyNet(); return snap(); },
    "vault:lock": () => { net = { mode: "off", state: "blocked", message: "Locked" }; location.reload(); },
    "vault:change-password": (o: string, n: string) => { if (o !== password) throw new Error("That password doesn't open this vault."); password = n; },
    "vault:erase": (pw: string) => { if (pw !== password) throw new Error("That password doesn't open this vault."); password = null; data = null; location.reload(); },
    "vault:export": () => true, "vault:restore": () => false,
    "data:get": () => snap(),
    "data:settings": (p: Partial<VaultData["settings"]>) => { const d = need(); const before = d.settings.network.tor; d.settings = withDefaults({ ...d, settings: { ...d.settings, ...p } }).settings; if (before !== d.settings.network.tor) applyNet(); push(); },
    "data:checkin": (c: VaultData["checkins"][number]) => { const d = need(); d.checkins = [...d.checkins.filter((x) => x.date !== c.date), c]; push(); },
    "data:add-health": (h: VaultData["health"]) => { const d = need(); d.health = mergeHealth(h, d.health); d.settings.onboarded = true; push(); return h.length; },
    "data:demo": (on: boolean) => {
      const d = need();
      d.accounts = d.accounts.filter((a) => !a.demo); d.health = d.health.filter((h) => h.source !== "demo"); d.checkins = d.checkins.filter((c) => !c.demo);
      d.activities = d.activities.filter((x) => !x.demo); if (d.garmin.fitness?.demo) delete d.garmin.fitness;
      if (on) { const g = generateDemo(); const a = demoAccounts(g); d.health = mergeHealth(d.health, g.health); d.activities = [...d.activities, ...g.activities]; if (!d.garmin.fitness) d.garmin.fitness = g.fitness; d.checkins.push(...g.checkins.map((c) => ({ ...c, demo: true }))); d.accounts.push(...a.accounts); Object.assign(d.states, a.states); }
      d.settings.onboarded = true; push();
    },
    "data:onboarded": () => { need().settings.onboarded = true; push(); },
    "accounts:add": (i: { kind: string; label?: string; addresses: string }) => {
      const d = need();
      const k = ACCOUNT_KINDS.find((x) => x.kind === i.kind)!;
      const addrs = splitAddresses(i.addresses);
      for (const a of addrs) { const e = validateAddress(k.kind, a); if (e) throw new Error(e); }
      const id = Math.random().toString(36).slice(2);
      d.accounts.push({ id, kind: k.kind, label: i.label || k.name, addresses: addrs, inEdge: k.inEdge, addedAt: today() });
      d.states[id] = { ...emptyState(id), error: "Dev mode: no network, so nothing was synced." };
      d.settings.onboarded = true; push(); return id;
    },
    "accounts:update": (id: string, p: { label?: string; inEdge?: boolean }) => { const a = need().accounts.find((x) => x.id === id)!; Object.assign(a, p); push(); },
    "accounts:remove": (id: string) => { const d = need(); d.accounts = d.accounts.filter((a) => a.id !== id); delete d.states[id]; push(); },
    "garmin:connect": async (email: string) => {
      if (email.includes("mfa")) { emit("garmin-mfa"); const code = await new Promise<string>((r) => (mfa = r)); if (code !== "123456") throw new Error("That code didn't work."); }
      const d = need(); d.garmin = { email, secrets: { oauth1: { token: "t", secret: "s" }, oauth2: { access_token: "a", expires_at: 0 } }, lastSync: new Date().toISOString() }; d.settings.onboarded = true; push(); return true;
    },
    "garmin:mfa": (c: string) => mfa?.(c), "garmin:cancel-mfa": () => mfa?.(""),
    "garmin:disconnect": () => { need().garmin = {}; push(); },
    "sync:now": () => { sync.running = true; sync.step = "Demo sync"; emit("sync", { ...sync }); setTimeout(() => { sync.running = false; sync.step = undefined; sync.lastRun = new Date().toISOString(); emit("sync", { ...sync }); }, 1500); },
    "net:retry": () => applyNet(),
    "net:test": () => ({ ok: true, isTor: net.mode !== "off", ip: "203.0.113.7" }),
    "net:new-identity": () => undefined, "net:violations": () => [], activity: () => undefined,
    "window:minimize": () => undefined, "window:toggle-maximize": () => undefined, "window:close": () => undefined, "window:state": () => ({ maximized: false }),
  };
  return {
    platform: "browser",
    call: async (ch: string, ...a: unknown[]) => {
      const f = calls[ch];
      if (!f) throw new Error(`No dev handler for ${ch}`);
      return (f as (...x: unknown[]) => unknown)(...a);
    },
    on: (e: string, cb: (p: unknown) => void) => {
      if (!subs.has(e)) subs.set(e, new Set());
      subs.get(e)!.add(cb);
      return () => subs.get(e)!.delete(cb);
    },
  } as never;
}
