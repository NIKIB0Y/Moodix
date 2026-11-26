import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS, type CheckIn, type HealthDay, type Settings, type Trade } from "../core/types";
import { generateDemo } from "../core/demo";
import { mergeHealth } from "../importers";
import { setCurrency } from "../core/format";
import * as db from "./db";

export interface Data {
  health: HealthDay[];
  trades: Trade[];
  checkins: CheckIn[];
  settings: Settings;
}

interface Store extends Data {
  loaded: boolean;
  /** True while any demo rows are present. */
  isDemo: boolean;
  loadDemo(): Promise<void>;
  clearDemo(): Promise<void>;
  addHealth(days: HealthDay[]): Promise<{ added: number; updated: number }>;
  addTrades(trades: Trade[]): Promise<{ added: number; duplicates: number }>;
  deleteTrade(id: string): Promise<void>;
  saveCheckIn(c: CheckIn): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  eraseAll(): Promise<void>;
  exportBackup(): string;
  restoreBackup(json: string): Promise<void>;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Data>({ health: [], trades: [], checkins: [], settings: DEFAULT_SETTINGS });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    db.loadAll().then((s) => {
      const settings = { ...DEFAULT_SETTINGS, ...s.settings, guardrails: { ...DEFAULT_SETTINGS.guardrails, ...s.settings?.guardrails } };
      setCurrency(settings.currency);
      setData({ health: sortH(s.health), trades: s.trades, checkins: s.checkins, settings });
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, []);

  const isDemo = useMemo(() => data.health.some((d) => d.source === "demo") || data.trades.some((t) => t.source === "demo"), [data]);

  const clearDemo = useCallback(async () => {
    const h = data.health.filter((d) => d.source === "demo").map((d) => d.date);
    const t = data.trades.filter((x) => x.source === "demo").map((x) => x.id);
    await db.remove("health", h);
    await db.remove("trades", t);
    // demo check-ins share dates with demo health days
    const demoDates = new Set(h);
    const c = data.checkins.filter((x) => demoDates.has(x.date)).map((x) => x.date);
    await db.remove("checkins", c);
    setData((d) => ({
      ...d,
      health: d.health.filter((x) => x.source !== "demo"),
      trades: d.trades.filter((x) => x.source !== "demo"),
      checkins: d.checkins.filter((x) => !demoDates.has(x.date)),
    }));
  }, [data]);

  const loadDemo = useCallback(async () => {
    const demo = generateDemo();
    await db.clear("health", "trades", "checkins");
    await db.putMany("health", demo.health);
    await db.putMany("trades", demo.trades);
    await db.putMany("checkins", demo.checkins);
    const settings = { ...data.settings, onboarded: true };
    await db.setMeta("settings", settings);
    setData({ health: demo.health, trades: demo.trades, checkins: demo.checkins, settings });
  }, [data.settings]);

  const addHealth = useCallback(async (days: HealthDay[]) => {
    // Real data replaces demo data entirely, so the two never mix in the analysis.
    const base = data.health.filter((d) => d.source !== "demo");
    if (data.health.length !== base.length) await clearDemo();
    const existing = new Map(base.map((d) => [d.date, d]));
    // New import wins for the fields it has; old values fill the rest.
    const merged = mergeHealth(days, base);
    const added = days.filter((d) => !existing.has(d.date)).length;
    const touched = new Set(days.map((d) => d.date));
    await db.putMany("health", merged.filter((d) => touched.has(d.date)));
    setData((d) => ({ ...d, health: sortH(merged), settings: { ...d.settings, onboarded: true } }));
    await db.setMeta("settings", { ...data.settings, onboarded: true });
    return { added, updated: days.length - added };
  }, [data, clearDemo]);

  const addTrades = useCallback(async (trades: Trade[]) => {
    const real = data.trades.filter((t) => t.source !== "demo");
    if (real.length !== data.trades.length) await clearDemo();
    const ids = new Set(real.map((t) => t.id));
    const fresh = trades.filter((t) => !ids.has(t.id));
    await db.putMany("trades", fresh);
    setData((d) => ({ ...d, trades: [...d.trades.filter((t) => t.source !== "demo"), ...fresh], settings: { ...d.settings, onboarded: true } }));
    await db.setMeta("settings", { ...data.settings, onboarded: true });
    return { added: fresh.length, duplicates: trades.length - fresh.length };
  }, [data, clearDemo]);

  const deleteTrade = useCallback(async (id: string) => {
    await db.remove("trades", [id]);
    setData((d) => ({ ...d, trades: d.trades.filter((t) => t.id !== id) }));
  }, []);

  const saveCheckIn = useCallback(async (c: CheckIn) => {
    await db.putMany("checkins", [c]);
    setData((d) => ({ ...d, checkins: [...d.checkins.filter((x) => x.date !== c.date), c] }));
  }, []);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const settings = { ...data.settings, ...patch, guardrails: { ...data.settings.guardrails, ...patch.guardrails } };
    setCurrency(settings.currency);
    await db.setMeta("settings", settings);
    setData((d) => ({ ...d, settings }));
  }, [data.settings]);

  const eraseAll = useCallback(async () => {
    await db.clear("health", "trades", "checkins", "meta");
    setData({ health: [], trades: [], checkins: [], settings: DEFAULT_SETTINGS });
  }, []);

  const exportBackup = useCallback(() => JSON.stringify({ moodixBackup: 1, exportedAt: new Date().toISOString(), ...data }, null, 1), [data]);

  const restoreBackup = useCallback(async (json: string) => {
    const b = JSON.parse(json);
    if (!b || b.moodixBackup !== 1 || !Array.isArray(b.health) || !Array.isArray(b.trades)) throw new Error("This isn't a Moodix backup file.");
    await db.clear("health", "trades", "checkins");
    await db.putMany("health", b.health);
    await db.putMany("trades", b.trades);
    await db.putMany("checkins", b.checkins ?? []);
    const settings = { ...DEFAULT_SETTINGS, ...b.settings, onboarded: true };
    await db.setMeta("settings", settings);
    setCurrency(settings.currency);
    setData({ health: sortH(b.health), trades: b.trades, checkins: b.checkins ?? [], settings });
  }, []);

  const value: Store = { ...data, loaded, isDemo, loadDemo, clearDemo, addHealth, addTrades, deleteTrade, saveCheckIn, updateSettings, eraseAll, exportBackup, restoreBackup };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

const sortH = (h: HealthDay[]) => [...h].sort((a, b) => a.date.localeCompare(b.date));
