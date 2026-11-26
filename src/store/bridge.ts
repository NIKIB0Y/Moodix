/*
 * Typed access to the backend (window.moodix: from electron/preload.cjs on the desktop, from
 * android-bridge.ts in the Android app).
 * In a plain browser during development there is no main process, so a small
 * in-memory stand-in is used instead; it is compiled out of production builds.
 */
import type { Snapshot } from "../core/vaultdata";
import type { Account, CheckIn, HealthDay, NetworkSettings, Settings } from "../core/types";
import { installAndroidBridge } from "./android-bridge";

type Events = "snapshot" | "net" | "sync" | "garmin-mfa" | "violation" | "error" | "window-state";
interface Raw {
  platform: string;
  call(channel: string, ...args: unknown[]): Promise<unknown>;
  on(event: Events, cb: (payload: unknown) => void): () => void;
}

declare global { interface Window { moodix?: Raw } }

export interface AddAccountInput { kind: Account["kind"]; label?: string; addresses: string; chains?: string[]; btc?: { script: string; gap: number } }

function make(raw: Raw) {
  const c = <T>(ch: string, ...a: unknown[]) => raw.call(ch, ...a) as Promise<T>;
  return {
    /** The desktop app (window controls, keyboard shortcuts). */
    desktop: raw.platform !== "browser" && raw.platform !== "android",
    /** The Android app. */
    android: raw.platform === "android",
    on: raw.on,
    status: () => c<{ exists: boolean; unlocked: boolean }>("vault:status"),
    create: (pw: string, net?: Partial<NetworkSettings>) => c<Snapshot>("vault:create", pw, net),
    unlock: (pw: string) => c<Snapshot>("vault:unlock", pw),
    lock: () => c<void>("vault:lock"),
    changePassword: (o: string, n: string) => c<void>("vault:change-password", o, n),
    erase: (pw: string) => c<void>("vault:erase", pw),
    exportBackup: () => c<boolean>("vault:export"),
    restoreBackup: (pw: string) => c<boolean>("vault:restore", pw),
    get: () => c<Snapshot | null>("data:get"),
    settings: (p: Partial<Settings>) => c<void>("data:settings", p),
    checkin: (x: CheckIn) => c<void>("data:checkin", x),
    addHealth: (d: HealthDay[]) => c<number>("data:add-health", d),
    demo: (on: boolean) => c<void>("data:demo", on),
    onboarded: () => c<void>("data:onboarded"),
    addAccount: (i: AddAccountInput) => c<string>("accounts:add", i),
    updateAccount: (id: string, p: Partial<Account>) => c<void>("accounts:update", id, p),
    removeAccount: (id: string) => c<void>("accounts:remove", id),
    garminConnect: (email: string, pw: string) => c<boolean>("garmin:connect", email, pw),
    garminMfa: (code: string) => c<void>("garmin:mfa", code),
    garminCancelMfa: () => c<void>("garmin:cancel-mfa"),
    garminDisconnect: () => c<void>("garmin:disconnect"),
    syncNow: (what?: { accountId?: string; garmin?: boolean }) => c<void>("sync:now", what),
    netRetry: () => c<void>("net:retry"),
    netTest: () => c<{ ok: boolean; isTor?: boolean; ip?: string; message?: string }>("net:test"),
    newIdentity: () => c<void>("net:new-identity"),
    activity: () => c<void>("activity"),
    win: {
      minimize: () => c<void>("window:minimize"),
      toggleMaximize: () => c<void>("window:toggle-maximize"),
      close: () => c<void>("window:close"),
      state: () => c<{ maximized: boolean }>("window:state"),
    },
  };
}

export type Bridge = ReturnType<typeof make>;

installAndroidBridge();
let bridge: Bridge;
if (window.moodix) bridge = make(window.moodix);
else if (import.meta.env.DEV) bridge = make((await import("./devbridge")).devBridge());
else throw new Error("Moodix must run inside its desktop app.");

export { bridge };

/** What Moodix runs on, for wording ("stays on this phone"). */
export const DEVICE = bridge.android ? "phone" : "computer";
/** A label with its keyboard shortcut, where there is a keyboard. */
export const withKeys = (label: string, keys: string) => (bridge.desktop ? `${label} (${keys})` : label);

/** Electron prefixes IPC errors; show only the message. */
export const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
