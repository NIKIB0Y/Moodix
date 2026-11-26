/*
 * Bitcoin extended public keys (xpub / ypub / zpub), derived locally with the audited
 * @scure/bip32 and @scure/btc-signer libraries. The extended key itself never leaves
 * this computer: only individual derived addresses are ever looked up.
 */
import { HDKey } from "@scure/bip32";
import * as btc from "@scure/btc-signer";

export type BtcScript = "p2pkh" | "p2sh-p2wpkh" | "p2wpkh" | "p2tr";

export const SCRIPT_NAMES: Record<BtcScript, string> = {
  p2pkh: "Legacy (1…)",
  "p2sh-p2wpkh": "Nested SegWit (3…)",
  p2wpkh: "Native SegWit (bc1q…)",
  p2tr: "Taproot (bc1p…)",
};

/** SLIP-132 version bytes for mainnet single-signature extended public keys. */
const VERSIONS = {
  xpub: { public: 0x0488b21e, private: 0x0488ade4, script: "p2pkh" as BtcScript },
  ypub: { public: 0x049d7cb2, private: 0x049d7878, script: "p2sh-p2wpkh" as BtcScript },
  zpub: { public: 0x04b24746, private: 0x04b2430c, script: "p2wpkh" as BtcScript },
};
type Prefix = keyof typeof VERSIONS;

export const isExtendedKey = (s: string) => /^[xyzXYZtuvUV]p(ub|rv)/.test(s.trim());

export interface ParsedXpub { key: HDKey; prefix: Prefix; defaultScript: BtcScript; depth: number }

/** Parses an extended public key, or explains why it can't be used. */
export function parseXpub(raw: string): ParsedXpub | { error: string } {
  const s = raw.trim();
  const prefix = s.slice(0, 4);
  if (/^[xyzYZ]prv/.test(s)) return { error: "That's a private key. Never paste it anywhere; Moodix only needs the public key (xpub/ypub/zpub)." };
  if (/^[tuvUV]pub/.test(s)) return { error: "Testnet keys aren't supported." };
  if (/^[YZ]pub/.test(s)) return { error: "Multisig keys (Ypub/Zpub) aren't supported. Add the wallet's addresses instead." };
  if (!(prefix in VERSIONS)) return { error: "Expected an xpub, ypub or zpub." };
  const v = VERSIONS[prefix as Prefix];
  try {
    const key = HDKey.fromExtendedKey(s, { public: v.public, private: v.private });
    if (key.privateKey) return { error: "That's a private key." };
    return { key, prefix: prefix as Prefix, defaultScript: v.script, depth: key.depth };
  } catch {
    return { error: "That extended key isn't valid (checksum or format)." };
  }
}

/** Address at chain/index (chain 0 = receive, 1 = change) for the given script type. */
export function deriveAddress(key: HDKey, script: BtcScript, chain: 0 | 1, index: number): string {
  const pub = key.deriveChild(chain).deriveChild(index).publicKey;
  if (!pub) throw new Error("Derivation failed");
  switch (script) {
    case "p2pkh": return btc.p2pkh(pub).address!;
    case "p2sh-p2wpkh": return btc.p2sh(btc.p2wpkh(pub)).address!;
    case "p2wpkh": return btc.p2wpkh(pub).address!;
    case "p2tr": return btc.p2tr(pub.subarray(1)).address!; // BIP86: key-path only, x-only internal key
  }
}

/** Gap limits offered in the UI; 20 is the BIP44 standard. */
export const GAP_LIMITS = [20, 50, 100] as const;
/** Hard ceiling on addresses checked per chain, whatever the gap. */
export const MAX_INDEX = 2000;
