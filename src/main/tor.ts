/*
 * Built-in Tor. Moodix ships its own tor binary (resources/tor/<platform>-<arch>/)
 * and runs it as a private child process:
 *
 *   · its own torrc and DataDirectory inside the app's profile — the system
 *     /etc/tor/torrc and /var/lib/tor are never read or touched
 *   · SocksPort "auto" on 127.0.0.1 — never 9050/9150, so a system Tor service
 *     or Tor Browser keeps running untouched
 *   · no ControlPort, no DNSPort, no TransPort, client only
 *   · __OwningControllerProcess = our PID, so tor exits if Moodix dies
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { probeSocks } from "./socks";

export interface TorState {
  state: "off" | "starting" | "ready" | "error";
  progress: number;
  message?: string;
  host?: string;
  port?: number;
  source?: "builtin" | "external";
}

const platformDir = () => `${process.platform}-${process.arch}`;
const exe = () => (process.platform === "win32" ? "tor.exe" : "tor");

/** Where the bundled tor lives: packaged resources first, then the dev vendor folder. */
export function findBundledTor(resourcesPath: string | undefined, appRoot: string): { bin: string; libDir: string } | null {
  const candidates = [
    resourcesPath && join(resourcesPath, "tor", platformDir()),
    join(appRoot, "vendor", "tor", platformDir()),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    const bin = join(dir, exe());
    if (existsSync(bin)) return { bin, libDir: join(dir, "lib") };
  }
  return null;
}

export class TorManager extends EventEmitter {
  private child: ChildProcess | null = null;
  state: TorState = { state: "off", progress: 0 };

  private set(s: Partial<TorState>) {
    this.state = { ...this.state, ...s };
    this.emit("state", this.state);
  }

  /** Starts the bundled tor and resolves once it has fully bootstrapped. */
  startBuiltin(tor: { bin: string; libDir: string }, dataDir: string, timeoutMs = 180_000): Promise<TorState> {
    this.stop();
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700); // tor refuses group/world-readable data directories
    const torrc = join(dataDir, "torrc");
    writeFileSync(torrc, "# Moodix private Tor instance. Settings are passed on the command line.\n", { mode: 0o600 });
    const args = [
      "-f", torrc,
      "--defaults-torrc", torrc,
      "--ignore-missing-torrc",
      "--DataDirectory", join(dataDir, "data"),
      "--SocksPort", "127.0.0.1:auto IsolateSOCKSAuth",
      "--ControlPort", "0",
      "--DNSPort", "0",
      "--TransPort", "0",
      "--ClientOnly", "1",
      "--AvoidDiskWrites", "1",
      "--RunAsDaemon", "0",
      "--Log", "notice stdout",
      "--SafeLogging", "1",
      "--__OwningControllerProcess", String(process.pid),
    ];
    mkdirSync(join(dataDir, "data"), { recursive: true, mode: 0o700 });
    chmodSync(join(dataDir, "data"), 0o700);
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: dataDir };
    // Windows: networking (Winsock) won't start without these.
    if (process.platform === "win32") for (const k of ["SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "TEMP", "TMP"]) if (process.env[k]) env[k] = process.env[k];
    if (existsSync(tor.libDir)) env.LD_LIBRARY_PATH = tor.libDir;
    this.set({ state: "starting", progress: 0, message: "Starting Tor…", host: "127.0.0.1", port: undefined, source: "builtin" });

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) { this.set({ state: "error", message: err.message }); this.stop(false); reject(err); }
        else resolve(this.state);
      };
      const timer = setTimeout(() => finish(new Error("Tor took too long to connect. Your network may be blocking Tor.")), timeoutMs);
      let child: ChildProcess;
      try {
        child = spawn(tor.bin, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (e) {
        return finish(new Error(`Couldn't start the built-in Tor: ${(e as Error).message}`));
      }
      this.child = child;
      let lineBuf = "";
      const onLine = (raw: string) => {
        const line = raw.replace(/\r$/, ""); // Windows line endings
        const port = line.match(/Opened Socks listener connection \(ready\) on 127\.0\.0\.1:(\d+)/);
        if (port) this.set({ port: Number(port[1]) });
        const boot = line.match(/Bootstrapped (\d+)%[^:]*: (.*)$/);
        if (boot) {
          const pct = Number(boot[1]);
          this.set({ progress: pct, message: pct === 100 ? "Connected to Tor" : boot[2].trim() });
          if (pct === 100) {
            if (!this.state.port) return finish(new Error("Tor started but didn't report its SOCKS port"));
            this.set({ state: "ready" });
            finish();
          }
        }
        if (/\[err\]/.test(line)) finish(new Error(`Tor: ${line.replace(/^.*\[err\]\s*/, "")}`));
      };
      child.stdout!.on("data", (d: Buffer) => {
        lineBuf += d.toString("utf8");
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() ?? "";
        lines.forEach(onLine);
      });
      child.stderr!.on("data", (d: Buffer) => d.toString("utf8").split("\n").forEach(onLine));
      child.once("error", (e) => finish(new Error(`Couldn't start the built-in Tor: ${e.message}`)));
      child.once("exit", (code, sig) => {
        if (this.child === child) this.child = null;
        if (!settled) finish(new Error(`Tor exited early (${sig ?? `code ${code}`})`));
        else if (this.state.state === "ready") this.set({ state: "error", message: "Tor stopped unexpectedly", port: undefined });
      });
    });
  }

  /** Uses an existing Tor on this machine (system service, Tor Browser). Loopback only. */
  async useExternal(spec: string): Promise<TorState> {
    this.stop();
    const parsed = parseSocksSpec(spec);
    if (!parsed) {
      this.set({ state: "error", source: "external", message: "Use a loopback address like 127.0.0.1:9050" });
      throw new Error("Only a Tor SOCKS port on this machine (127.0.0.1) can be used.");
    }
    const { host, port } = parsed;
    this.set({ state: "starting", progress: 50, message: `Checking ${host}:${port}…`, host, port, source: "external" });
    if (!(await probeSocks(host, port))) {
      this.set({ state: "error", message: `Nothing answers as a SOCKS proxy on ${host}:${port}` });
      throw new Error(`No Tor SOCKS port at ${host}:${port}`);
    }
    this.set({ state: "ready", progress: 100, message: `Using Tor at ${host}:${port}` });
    return this.state;
  }

  stop(emit = true) {
    const c = this.child;
    this.child = null;
    if (c && c.exitCode === null) {
      c.kill("SIGTERM");
      setTimeout(() => { if (c.exitCode === null) c.kill("SIGKILL"); }, 4000).unref();
    }
    if (emit) this.set({ state: "off", progress: 0, message: undefined, port: undefined });
  }
}

/** "127.0.0.1:9050" → host/port, loopback only. */
export function parseSocksSpec(spec: string): { host: string; port: number } | null {
  const m = spec.trim().match(/^(127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})$/);
  if (!m || Number(m[2]) > 65535) return null;
  return { host: m[1] === "[::1]" ? "::1" : "127.0.0.1", port: Number(m[2]) };
}
