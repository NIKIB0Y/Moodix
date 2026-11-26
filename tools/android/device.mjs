/*
 * Helpers for testing the Android app on an emulator or phone: adb, and the WebView's DevTools
 * protocol (debug builds only) to drive the real UI and call the real backend.
 */
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

export const PKG = "app.moodix";
const SERIAL = process.env.ANDROID_SERIAL;

export function adb(args, opts = {}) {
  const a = SERIAL ? ["-s", SERIAL, ...args] : args;
  return execFileSync("adb", a, { encoding: opts.binary ? "buffer" : "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", opts.quiet ? "ignore" : "pipe"], timeout: opts.timeout ?? 120_000 });
}
export const shell = (cmd, opts) => adb(["shell", cmd], opts);
/** As root (emulator images without Play Store). */
export const su = (cmd, opts) => adb(["shell", `su 0 sh -c '${cmd.replace(/'/g, "'\\''")}'`], opts);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitForBoot(timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (shell("getprop sys.boot_completed", { quiet: true }).trim() === "1") return; } catch { /* not up yet */ }
    await sleep(2000);
  }
  throw new Error("device didn't boot");
}

export function install(apk) { adb(["install", "-r", "-g", apk], { timeout: 300_000 }); }
export function uninstall() { try { adb(["uninstall", PKG], { quiet: true }); } catch { /* not installed */ } }
export function uid() {
  const m = shell(`pm list packages -U ${PKG}`).match(new RegExp(`package:${PKG.replace(/\./g, "\\.")} uid:(\\d+)`));
  if (!m) throw new Error(`${PKG} isn't installed`);
  return Number(m[1]);
}
export function pidOf(name = PKG) {
  let p = "";
  try { p = shell(`pidof ${name}`, { quiet: true }).trim(); } catch { /* not running: pidof exits 1 */ }
  return p ? Number(p.split(" ")[0]) : null;
}

export function start() {
  shell(`am start -W -n ${PKG}/.MainActivity`);
}
export function stop() { shell(`am force-stop ${PKG}`); }

export function screenshot(file) { writeFileSync(file, adb(["exec-out", "screencap", "-p"], { binary: true })); }

/** Child processes of the app (node, tor) with their command lines. */
export function children() {
  const app = pidOf();
  if (!app) return [];
  return shell("ps -A -o PID,PPID,NAME,ARGS").split("\n").slice(1).map((l) => l.trim().split(/\s+/))
    .filter((c) => Number(c[1]) === app).map((c) => ({ pid: Number(c[0]), name: c[2], args: c.slice(3).join(" ") }));
}

/** Connects to the app's WebView over the DevTools protocol (debug builds). */
export async function cdp(localPort = 9333) {
  const app = pidOf();
  if (!app) throw new Error("app not running");
  try { adb(["forward", "--remove", `tcp:${localPort}`], { quiet: true }); } catch { /* none */ }
  adb(["forward", `tcp:${localPort}`, `localabstract:webview_devtools_remote_${app}`]);
  let pages = [];
  for (let i = 0; i < 40 && !pages.length; i++) {
    try { pages = (await (await fetch(`http://127.0.0.1:${localPort}/json`)).json()).filter((p) => p.type === "page"); } catch { /* not ready */ }
    if (!pages.length) await sleep(500);
  }
  if (!pages.length) throw new Error("no WebView page to debug");
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return {
    async eval(expr, timeoutMs = 600_000) {
      const r = await Promise.race([
        send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }),
        sleep(timeoutMs).then(() => ({ error: { message: "eval timed out" } })),
      ]);
      if (r.error) throw new Error(r.error.message);
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
      return r.result.result.value;
    },
    close() { ws.close(); },
  };
}

/** Waits until the page has its bridge (after a start or a reload). */
export async function connectWhenReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const c = await cdp();
      for (let j = 0; j < 40; j++) {
        if (await c.eval("!!(window.moodix && document.querySelector('#root > *'))").catch(() => false)) return c;
        await sleep(500);
      }
      c.close();
    } catch { /* WebView not up yet */ }
    await sleep(1000);
  }
  throw new Error("the app's UI never came up");
}

/** Runs `cmd` in the background, returning a handle to stop it. */
export function background(cmd, args) {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  return { stop: () => p.kill("SIGTERM"), output: () => out, proc: p };
}
