import { describe, expect, it } from "vitest";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { syncBitcoin, MEMPOOL_ONION } from "../src/main/accounts/bitcoin";
import { deriveAddress, parseXpub } from "../src/core/xpub";
import { isolationFor, type SyncCtx } from "../src/main/accounts/common";
import { emptyState, type Account } from "../src/core/types";

const seed = mnemonicToSeedSync("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
const zpub = HDKey.fromMasterSeed(seed, { private: 0x04b2430c, public: 0x04b24746 }).derive("m/84'/0'/0'").publicExtendedKey;
const key = (parseXpub(zpub) as { key: HDKey }).key;
const addr = (c: 0 | 1, i: number) => deriveAddress(key, "p2wpkh", c, i);

/** A fake Esplora: receive #0 and #3 and change #1 have history. */
function fakeCtx() {
  const used = new Map<string, number>([[addr(0, 0), 150_000], [addr(0, 3), 50_000], [addr(1, 1), 25_000]]);
  const requests: { url: string; isolation?: string }[] = [];
  const http = {
    getMode: () => ({ kind: "tor" as const, host: "127.0.0.1", port: 1 }),
    json: async (url: string, o: { isolation?: string }) => {
      requests.push({ url, isolation: o.isolation });
      const a = url.match(/\/address\/([^/]+)/)![1];
      const sats = used.get(a) ?? 0;
      if (url.endsWith(`/address/${a}`)) {
        const n = sats ? 1 : 0;
        return { chain_stats: { funded_txo_sum: sats, spent_txo_sum: 0, tx_count: n }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } };
      }
      return sats ? [{ txid: `tx-${a}`, status: { confirmed: true, block_time: 1_790_000_000 }, vin: [], vout: [{ scriptpubkey_address: a, value: sats }] }] : [];
    },
  };
  const ctx = {
    http, today: "2026-11-26", isolation: isolationFor(zpub), isolationFor, jitter: async () => undefined, progress: () => undefined,
    prices: { history: async () => new Map([["2026-11-25", 60_000], ["2026-11-26", 61_000]]), current: async () => 61_000 },
  } as unknown as SyncCtx;
  return { ctx, requests };
}

describe("xpub scanning", () => {
  const account: Account = { id: "w", kind: "bitcoin", label: "Cold", addresses: [zpub], btc: { script: "p2wpkh", gap: 20 }, inEdge: false, addedAt: "2026-11-26" };

  it("follows the gap limit, isolates every address, and never sends the extended key", async () => {
    const { ctx, requests } = fakeCtx();
    const s = await syncBitcoin(account, emptyState("w"), ctx);
    const summaries = requests.filter((r) => /\/address\/[^/]+$/.test(r.url));
    const scanned = new Set(summaries.map((r) => r.url.split("/").pop()));
    // receive: highest used #3 → checked through #23; change: highest used #1 → through #21
    for (let i = 0; i <= 23; i++) expect(scanned.has(addr(0, i))).toBe(true);
    expect(scanned.has(addr(0, 24))).toBe(false);
    for (let i = 0; i <= 21; i++) expect(scanned.has(addr(1, i))).toBe(true);
    expect(scanned.has(addr(1, 22))).toBe(false);
    expect(s.value).toBeCloseTo(0.00225 * 61_000);
    // privacy
    expect(requests.every((r) => !r.url.includes(zpub))).toBe(true);
    expect(requests.every((r) => r.url.startsWith(MEMPOOL_ONION))).toBe(true);
    for (const r of requests) expect(r.isolation).toBe(isolationFor(r.url.match(/\/address\/([^/]+)/)![1]));
    expect(new Set(summaries.map((r) => r.isolation)).size).toBe(summaries.length);
  });

  it("checks only used addresses on the next sync and keeps their history", async () => {
    const { ctx } = fakeCtx();
    const first = await syncBitcoin(account, emptyState("w"), ctx);
    const again = fakeCtx();
    const s = await syncBitcoin(account, first, again.ctx);
    const summaries = again.requests.filter((r) => /\/address\/[^/]+$/.test(r.url));
    expect(summaries.length).toBe(4 + 2); // receive #0–#3 and change #0–#1; the gap waits for the twice-daily rescan
    expect(again.requests.some((r) => r.url.includes("/txs/"))).toBe(false); // nothing new: no transaction pages
    expect(s.value).toBeCloseTo(first.value!);
  });
});

import { syncBitcoin as sync2 } from "../src/main/accounts/bitcoin";
describe("long Bitcoin histories", () => {
  it("fetch a slice per sync and resume older history next time", async () => {
    const a = addr(0, 0);
    const txs = Array.from({ length: 700 }, (_, i) => ({ txid: `t${i}`, status: { confirmed: true, block_time: 1_790_000_000 - i * 600 }, vin: [], vout: [{ scriptpubkey_address: a, value: 1000 }] }));
    const pagesSeen: string[] = [];
    const http = {
      getMode: () => ({ kind: "direct" as const }),
      json: async (url: string) => {
        if (url.endsWith(`/address/${a}`)) return { chain_stats: { funded_txo_sum: 700_000, spent_txo_sum: 0, tx_count: 700 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } };
        const m = url.match(/\/txs\/chain(?:\/(t\d+))?$/);
        if (m) {
          pagesSeen.push(m[1] ?? "start");
          const from = m[1] ? Number(m[1].slice(1)) + 1 : 0;
          return txs.slice(from, from + 25);
        }
        return { chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } };
      },
    };
    const ctx = { http, today: "2026-11-26", isolation: "x", isolationFor, jitter: async () => undefined, progress: () => undefined,
      prices: { history: async () => new Map(), current: async () => 60_000 } } as unknown as SyncCtx;
    const acct: Account = { id: "b", kind: "bitcoin", label: "Busy", addresses: [a], inEdge: false, addedAt: "2026-11-26" };
    let s = await sync2(acct, emptyState("b"), ctx);
    expect((s.raw as { addrs: Record<string, { txs: unknown[]; resume?: string }> }).addrs[a].txs).toHaveLength(300);
    expect(s.notes!.join(" ")).toMatch(/still loading/);
    s = await sync2(acct, s, ctx);
    expect((s.raw as { addrs: Record<string, { txs: unknown[] }> }).addrs[a].txs).toHaveLength(600);
    s = await sync2(acct, s, ctx);
    const info = (s.raw as { addrs: Record<string, { txs: unknown[]; resume?: string }> }).addrs[a];
    expect(info.txs).toHaveLength(700);
    expect(info.resume).toBeUndefined();
    expect(s.notes!.join(" ")).not.toMatch(/still loading/);
  });
});
