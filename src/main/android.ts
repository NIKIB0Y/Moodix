/*
 * Moodix Android host. The Android app runs this file with its own bundled Node (libnode.so) as
 * a child process and talks to it over stdin/stdout, one JSON message per line. Pipes, not a
 * local port: no other app on the phone can reach the backend.
 *
 *   app → backend   {"t":"call","id":7,"ch":"vault:unlock","args":["…"]}
 *                   {"t":"reply","id":3,"ok":true,"value":"/data/…/restore.mdxvault"}  (answers a host request)
 *                   {"t":"host-event","name":"screen-off"}   (also "resume", "lock")
 *   backend → app   {"t":"ready","channels":["vault:status",…]}
 *                   {"t":"result","id":7,"ok":true,"value":{…}}   or   {"t":"result","id":7,"ok":false,"error":"…"}
 *                   {"t":"event","ch":"snapshot","payload":{…}}
 *                   {"t":"host","id":3,"op":"pick-backup"}          (file pickers; "reload" has no id)
 *
 * stdout carries only these messages. Anything logged goes to stderr, which the app sends to
 * Android's log without the payloads.
 *
 * Environment (set by the app): MOODIX_USER_DATA — the app's private files folder;
 * MOODIX_TOR_BIN — the bundled tor executable in the app's native library folder.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { createBackend } from "./backend";

// Nothing but protocol messages may reach stdout.
for (const k of ["log", "info", "debug", "warn", "trace"] as const) console[k] = console.error;

const write = (m: object) => { process.stdout.write(JSON.stringify(m) + "\n"); };

const userData = process.env.MOODIX_USER_DATA;
if (!userData) { console.error("MOODIX_USER_DATA is not set"); process.exit(2); }
fs.mkdirSync(userData, { recursive: true, mode: 0o700 });

/* ---------------------------------------------------------- requests to the app (file pickers) */
let nextId = 1;
const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
function ask(op: string, args?: unknown): Promise<unknown> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    write({ t: "host", id, op, args });
  });
}

/** Files the app copied in for a restore live in our cache folder; only those may be deleted. */
const cacheDir = process.env.TMPDIR ? path.resolve(process.env.TMPDIR) : null;

const backend = createBackend({
  userData,
  send: (ch, payload) => write({ t: "event", ch, payload: payload ?? null }),
  reloadUI: () => write({ t: "host", op: "reload" }),
  findTor() {
    const bin = process.env.MOODIX_TOR_BIN;
    return bin && fs.existsSync(bin) ? { bin, libDir: path.dirname(bin) } : null;
  },
  async saveBackup(file, suggestedName) {
    return (await ask("save-backup", { file, name: suggestedName })) === true;
  },
  async pickBackup() {
    const p = await ask("pick-backup");
    return typeof p === "string" && p ? p : null;
  },
  donePicking(file) {
    if (cacheDir && path.resolve(file).startsWith(cacheDir + path.sep)) fs.rmSync(file, { force: true });
  },
});

const allowed = new Set(backend.channels);

async function onMessage(line: string) {
  let m: { t?: string; id?: unknown; ch?: unknown; args?: unknown; ok?: unknown; value?: unknown; error?: unknown; name?: unknown };
  try { m = JSON.parse(line); } catch { return; }
  if (m.t === "call") {
    const id = Number(m.id);
    if (!Number.isSafeInteger(id)) return;
    const ch = String(m.ch);
    if (!allowed.has(ch) || !Array.isArray(m.args)) { write({ t: "result", id, ok: false, error: `Unknown call ${ch}` }); return; }
    try {
      const value = await backend.invoke(ch, m.args);
      // undefined stays undefined (no "value"), like the desktop's IPC; null stays null
      write(value === undefined ? { t: "result", id, ok: true } : { t: "result", id, ok: true, value });
    } catch (e) {
      write({ t: "result", id, ok: false, error: (e as Error).message });
    }
  } else if (m.t === "reply") {
    const p = pending.get(Number(m.id));
    if (!p) return;
    pending.delete(Number(m.id));
    if (m.ok) p.resolve(m.value); else p.reject(new Error(String(m.error ?? "Cancelled")));
  } else if (m.t === "host-event") {
    if (m.name === "screen-off") backend.screenLocked("Locked with the screen");
    else if (m.name === "resume") backend.resumed();
    else if (m.name === "lock") void backend.lock();
  }
}

let closing = false;
async function quit(code = 0) {
  if (closing) return;
  closing = true;
  await backend.shutdown().catch(() => undefined);
  process.exit(code);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => { void onMessage(line); });
// The app went away (or closed the pipe to stop us): save, lock and exit.
rl.on("close", () => { void quit(0); });
process.on("SIGTERM", () => { void quit(0); });
process.on("SIGINT", () => { void quit(0); });
process.on("uncaughtException", (e) => { console.error("uncaught:", e?.stack ?? e); });
process.on("unhandledRejection", (e) => { console.error("unhandled rejection:", (e as Error)?.stack ?? e); });

write({ t: "ready", channels: backend.channels });
