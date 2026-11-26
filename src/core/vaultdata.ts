import type { Account, AccountState, CheckIn, GarminActivity, GarminFitness, GarminStatus, HealthDay, NetStatus, Settings, SyncStatus } from "./types";
import { DEFAULT_SETTINGS } from "./types";

/** Garmin OAuth tokens. Lives only inside the encrypted vault; never sent to the UI. */
export interface GarminSecrets {
  oauth1: { token: string; secret: string; mfaToken?: string };
  oauth2: { access_token: string; refresh_token?: string; expires_at: number; refresh_token_expires_at?: number };
  consumer?: { key: string; secret: string };
}

/** Everything the vault file holds once decrypted. */
export interface VaultData {
  v: 1;
  settings: Settings;
  health: HealthDay[];
  /** Recorded Garmin activities, newest last. */
  activities: GarminActivity[];
  checkins: CheckIn[];
  accounts: Account[];
  states: Record<string, AccountState>;
  garmin: {
    secrets?: GarminSecrets; email?: string; displayName?: string; lastSync?: string; error?: string;
    fitness?: GarminFitness;
    /**
     * Which version of the Garmin fields the synced days hold. Version 2 added naps, sleep need,
     * SpO2, skin temperature, VO2 max, endurance score and activities; older days are fetched
     * again once, resuming at `backfillNext` if a sync is interrupted.
     */
    dataVersion?: number;
    backfillNext?: string;
  };
}

/** Bump when the Garmin sync starts reading new fields that older synced days don't have. */
export const GARMIN_DATA_VERSION = 2;

export const emptyVault = (): VaultData => ({ v: 1, settings: DEFAULT_SETTINGS, health: [], activities: [], checkins: [], accounts: [], states: {}, garmin: {} });

/** What the UI receives: no secrets. */
export interface Snapshot {
  settings: Settings;
  health: HealthDay[];
  activities: GarminActivity[];
  checkins: CheckIn[];
  accounts: Account[];
  states: Record<string, AccountState>;
  garmin: GarminStatus;
  net: NetStatus;
  sync: SyncStatus;
}

export function withDefaults(d: Partial<VaultData>): VaultData {
  const s = d.settings ?? DEFAULT_SETTINGS;
  return {
    ...emptyVault(),
    ...d,
    v: 1,
    settings: {
      ...DEFAULT_SETTINGS, ...s,
      // Only the current rule keys, as finite non-negative numbers (older vaults had day-trading rules).
      guardrails: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.guardrails).map(([k, def]) => {
        const v = (s.guardrails as unknown as Record<string, unknown> | undefined)?.[k];
        return [k, typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : def];
      })) as unknown as Settings["guardrails"],
      security: { ...DEFAULT_SETTINGS.security, ...s.security },
      network: { ...DEFAULT_SETTINGS.network, ...s.network },
    },
    garmin: d.garmin ?? {},
    activities: Array.isArray(d.activities) ? d.activities : [],
  };
}
