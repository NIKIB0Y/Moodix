/*
 * The Android backend (src/main/android.ts), run as the phone runs it: a Node child process
 * spoken to over stdin/stdout. Runs on the desktop's Node, same major version as the phone's.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { build } from "esbuild";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moodix-android-"));
const bundle = path.join(tmp, "backend.cjs");
const PW = "orbit maple cactus velvet lantern";

type Msg = { t: string; id?: number; ok?: boolean; value?: unknown; error?: string; ch?: string; payload?: unknown; op?: string; args?: unknown; channels?: string[] };

class Backend {
  proc: ChildProcessWithoutNullStreams;
  msgs: Msg[] = [];
  raw: string[] = [];
  stderr = "";
  private waiters: { test(m: Msg): boolean; resolve(m: Msg): void }[] = [];
  private nextId = 1;
  exited: Promise<number | null>;

  constructor(userData: string, cache: string) {
    this.proc = spawn(process.execPath, [bundle], { env: { MOODIX_USER_DATA: userData, TMPDIR: cache, PATH: process.env.PATH }, stdio: "pipe" });
    let buf = "";
    this.proc.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const l of lines) {
        this.raw.push(l);
        const m = JSON.parse(l) as Msg; // every stdout line must be a protocol message
        this.msgs.push(m);
        this.waiters = this.waiters.filter((w) => (w.test(m) ? (w.resolve(m), false) : true));
      }
    });
    this.proc.stderr.on("data", (d: Buffer) => { this.stderr += d.toString(); });
    this.exited = new Promise((r) => this.proc.on("exit", (code) => r(code)));
  }
  wait(test: (m: Msg) => boolean, ms = 20_000): Promise<Msg> {
    const hit = this.msgs.find(test);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out; stderr: ${this.stderr.slice(-400)}`)), ms);
      this.waiters.push({ test, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  }
  send(m: object) { this.proc.stdin.write(JSON.stringify(m) + "\n"); }
  async call(ch: string, ...args: unknown[]) {
    const id = this.nextId++;
    this.send({ t: "call", id, ch, args });
    const r = await this.wait((m) => m.t === "result" && m.id === id, 60_000);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }
}

beforeAll(async () => {
  await build({ entryPoints: ["src/main/android.ts"], outfile: bundle, bundle: true, platform: "node", format: "cjs", target: "node24", logLevel: "error" });
}, 60_000);
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("android backend over stdio", () => {
  const userData = path.join(tmp, "files");
  const cache = path.join(tmp, "cache");
  fs.mkdirSync(cache, { recursive: true });
  let b: Backend;

  it("starts locked and lists its channels", async () => {
    b = new Backend(userData, cache);
    const ready = await b.wait((m) => m.t === "ready");
    expect(ready.channels).toContain("vault:unlock");
    expect(ready.channels).not.toContain("window:close");
    expect(await b.call("vault:status")).toEqual({ exists: false, unlocked: false });
  });

  it("rejects unknown channels and malformed calls without crashing", async () => {
    await expect(b.call("window:close")).rejects.toThrow(/Unknown call/);
    b.send({ t: "call", id: 999, ch: "vault:status", args: "not an array" });
    expect((await b.wait((m) => m.id === 999)).ok).toBe(false);
    b.proc.stdin.write("this is not json\n");
    await expect(b.call("data:get")).resolves.toBeNull(); // null stays null
    await expect(b.call("activity")).resolves.toBeUndefined(); // and nothing stays nothing, as over Electron's IPC
  });

  it("creates a vault, loads demo data and pushes snapshots", async () => {
    // A loopback port nothing listens on, so "Tor" is unreachable (and no real Tor is touched).
    const port = await new Promise<number>((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
    const snap = (await b.call("vault:create", PW, { tor: "external", externalSocks: `127.0.0.1:${port}` })) as { settings: { network: { tor: string; externalSocks: string } } };
    expect(snap.settings.network.externalSocks).toBe(`127.0.0.1:${port}`);
    expect(snap.settings.network.tor).toBe("external");
    await b.call("data:demo", true);
    const ev = await b.wait((m) => m.t === "event" && m.ch === "snapshot" && ((m.payload as { health?: unknown[] })?.health?.length ?? 0) > 100);
    expect((ev.payload as { accounts: unknown[] }).accounts.length).toBeGreaterThan(0);
    const vaultFile = path.join(userData, "vault.mdxvault");
    await new Promise((r) => setTimeout(r, 900)); // debounced save
    expect(fs.statSync(vaultFile).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(vaultFile, "utf8")).not.toContain("demo");
  });

  it("keeps the network fail-closed while Tor isn't reachable", async () => {
    const net = (await b.call("data:get")) as { net: { state: string } };
    expect(net.net.state).toBe("error");
    const t = (await b.call("net:test")) as { ok: boolean };
    expect(t.ok).toBe(false);
  });

  it("retries Tor when the app comes back to the front", async () => {
    const before = b.msgs.length;
    b.send({ t: "host-event", name: "resume" });
    await b.wait((m) => m.t === "event" && m.ch === "net" && (m.payload as { state: string }).state === "starting" && b.msgs.indexOf(m) >= before);
    await b.wait((m) => m.t === "event" && m.ch === "net" && (m.payload as { state: string }).state === "error" && b.msgs.indexOf(m) >= before);
  });

  it("asks the app for a file to save a backup to", async () => {
    const p = b.call("vault:export");
    const req = await b.wait((m) => m.t === "host" && m.op === "save-backup");
    const args = req.args as { file: string; name: string };
    expect(args.file).toBe(path.join(userData, "vault.mdxvault"));
    expect(args.name).toMatch(/^moodix-backup-\d{4}-\d{2}-\d{2}\.mdxvault$/);
    fs.copyFileSync(args.file, path.join(tmp, "backup.mdxvault"));
    b.send({ t: "reply", id: req.id, ok: true, value: true });
    expect(await p).toBe(true);
  });

  it("locks: tells the app to reload the UI and forgets the data", async () => {
    const before = b.msgs.length;
    await b.call("vault:lock");
    expect(b.msgs.slice(before).some((m) => m.t === "host" && m.op === "reload")).toBe(true);
    expect(await b.call("data:get")).toBeNull();
    await expect(b.call("vault:unlock", "wrong password entirely")).rejects.toThrow();
    const s = (await b.call("vault:unlock", PW)) as { accounts: unknown[] };
    expect(s.accounts.length).toBeGreaterThan(0);
  });

  it("restores a backup the app copied into its cache, then deletes the copy", async () => {
    const p = b.call("vault:restore", PW);
    const req = await b.wait((m) => m.t === "host" && m.op === "pick-backup");
    const copy = path.join(cache, "restore-1.mdxvault");
    fs.copyFileSync(path.join(tmp, "backup.mdxvault"), copy);
    b.send({ t: "reply", id: req.id, ok: true, value: copy });
    expect(await p).toBe(true);
    expect(fs.existsSync(copy)).toBe(false);
    expect(await b.call("vault:status")).toEqual({ exists: true, unlocked: false });
  });

  it("locks with the screen only when the user asked for that", async () => {
    await b.call("vault:unlock", PW);
    await b.call("data:settings", { security: { autoLockMinutes: 15, lockOnSleep: false } });
    b.send({ t: "host-event", name: "screen-off" });
    await new Promise((r) => setTimeout(r, 300));
    expect(((await b.call("vault:status")) as { unlocked: boolean }).unlocked).toBe(true);
    await b.call("data:settings", { security: { autoLockMinutes: 15, lockOnSleep: true } });
    b.send({ t: "host-event", name: "screen-off" });
    await b.wait((m) => m.t === "host" && m.op === "reload" && b.msgs.indexOf(m) > b.msgs.length - 6);
    expect(((await b.call("vault:status")) as { unlocked: boolean }).unlocked).toBe(false);
  });

  it("saves and exits when the app closes the pipe", async () => {
    await b.call("vault:unlock", PW);
    b.proc.stdin.end();
    expect(await b.exited).toBe(0);
    expect(b.raw.every((l) => l.startsWith("{"))).toBe(true);
  });
});
