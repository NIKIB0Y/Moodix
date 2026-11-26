import type { NetClient } from "../http";
import type { HlSpotCtx, HlSpotMeta } from "./hyperliquid";
import type { ISODate } from "../../core/types";
import { toISODate } from "../../core/stats";
import { createHash } from "node:crypto";

export const HL_INFO = "https://api.hyperliquid.xyz/info";

/** Local calendar date of a timestamp (ms). */
export const dayOf = (ms: number): ISODate => toISODate(new Date(ms));

export const localIso = (ms: number) => {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};

/** Daily closes and current prices, from Hyperliquid's public candles (no key needed). Cached per sync run. */
export class PriceService {
  private daily = new Map<string, Promise<Map<ISODate, number>>>();
  private mids: Promise<Record<string, string>> | null = null;
  private spot: Promise<[HlSpotMeta, HlSpotCtx[]]> | null = null;
  constructor(private http: NetClient, private isolation = "prices") {}

  history(coin: string, days = 400): Promise<Map<ISODate, number>> {
    let p = this.daily.get(coin);
    if (!p) {
      const end = Date.now(), start = end - days * 86_400_000;
      p = this.http.json<{ t: number; c: string }[]>(HL_INFO, { isolation: this.isolation, json: { type: "candleSnapshot", req: { coin, interval: "1d", startTime: start, endTime: end } } })
        .then((cs) => new Map(cs.map((c) => [dayOf(c.t), num(c.c)])));
      this.daily.set(coin, p);
    }
    return p;
  }

  /** Hyperliquid spot tokens, markets and mid prices (public, the same for everyone). */
  hlSpot(): Promise<[HlSpotMeta, HlSpotCtx[]]> {
    this.spot ??= this.http.json<[HlSpotMeta, HlSpotCtx[]]>(HL_INFO, { isolation: this.isolation, json: { type: "spotMetaAndAssetCtxs" } });
    return this.spot;
  }

  async current(coin: string): Promise<number | undefined> {
    this.mids ??= this.http.json<Record<string, string>>(HL_INFO, { isolation: this.isolation, json: { type: "allMids" } });
    const m = await this.mids;
    return m[coin] !== undefined ? num(m[coin]) : undefined;
  }
}

/**
 * Tor circuit key for an address. Every address gets its own circuit, so no
 * provider (or exit relay) can link two of your addresses through a shared exit.
 * Hashed so the raw address never appears in the SOCKS credentials.
 */
export const isolationFor = (address: string) => `addr-${createHash("sha256").update(address.trim().toLowerCase()).digest("hex").slice(0, 20)}`;

export interface SyncCtx {
  http: NetClient;
  prices: PriceService;
  /** Isolation key of the account's (first) address. */
  isolation: string;
  /** Isolation key for any other address the tracker queries (Bitcoin accounts hold several). */
  isolationFor(address: string): string;
  /** Random pause between addresses when on Tor, so queries can't be linked by timing (short: for many derived addresses). */
  jitter(short?: boolean): Promise<void>;
  today: ISODate;
  solanaRpc?: string;
  progress(msg: string): void;
}
