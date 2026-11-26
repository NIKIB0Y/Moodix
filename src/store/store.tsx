import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS, type Account, type AccountState, type CheckIn, type GarminActivity, type GarminStatus, type HealthDay, type NetStatus, type NetworkSettings, type Settings, type SyncStatus } from "../core/types";
import type { Snapshot } from "../core/vaultdata";
import { bridge, type AddAccountInput } from "./bridge";

export type Phase = "loading" | "setup" | "locked" | "unlocked";

interface Store {
  phase: Phase;
  settings: Settings;
  health: HealthDay[];
  activities: GarminActivity[];
  checkins: CheckIn[];
  accounts: Account[];
  states: Record<string, AccountState>;
  garmin: GarminStatus;
  net: NetStatus;
  sync: SyncStatus;
  isDemo: boolean;
  /** Set while Garmin waits for an MFA code. */
  mfaPending: boolean;
  violations: string[];
  create(pw: string, net?: Partial<NetworkSettings>): Promise<void>;
  unlock(pw: string): Promise<void>;
  lock(): Promise<void>;
  updateSettings(p: Partial<Settings>): Promise<void>;
  saveCheckIn(c: CheckIn): Promise<void>;
  setDemo(on: boolean): Promise<void>;
  addHealth(d: HealthDay[]): Promise<number>;
  addAccount(i: AddAccountInput): Promise<string>;
  updateAccount(id: string, p: Partial<Account>): Promise<void>;
  removeAccount(id: string): Promise<void>;
  connectGarmin(email: string, pw: string): Promise<void>;
  submitMfa(code: string): Promise<void>;
  cancelMfa(): Promise<void>;
}

const EMPTY: Snapshot = {
  settings: DEFAULT_SETTINGS, health: [], activities: [], checkins: [], accounts: [], states: {},
  garmin: { connected: false }, net: { mode: "off", state: "blocked" }, sync: { running: false },
};

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [snap, setSnap] = useState<Snapshot>(EMPTY);
  const [mfaPending, setMfa] = useState(false);
  const [violations, setViolations] = useState<string[]>([]);

  useEffect(() => {
    const offs = [
      bridge.on("snapshot", (s) => { if (s) { setSnap(s as Snapshot); setPhase("unlocked"); } }),
      bridge.on("net", (n) => setSnap((s) => ({ ...s, net: n as NetStatus }))),
      bridge.on("sync", (y) => setSnap((s) => ({ ...s, sync: y as SyncStatus }))),
      bridge.on("garmin-mfa", () => setMfa(true)),
      bridge.on("violation", (v) => setViolations((xs) => [...xs.slice(-9), String(v)])),
    ];
    bridge.status().then(async (st) => {
      if (!st.exists) return setPhase("setup");
      if (!st.unlocked) return setPhase("locked");
      const s = await bridge.get();
      if (s) { setSnap(s); setPhase("unlocked"); } else setPhase("locked");
    }).catch(() => setPhase("locked"));
    return () => offs.forEach((f) => f());
  }, []);

  const unlocked = (s: Snapshot) => { setSnap(s); setPhase("unlocked"); };
  const create = useCallback(async (pw: string, net?: Partial<NetworkSettings>) => unlocked(await bridge.create(pw, net)), []);
  const unlock = useCallback(async (pw: string) => unlocked(await bridge.unlock(pw)), []);

  const isDemo = useMemo(() => snap.accounts.some((a) => a.demo) || snap.health.some((h) => h.source === "demo"), [snap]);

  const value: Store = {
    phase, ...snap, isDemo, mfaPending, violations,
    create, unlock,
    lock: () => bridge.lock(),
    updateSettings: (p) => bridge.settings(p),
    saveCheckIn: (c) => bridge.checkin(c),
    setDemo: (on) => bridge.demo(on),
    addHealth: (d) => bridge.addHealth(d),
    addAccount: (i) => bridge.addAccount(i),
    updateAccount: (id, p) => bridge.updateAccount(id, p),
    removeAccount: (id) => bridge.removeAccount(id),
    connectGarmin: async (email, pw) => { try { await bridge.garminConnect(email, pw); } finally { setMfa(false); } },
    submitMfa: async (code) => { setMfa(false); await bridge.garminMfa(code); },
    cancelMfa: async () => { setMfa(false); await bridge.garminCancelMfa(); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}
