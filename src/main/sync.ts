import type { Account, AccountState, HealthDay, ISODate, SyncStatus } from "../core/types";
import type { GarminSecrets } from "../core/vaultdata";
import { emptyState } from "../core/types";
import type { VaultData } from "../core/vaultdata";
import type { NetClient } from "./http";
import { GarminClient, GarminError, syncGarmin } from "./garmin";
import { PriceService, isolationFor, type SyncCtx } from "./accounts/common";
import { syncHyperliquid } from "./accounts/hyperliquid";
import { syncDydx } from "./accounts/dydx";
import { syncEvm } from "./accounts/evm";
import { syncBitcoin } from "./accounts/bitcoin";
import { syncSolana } from "./accounts/solana";
import { mergeHealth } from "../importers";
import { addDays, today } from "../core/stats";
import { randomInt } from "node:crypto";

const TRACKERS: Record<Account["kind"], (a: Account, prev: AccountState, ctx: SyncCtx) => Promise<AccountState>> = {
  hyperliquid: syncHyperliquid, dydx: syncDydx, evm: syncEvm, bitcoin: syncBitcoin, solana: syncSolana,
};

export interface SyncHost {
  data(): VaultData | null;
  http: NetClient;
  garmin: GarminClient;
  onTor(): boolean;
  /** Persist the vault and push a fresh snapshot to the UI. */
  changed(): void;
  status(s: SyncStatus): void;
}

export class SyncEngine {
  status: SyncStatus = { running: false };
  private generation = 0;
  private timer: NodeJS.Timeout | null = null;
  /** Requests that arrived while a sync was running; they run right after it. */
  private queued: { all: boolean; garmin: boolean; accounts: Set<string> } = { all: false, garmin: false, accounts: new Set() };

  constructor(private host: SyncHost) {}

  private set(s: Partial<SyncStatus>) {
    this.status = { ...this.status, ...s };
    this.host.status(this.status);
  }

  /** Cancels a running sync (results that arrive later are dropped). */
  abort() {
    this.generation++;
    this.queued = { all: false, garmin: false, accounts: new Set() };
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.set({ running: false, step: undefined });
  }

  /** Re-checks every 5 minutes whether a sync is due. */
  schedule() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      const d = this.host.data();
      if (!d || this.status.running) return;
      const last = this.status.lastRun ? Date.parse(this.status.lastRun) : 0;
      if (Date.now() - last > d.settings.syncEveryHours * 3_600_000) void this.run();
    }, 5 * 60_000);
    this.timer.unref?.();
  }

  async run(only?: { garmin?: boolean; accountId?: string }): Promise<void> {
    const d0 = this.host.data();
    if (!d0) return;
    if (this.status.running) {
      if (!only) this.queued.all = true;
      else if (only.garmin) this.queued.garmin = true;
      else if (only.accountId) this.queued.accounts.add(only.accountId);
      return;
    }
    const gen = ++this.generation;
    const alive = () => gen === this.generation && this.host.data() !== null;
    const errors: string[] = [];
    this.set({ running: true, step: "Starting", errors: [] });
    const tor = this.host.onTor();
    const jitter = (short?: boolean) => (tor ? new Promise<void>((r) => setTimeout(r, short ? randomInt(600, 2600) : randomInt(2500, 9000))) : Promise.resolve());

    try {
      /* ---- Garmin ---- */
      const g = d0.garmin;
      if (g.secrets && (!only || only.garmin)) {
        const d = this.host.data()!;
        const last = d.health.filter((h) => h.source === "garmin-sync").map((h) => h.date).sort().pop();
        const from: ISODate = last ? addDays(last, -2) : addDays(today(), -(d.settings.garminInitialDays - 1));
        this.set({ step: "Garmin" });
        try {
          const save = (r: { days: HealthDay[]; secrets: GarminSecrets; displayName: string }) => {
            if (!alive()) return;
            const cur = this.host.data()!;
            cur.health = mergeHealth(r.days, cur.health.filter((h) => h.source !== "demo"));
            cur.garmin = { ...cur.garmin, secrets: r.secrets, displayName: r.displayName };
            this.host.changed();
          };
          const r = await syncGarmin(this.host.garmin, g.secrets, from, today(), g.displayName,
            (done, total) => alive() && this.set({ step: `Garmin · day ${done} of ${total}` }), undefined, save);
          if (!alive()) return;
          const cur = this.host.data()!;
          cur.health = mergeHealth(r.days, cur.health.filter((h) => h.source !== "demo"));
          cur.garmin = { ...cur.garmin, secrets: r.secrets, displayName: r.displayName, lastSync: new Date().toISOString(), error: r.failed ? `${r.failed} requests failed; they'll be retried next sync.` : undefined };
          this.host.changed();
        } catch (e) {
          if (!alive()) return;
          const cur = this.host.data()!;
          const msg = (e as Error).message;
          cur.garmin = { ...cur.garmin, error: msg };
          if (e instanceof GarminError && /signed you out/.test(msg)) cur.garmin.secrets = undefined;
          errors.push(`Garmin: ${msg}`);
          this.host.changed();
        }
      }

      /* ---- accounts ---- */
      const accounts = this.host.data()!.accounts.filter((a) => !a.demo && (!only || only.accountId === a.id || (!only.accountId && !only.garmin)));
      if (tor) shuffle(accounts);
      const prices = new PriceService(this.host.http, "prices");
      for (const [i, a] of accounts.entries()) {
        if (!alive()) return;
        if (i > 0 || g.secrets) await jitter();
        const label = a.label || a.kind;
        this.set({ step: `${label}` });
        const prev = this.host.data()!.states[a.id] ?? emptyState(a.id);
        const ctx: SyncCtx = {
          http: this.host.http, prices, today: today(),
          isolation: isolationFor(a.addresses[0]), isolationFor, jitter,
          solanaRpc: this.host.data()!.settings.network.solanaRpc,
          progress: (m) => alive() && this.set({ step: `${label} · ${m}` }),
        };
        try {
          const next = await TRACKERS[a.kind](a, prev, ctx);
          if (!alive()) return;
          this.host.data()!.states[a.id] = next;
        } catch (e) {
          if (!alive()) return;
          const msg = (e as Error).message;
          errors.push(`${label}: ${msg}`);
          this.host.data()!.states[a.id] = { ...prev, error: msg };
        }
        this.host.changed();
      }
    } finally {
      if (gen === this.generation) {
        this.set({ running: false, step: undefined, lastRun: new Date().toISOString(), errors });
        const q = this.queued;
        this.queued = { all: false, garmin: false, accounts: new Set() };
        if (q.all) void this.run();
        else {
          const next = async () => {
            if (q.garmin) await this.run({ garmin: true });
            for (const id of q.accounts) await this.run({ accountId: id });
          };
          if (q.garmin || q.accounts.size) void next();
        }
      }
    }
  }
}

function shuffle<T>(xs: T[]) {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
}
