/*
 * The vault: every piece of user data lives in one encrypted file.
 *
 *   key  = scrypt(password, salt, N=2^17, r=8, p=1) → 32 bytes   (≈128 MiB, ≈0.5 s)
 *   file = AES-256-GCM(key, iv, JSON) with the header as associated data
 *
 * The header (format, KDF parameters, salt) is authenticated, so it can't be
 * swapped for weaker parameters. A fresh 96-bit IV is used for every save.
 * Writes are atomic (temp file + fsync + rename) and the file is mode 0600.
 * The key exists only in memory while unlocked and is zeroed on lock.
 */
import { randomBytes, scrypt as scryptCb, createCipheriv, createDecipheriv, timingSafeEqual } from "node:crypto";
import { promises as fs, existsSync, openSync, writeSync, fsyncSync, closeSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

export interface KdfParams { alg: "scrypt"; N: number; r: number; p: number; salt: string }

interface VaultFile {
  format: "moodix-vault";
  v: 1;
  kdf: KdfParams;
  cipher: "aes-256-gcm";
  iv: string;
  tag: string;
  ct: string;
}

export const DEFAULT_KDF = { N: 2 ** 17, r: 8, p: 1 };

export class WrongPasswordError extends Error {
  constructor() { super("That password doesn't open this vault."); }
}
export class VaultCorruptError extends Error {}

function deriveKey(password: string, kdf: KdfParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password.normalize("NFKC"), Buffer.from(kdf.salt, "base64"), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 160 * kdf.N * kdf.r }, (err, key) =>
      err ? reject(err) : resolve(key));
  });
}

const aad = (f: Pick<VaultFile, "format" | "v" | "kdf" | "cipher">) => Buffer.from(JSON.stringify([f.format, f.v, f.kdf, f.cipher]));

export class Vault<T> {
  private key: Buffer | null = null;
  private kdf: KdfParams | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(readonly file: string, private kdfCost = DEFAULT_KDF) {}

  exists(): boolean { return existsSync(this.file); }
  get unlocked(): boolean { return this.key !== null; }

  /** Creates a new vault. Refuses to overwrite an existing one. */
  async create(password: string, data: T): Promise<void> {
    if (this.exists()) throw new Error("A vault already exists.");
    const kdf: KdfParams = { alg: "scrypt", ...this.kdfCost, salt: randomBytes(16).toString("base64") };
    this.key = await deriveKey(password, kdf);
    this.kdf = kdf;
    await fs.mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    await this.save(data);
  }

  async unlock(password: string): Promise<T> {
    const raw = await fs.readFile(this.file, "utf8");
    let f: VaultFile;
    try { f = JSON.parse(raw); } catch { throw new VaultCorruptError("The vault file is damaged."); }
    if (f.format !== "moodix-vault" || f.v !== 1 || f.kdf?.alg !== "scrypt" || f.cipher !== "aes-256-gcm") throw new VaultCorruptError("Unknown vault format.");
    if (f.kdf.N < 2 ** 14 || f.kdf.r < 8) throw new VaultCorruptError("Vault KDF parameters are too weak.");
    const key = await deriveKey(password, f.kdf);
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(f.iv, "base64"));
      d.setAAD(aad(f));
      d.setAuthTag(Buffer.from(f.tag, "base64"));
      const pt = Buffer.concat([d.update(Buffer.from(f.ct, "base64")), d.final()]);
      const data = JSON.parse(pt.toString("utf8")) as T;
      pt.fill(0);
      this.key = key;
      this.kdf = f.kdf;
      return data;
    } catch {
      key.fill(0);
      throw new WrongPasswordError();
    }
  }

  /** Encrypts and writes. Saves are serialised so two writes never interleave. */
  save(data: T): Promise<void> {
    const run = async () => {
      if (!this.key || !this.kdf) throw new Error("Vault is locked.");
      const header = { format: "moodix-vault" as const, v: 1 as const, kdf: this.kdf, cipher: "aes-256-gcm" as const };
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", this.key, iv);
      c.setAAD(aad(header));
      const pt = Buffer.from(JSON.stringify(data), "utf8");
      const ct = Buffer.concat([c.update(pt), c.final()]);
      pt.fill(0);
      const file: VaultFile = { ...header, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") };
      writeAtomic(this.file, JSON.stringify(file));
    };
    this.writing = this.writing.then(run, run);
    return this.writing;
  }

  /** Checks a password against the open vault without changing anything. */
  async verify(password: string): Promise<boolean> {
    if (!this.key || !this.kdf) return false;
    const k = await deriveKey(password, this.kdf);
    const ok = k.length === this.key.length && timingSafeEqual(k, this.key);
    k.fill(0);
    return ok;
  }

  async changePassword(oldPassword: string, newPassword: string, data: T): Promise<void> {
    if (!(await this.verify(oldPassword))) throw new WrongPasswordError();
    const kdf: KdfParams = { alg: "scrypt", ...this.kdfCost, salt: randomBytes(16).toString("base64") };
    const key = await deriveKey(newPassword, kdf);
    this.key?.fill(0);
    this.key = key;
    this.kdf = kdf;
    await this.save(data);
  }

  lock(): void {
    this.key?.fill(0);
    this.key = null;
    this.kdf = null;
  }

  /** Deletes the vault file (after the caller has confirmed). */
  async destroy(): Promise<void> {
    this.lock();
    await this.writing.catch(() => undefined);
    if (this.exists()) {
      // overwrite before unlinking; on SSDs/COW filesystems this is best-effort
      const size = (await fs.stat(this.file)).size;
      await fs.writeFile(this.file, randomBytes(size));
      unlinkSync(this.file);
    }
  }
}

function writeAtomic(file: string, contents: string) {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // On Windows a virus scanner can hold the file for a moment; try again briefly.
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(String(code))) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
}
