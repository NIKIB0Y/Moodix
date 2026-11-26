import type { Account, AccountState, CheckIn, GarminStatus, HealthDay, NetStatus, Settings, SyncStatus } from "./types";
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
  checkins: CheckIn[];
  accounts: Account[];
  states: Record<string, AccountState>;
  garmin: { secrets?: GarminSecrets; email?: string; displayName?: string; lastSync?: string; error?: string };
}

export const emptyVault = (): VaultData => ({ v: 1, settings: DEFAULT_SETTINGS, health: [], checkins: [], accounts: [], states: {}, garmin: {} });

/** What the UI receives: no secrets. */
export interface Snapshot {
  settings: Settings;
  health: HealthDay[];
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
  };
}
