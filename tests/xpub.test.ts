import { describe, expect, it } from "vitest";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { deriveAddress, parseXpub, type BtcScript } from "../src/core/xpub";

/* Reference wallet from BIP44/49/84/86: "abandon abandon … about". */
const seed = mnemonicToSeedSync("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
const accountKey = (path: string, versions: { private: number; public: number }) =>
  HDKey.fromMasterSeed(seed, versions).derive(path).publicExtendedKey;

const parsed = (s: string) => {
  const p = parseXpub(s);
  if ("error" in p) throw new Error(p.error);
  return p;
};

describe("extended public keys", () => {
  it("BIP84 zpub → native SegWit, matches the published vectors", () => {
    const zpub = accountKey("m/84'/0'/0'", { private: 0x04b2430c, public: 0x04b24746 });
    expect(zpub).toBe("zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs");
    const p = parsed(zpub);
    expect(p.defaultScript).toBe("p2wpkh");
    expect(deriveAddress(p.key, "p2wpkh", 0, 0)).toBe("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    expect(deriveAddress(p.key, "p2wpkh", 1, 0)).toBe("bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el");
  });
  it("BIP49 ypub → nested SegWit", () => {
    const p = parsed(accountKey("m/49'/0'/0'", { private: 0x049d7878, public: 0x049d7cb2 }));
    expect(p.defaultScript).toBe("p2sh-p2wpkh");
    expect(deriveAddress(p.key, "p2sh-p2wpkh", 0, 0)).toBe("37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf");
  });
  it("BIP44 xpub → legacy", () => {
    const p = parsed(accountKey("m/44'/0'/0'", { private: 0x0488ade4, public: 0x0488b21e }));
    expect(deriveAddress(p.key, "p2pkh", 0, 0)).toBe("1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA");
  });
  it("BIP86 xpub → Taproot when chosen", () => {
    const p = parsed(accountKey("m/86'/0'/0'", { private: 0x0488ade4, public: 0x0488b21e }));
    expect(deriveAddress(p.key, "p2tr" as BtcScript, 0, 0)).toBe("bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr");
  });
  it("refuses private keys, multisig, testnet and bad checksums", () => {
    const xprv = HDKey.fromMasterSeed(seed).derive("m/84'/0'/0'").privateExtendedKey;
    expect(parseXpub(xprv)).toMatchObject({ error: expect.stringMatching(/private key/) });
    expect(parseXpub("Zpub74ePDFakeKey")).toMatchObject({ error: expect.stringMatching(/Multisig/) });
    expect(parseXpub("tpubFake")).toMatchObject({ error: expect.stringMatching(/Testnet/) });
    const z = accountKey("m/84'/0'/0'", { private: 0x04b2430c, public: 0x04b24746 });
    expect(parseXpub(z.slice(0, -1) + (z.endsWith("s") ? "t" : "s"))).toMatchObject({ error: expect.stringMatching(/isn't valid/) });
  });
});
