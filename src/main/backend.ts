/*
 * The Moodix backend: vault, network, sync and every call the UI can make. It knows nothing
 * about windows; a host runs it and carries messages to and from the UI:
 *
 *   index.ts   — the desktop app (Electron: IPC, window, file dialogs, power events)
 *   android.ts — the Android app (a Node child process, messages over stdin/stdout)
 *
 * Security model (the same on every host)
 *  · All user data lives in an encrypted vault (vault.ts). Nothing is decrypted until the
 *    password is entered; the key is dropped on lock.
 *  · All networking happens here, through NetClient. Before unlock and whenever Tor is
 *    selected but not ready, the network is blocked (fail-closed). In Tor mode the netguard
 *    only allows sockets to Tor's SOCKS port and no DNS.
 *  · The UI never touches the network; each host locks its web view down.
 */
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { installGuard, onViolation, recentViolations, setPolicy } from "./netguard";
import { NetClient } from "./http";
import { TorManager, parseSocksSpec } from "./tor";
import { Vault, WrongPasswordError } from "./vault";
import { GarminClient, GarminError, GarminMfaCancelled, GARMIN_HOSTS } from "./garmin";
import { SyncEngine } from "./sync";
import { emptyVault, withDefaults, type Snapshot, type VaultData } from "../core/vaultdata";
import { passwordStrength } from "../core/password";
import { ACCOUNT_KINDS, EVM_CHAINS, splitAddresses, validateAddress } from "../core/portfolio";
import { isExtendedKey, parseXpub } from "../core/xpub";
import { generateDemo, demoAccounts } from "../core/demo";
import { mergeHealth } from "../importers";
import type { Account, CheckIn, HealthDay, NetStatus, NetworkSettings, Settings } from "../core/types";
import { today } from "../core/stats";

installGuard(); // before anything else can open a socket

export type Handler = (...args: unknown[]) => unknown;

/** What a host provides to the backend. */
export interface Host {
  /** The app's private folder: the vault and Tor's data live here. */
  userData: string;
  /** Pushes an event to the UI. */
  send(channel: string, payload?: unknown): void;
  /** Throws away everything the UI holds (after lock, erase and restore). */
  reloadUI(): void;
  /** The bundled tor, or null when this build doesn't include one. */
  findTor(): { bin: string; libDir: string } | null;
  /** Lets the user save a copy of the vault file. False if they cancelled. */
  saveBackup(file: string, suggestedName: string): Promise<boolean>;
  /** Lets the user pick a backup; returns a path the backend can read, or null if cancelled. */
  pickBackup(): Promise<string | null>;
  /** Called once a picked backup has been read, so the host can delete any temporary copy. */
  donePicking?(file: string): void;
}

export interface Backend {
  /** Runs a UI call by channel name; errors carry only a message meant for the user. */
  invoke(channel: string, args: unknown[]): Promise<unknown>;
  /** Every UI channel this backend answers. */
  channels: string[];
  /** Saves, drops the key and the decrypted data, blocks the network, reloads the UI. */
  lock(reason?: string): Promise<void>;
  /** Locks when the user asked to be locked with the screen or on sleep. */
  screenLocked(reason: string): void;
  /** The app is back in front (phones): restarts Tor if the system stopped it meanwhile. */
  resumed(): void;
  /** Saves and closes the vault and stops Tor (the app is quitting). */
  shutdown(): Promise<void>;
  /** True while the vault is open and the user has Tor switched off. */
  torOff(): boolean;
  /** State for test captures. */
  debugDump(): unknown;
  /** Stops background timers (tests). */
  dispose(): void;
}

export function createBackend(host: Host): Backend {
  const http = new NetClient();
  const tor = new TorManager();
  const garmin = new GarminClient(http);
  const vault = new Vault<VaultData>(path.join(host.userData, "vault.mdxvault"));
  let data: VaultData | null = null;
  let netStatus: NetStatus = { mode: "off", state: "blocked", message: "Locked" };
  let failedUnlocks = 0;
  let lastActivity = Date.now();
  let saveTimer: NodeJS.Timeout | null = null;
  let mfaResolver: ((code: string) => void) | null = null;

  const send = (channel: string, payload?: unknown) => host.send(channel, payload);

  const sync = new SyncEngine({
    data: () => data,
    http,
    garmin,
    onTor: () => http.getMode().kind === "tor",
    changed: () => { persist(); pushSnapshot(); },
    status: () => send("sync", sync.status),
  });

  function setNet(s: NetStatus) {
    netStatus = s;
    send("net", s);
  }

  const stopViolations = onViolation((msg) => send("violation", msg));

  /* ---------------------------------------------------------- vault lifecycle */

  function snapshot(): Snapshot | null {
    if (!data) return null;
    const states = Object.fromEntries(Object.entries(data.states).map(([k, s]) => {
      const { raw: _raw, ...rest } = s;
      return [k, rest];
    }));
    return {
      settings: data.settings, health: data.health, activities: data.activities, checkins: data.checkins, accounts: data.accounts, states,
      garmin: { connected: !!data.garmin.secrets, email: data.garmin.email, displayName: data.garmin.displayName, lastSync: data.garmin.lastSync, error: data.garmin.error, fitness: data.garmin.fitness },
      net: netStatus, sync: sync.status,
    };
  }

  function pushSnapshot() { send("snapshot", snapshot()); }

  function persist(now = false) {
    if (!data || !vault.unlocked) return;
    if (saveTimer) clearTimeout(saveTimer);
    const run = () => { if (data && vault.unlocked) vault.save(data).catch((e) => send("error", `Couldn't save: ${(e as Error).message}`)); };
    if (now) run(); else saveTimer = setTimeout(run, 400);
  }

  async function afterUnlock() {
    failedUnlocks = 0;
    lastActivity = Date.now();
    await applyNetwork();
    sync.schedule();
    pushSnapshot();
    const hasSources = !!data?.garmin.secrets || !!data?.accounts.some((a) => !a.demo);
    if (hasSources && netStatus.state !== "error") void sync.run();
  }

  async function lock(reason = "Locked"): Promise<void> {
    if (!vault.unlocked && !data) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const d = data;
    data = null; // from here on every handler sees "locked"
    sync.abort();
    mfaResolver?.("");
    tor.stop();
    http.setMode({ kind: "blocked", reason });
    setNet({ mode: "off", state: "blocked", message: reason });
    if (d && vault.unlocked) await vault.save(d).catch(() => undefined);
    vault.lock();
    // Reloading the UI throws away every decrypted object it held.
    host.reloadUI();
  }

  /* ---------------------------------------------------------- network */

  async function applyNetwork(): Promise<void> {
    if (!data) return;
    const n = data.settings.network;
    sync.abort();
    tor.stop(false);
    if (n.tor === "off") {
      http.setMode({ kind: "direct" });
      setNet({ mode: "off", state: "direct", message: "Direct connection (Tor is off)" });
      return;
    }
    // Garmin may bypass Tor if the user chose that; nothing else ever does.
    const direct = n.garminDirect ? GARMIN_HOSTS : [];
    // Fail-closed: nothing (except a split-routed Garmin) goes out until Tor is ready.
    http.setMode({ kind: "blocked", reason: "Waiting for Tor" }, direct);
    setNet({ mode: n.tor, state: "starting", progress: 0, message: "Starting Tor…" });
    try {
      if (n.tor === "builtin") {
        const bin = host.findTor();
        if (!bin) throw new Error("This build of Moodix doesn't include Tor.");
        const st = await tor.startBuiltin(bin, path.join(host.userData, "tor"));
        http.setMode({ kind: "tor", host: "127.0.0.1", port: st.port! }, direct);
      } else {
        // Let the probe reach exactly that loopback port; everything else stays blocked.
        const spec = parseSocksSpec(n.externalSocks);
        if (spec) setPolicy({ mode: "tor", ports: [spec.port], directHosts: direct });
        const st = await tor.useExternal(n.externalSocks);
        http.setMode({ kind: "tor", host: st.host!, port: st.port! }, direct);
      }
      setNet({ mode: n.tor, state: "ready", progress: 100, message: tor.state.message });
    } catch (e) {
      http.setMode({ kind: "blocked", reason: "Tor isn't connected" }, direct);
      setNet({ mode: n.tor, state: "error", message: (e as Error).message });
    }
  }

  tor.on("state", (s) => {
    if (!data) return;
    if (s.state === "starting") setNet({ mode: data.settings.network.tor, state: "starting", progress: s.progress, message: s.message });
    if (s.state === "error" && netStatus.state === "ready") {
      // Tor died while in use: block everything until it's back.
      http.setMode({ kind: "blocked", reason: "Tor stopped" }, data.settings.network.garminDirect ? GARMIN_HOSTS : []);
      sync.abort();
      setNet({ mode: data.settings.network.tor, state: "error", message: s.message ?? "Tor stopped" });
    }
  });

  /* ---------------------------------------------------------- input checks */
  const str = (v: unknown, max = 500): string => {
    if (typeof v !== "string" || v.length > max) throw new Error("Invalid input");
    return v;
  };
  const need = <T>(v: T | null | undefined, msg = "Locked"): T => { if (v == null) throw new Error(msg); return v; };

  /* ---------------------------------------------------------- calls */
  const handlers: Record<string, Handler> = {
    "vault:status": () => ({ exists: vault.exists(), unlocked: vault.unlocked && !!data }),

    "vault:create": async (pw, net) => {
      const p = str(pw, 1024);
      if (!passwordStrength(p).ok) throw new Error("That password is too weak.");
      if (vault.exists()) throw new Error("A vault already exists.");
      const d = emptyVault();
      if (net && typeof net === "object") d.settings = { ...d.settings, network: sanitizeNet({ ...d.settings.network, ...(net as object) }) };
      d.settings.onboarded = false;
      await vault.create(p, d);
      data = d;
      await afterUnlock();
      return snapshot();
    },

    "vault:unlock": async (pw) => {
      if (failedUnlocks >= 5) await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** (failedUnlocks - 5))));
      try {
        data = withDefaults(await vault.unlock(str(pw, 1024)));
      } catch (e) {
        if (e instanceof WrongPasswordError) failedUnlocks++;
        throw e;
      }
      await afterUnlock();
      return snapshot();
    },

    "vault:lock": () => lock(),

    "vault:change-password": async (oldPw, newPw) => {
      const d = need(data);
      const n = str(newPw, 1024);
      if (!passwordStrength(n).ok) throw new Error("The new password is too weak.");
      await vault.changePassword(str(oldPw, 1024), n, d);
    },

    "vault:erase": async (pw) => {
      if (!(await vault.verify(str(pw, 1024)))) throw new WrongPasswordError();
      sync.abort();
      tor.stop();
      await vault.destroy();
      fs.rmSync(path.join(host.userData, "tor"), { recursive: true, force: true });
      data = null;
      http.setMode({ kind: "blocked", reason: "No vault" });
      host.reloadUI();
    },

    "vault:export": async () => {
      need(data);
      persist(true);
      await new Promise((res) => setTimeout(res, 500)); // let the save above land
      return host.saveBackup(vault.file, `moodix-backup-${today()}.mdxvault`);
    },

    "vault:restore": async (pw) => {
      const picked = await host.pickBackup();
      if (!picked) return false;
      try {
        const probe = new Vault<VaultData>(picked);
        await probe.unlock(str(pw, 1024)); // proves the backup opens with that password
        probe.lock();
        await lock("Backup restored. Unlock with the backup's password."); // saves and closes the current vault first
        fs.copyFileSync(picked, vault.file);
        fs.chmodSync(vault.file, 0o600);
        return true;
      } finally {
        host.donePicking?.(picked);
      }
    },

    "data:get": () => snapshot(),

    "data:settings": async (patch) => {
      const d = need(data);
      const p = (patch ?? {}) as Partial<Settings>;
      const before = JSON.stringify(d.settings.network);
      d.settings = withDefaults({ ...d, settings: { ...d.settings, ...p, network: sanitizeNet({ ...d.settings.network, ...(p.network ?? {}) }) } }).settings;
      persist();
      if (JSON.stringify(d.settings.network) !== before) await applyNetwork();
      pushSnapshot();
    },

    "data:checkin": (c) => {
      const d = need(data);
      const x = c as CheckIn;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x?.date))) throw new Error("Invalid check-in");
      const clean: CheckIn = { date: x.date, focus: clamp(Number(x.focus)), calm: clamp(Number(x.calm)), note: x.note ? str(x.note, 200) : undefined };
      d.checkins = [...d.checkins.filter((k) => k.date !== clean.date), clean];
      persist(); pushSnapshot();
    },

    "data:add-health": (days) => {
      const d = need(data);
      if (!Array.isArray(days) || days.length > 20_000) throw new Error("Invalid data");
      const clean = (days as HealthDay[]).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x?.date)));
      d.health = mergeHealth(clean, d.health.filter((h) => h.source !== "demo"));
      d.settings.onboarded = true;
      persist(); pushSnapshot();
      return clean.length;
    },

    "data:demo": (on) => {
      const d = need(data);
      d.accounts = d.accounts.filter((a) => !a.demo);
      for (const k of Object.keys(d.states)) if (!d.accounts.some((a) => a.id === k)) delete d.states[k];
      d.health = d.health.filter((h) => h.source !== "demo");
      d.activities = d.activities.filter((x) => !x.demo);
      if (d.garmin.fitness?.demo) delete d.garmin.fitness;
      d.checkins = d.checkins.filter((c) => !c.demo);
      if (on) {
        const demo = generateDemo();
        const acc = demoAccounts(demo);
        d.health = mergeHealth(d.health, demo.health);
        d.activities = [...d.activities, ...demo.activities];
        if (!d.garmin.fitness) d.garmin.fitness = demo.fitness;
        d.checkins = [...d.checkins, ...demo.checkins.filter((c) => !d.checkins.some((x) => x.date === c.date)).map((c) => ({ ...c, demo: true }))];
        d.accounts = [...d.accounts, ...acc.accounts];
        Object.assign(d.states, acc.states);
      }
      d.settings.onboarded = true;
      persist(); pushSnapshot();
    },

    "data:onboarded": () => { const d = need(data); d.settings.onboarded = true; persist(); pushSnapshot(); },

    "accounts:add": (input) => {
      const d = need(data);
      const i = input as { kind: Account["kind"]; label?: string; addresses: string; chains?: string[]; btc?: { script?: string; gap?: number } };
      const kind = ACCOUNT_KINDS.find((k) => k.kind === i?.kind);
      if (!kind) throw new Error("Unknown account type");
      const addresses = splitAddresses(str(i.addresses, 5000));
      if (!addresses.length) throw new Error("Add an address.");
      if (kind.kind !== "bitcoin" && addresses.length > 1) throw new Error("One address per account. Add the others as separate accounts.");
      const extended = kind.kind === "bitcoin" && addresses.some((x) => isExtendedKey(x));
      if (extended && addresses.length > 1) throw new Error("Add an extended key (xpub) on its own, as its own account.");
      if (addresses.length > 50) throw new Error("At most 50 addresses per account.");
      for (const a of addresses) { const err = validateAddress(kind.kind, a); if (err) throw new Error(`${a.slice(0, 14)}…: ${err}`); }
      const dup = d.accounts.find((x) => x.kind === kind.kind && x.addresses.some((a) => addresses.some((b) => a.toLowerCase() === b.toLowerCase())));
      if (dup) throw new Error(`That address is already in "${dup.label}".`);
      const chains = kind.kind === "evm" ? (Array.isArray(i.chains) && i.chains.length ? i.chains.filter((c) => EVM_CHAINS.some((e) => e.id === c)) : EVM_CHAINS.map((c) => c.id)) : undefined;
      const SCRIPTS = ["p2pkh", "p2sh-p2wpkh", "p2wpkh", "p2tr"] as const;
      const btcOpts = extended ? {
        script: (SCRIPTS as readonly string[]).includes(String(i.btc?.script)) ? (i.btc!.script as (typeof SCRIPTS)[number]) : (parseXpub(addresses[0]) as { defaultScript: (typeof SCRIPTS)[number] }).defaultScript,
        gap: [20, 50, 100].includes(Number(i.btc?.gap)) ? Number(i.btc!.gap) : 20,
      } : undefined;
      const acct: Account = { id: randomUUID(), kind: kind.kind, label: (i.label ? str(i.label, 60).trim() : "") || kind.name, addresses, chains, btc: btcOpts, inEdge: kind.inEdge, addedAt: today() };
      d.accounts.push(acct);
      d.settings.onboarded = true;
      persist(); pushSnapshot();
      void sync.run({ accountId: acct.id });
      return acct.id;
    },

    "accounts:update": (id, patch) => {
      const d = need(data);
      const a = d.accounts.find((x) => x.id === id);
      if (!a) throw new Error("No such account");
      const p = patch as Partial<Account>;
      if (p.label !== undefined) a.label = str(p.label, 60).trim() || a.label;
      if (p.inEdge !== undefined) a.inEdge = !!p.inEdge;
      if (p.chains && a.kind === "evm") a.chains = p.chains.filter((c) => EVM_CHAINS.some((e) => e.id === c));
      persist(); pushSnapshot();
    },

    "accounts:remove": (id) => {
      const d = need(data);
      d.accounts = d.accounts.filter((a) => a.id !== id);
      delete d.states[String(id)];
      persist(); pushSnapshot();
    },

    "garmin:connect": async (email, password) => {
      const d = need(data);
      const e = str(email, 200).trim();
      const p = str(password, 500);
      const secrets = await garmin.login(e, p, () => new Promise<string>((resolve) => {
        mfaResolver = resolve;
        send("garmin-mfa");
      })).finally(() => { mfaResolver = null; });
      d.garmin = { secrets, email: e, error: undefined };
      d.settings.onboarded = true;
      persist(true); pushSnapshot();
      void sync.run({ garmin: true });
      return true;
    },

    "garmin:mfa": (code) => { mfaResolver?.(str(code, 20)); },
    "garmin:cancel-mfa": () => { mfaResolver?.(""); },

    "garmin:disconnect": () => {
      const d = need(data);
      d.garmin = {};
      persist(); pushSnapshot();
    },

    "sync:now": (what) => {
      need(data);
      void sync.run(what && typeof what === "object" ? (what as { accountId?: string; garmin?: boolean }) : undefined);
    },

    "net:retry": () => applyNetwork(),

    "net:test": async () => {
      need(data);
      const mode = http.getMode();
      if (mode.kind === "blocked") return { ok: false, message: netStatus.message ?? "Network is blocked" };
      const r = await http.json<{ IsTor: boolean; IP: string }>("https://check.torproject.org/api/ip", { isolation: `check-${Date.now()}` });
      return { ok: r.IsTor === (mode.kind === "tor"), isTor: r.IsTor, ip: r.IP };
    },

    "net:new-identity": () => { if (http.getMode().kind === "tor") http.newIdentity(); },
    "net:violations": () => recentViolations(),

    activity: () => { lastActivity = Date.now(); },
  };

  function sanitizeNet(n: NetworkSettings): NetworkSettings {
    const torMode = ["off", "builtin", "external"].includes(n.tor) ? n.tor : "off";
    const externalSocks = /^(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/.test(String(n.externalSocks).trim()) ? String(n.externalSocks).trim() : "127.0.0.1:9050";
    const rpc = n.solanaRpc ? String(n.solanaRpc).trim() : undefined;
    return { tor: torMode, externalSocks, solanaRpc: rpc && /^https:\/\/[^\s]+$/.test(rpc) ? rpc : undefined, garminDirect: !!n.garminDirect };
  }
  const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 50);

  /* ---------------------------------------------------------- auto-lock */
  const autoLock = setInterval(() => {
    if (!data) return;
    const m = data.settings.security.autoLockMinutes;
    if (m > 0 && Date.now() - lastActivity > m * 60_000) void lock("Locked after inactivity");
  }, 15_000);
  autoLock.unref();

  return {
    channels: Object.keys(handlers),

    async invoke(channel, args) {
      const fn = handlers[channel];
      if (!fn) throw new Error(`Unknown call ${channel}`);
      if (channel !== "activity") lastActivity = Date.now();
      try {
        return await fn(...args);
      } catch (err) {
        if (err instanceof GarminMfaCancelled) throw new Error("Cancelled");
        if (err instanceof GarminError && err.kind === "blocked") throw new Error(`[blocked] ${err.message}`);
        throw new Error((err as Error).message);
      }
    },

    lock,

    screenLocked(reason) {
      if (data?.settings.security.lockOnSleep) void lock(reason);
    },

    resumed() {
      if (data && data.settings.network.tor !== "off" && netStatus.state === "error") void applyNetwork();
    },

    async shutdown() {
      tor.stop(false);
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      sync.abort();
      if (data && vault.unlocked) await vault.save(data).catch(() => undefined);
      vault.lock();
      data = null;
    },

    torOff: () => data?.settings.network.tor === "off",

    debugDump() {
      const s = snapshot();
      const accounts = s?.accounts.map((a) => ({ label: a.label, kind: a.kind, value: s.states[a.id]?.value, error: s.states[a.id]?.error, days: s.states[a.id]?.daily.length, trades: s.states[a.id]?.trades.length, holdings: s.states[a.id]?.holdings.length, notes: s.states[a.id]?.notes }));
      return { net: netStatus, sync: sync.status, violations: recentViolations(), accounts, garmin: s?.garmin };
    },

    dispose() {
      clearInterval(autoLock);
      stopViolations();
      tor.stop(false);
      sync.abort();
    },
  };
}
