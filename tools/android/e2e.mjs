#!/usr/bin/env node
/*
 * End-to-end test of the Android app on an emulator (debug build), with the real built-in Tor.
 * Drives the real UI through the WebView's DevTools protocol, checks what the PC app does works
 * the same, and audits the backend's sockets while it syncs. Screenshots land in the out folder.
 *
 * Usage: ANDROID_SERIAL=emulator-5584 node tools/android/e2e.mjs <debug.apk> [outdir]
 * Needs internet on the emulator (Tor connects for real). Uses only public, made-up addresses.
 */
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adb, su, shell, install, start, stop, connectWhenReady, screenshot, sleep, pidOf, children, PKG, waitForBoot } from "./device.mjs";

const APK = process.argv[2];
const OUT = resolve(process.argv[3] ?? "/tmp/moodix-android-e2e");
if (!APK || !existsSync(APK)) { console.error("usage: e2e.mjs <debug.apk> [outdir]"); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const PW = "orbit maple cactus velvet lantern";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); };
const shot = (name) => screenshot(join(OUT, `${name}.png`));
const NOANIM = "if(!document.getElementById('noanim')){const s=document.createElement('style');s.id='noanim';s.textContent='*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}';document.head.appendChild(s)}";

await waitForBoot();
adb(["root"], { quiet: true });
await sleep(2500);
su("settings put global private_dns_mode off");
install(APK);
stop();
shell(`pm clear ${PKG}`);
start();
let page = await connectWhenReady();
const call = (ch, ...args) => page.eval(`window.moodix.call(${JSON.stringify(ch)}, ...${JSON.stringify(args)})`);
const ui = (js) => page.eval(`(async () => { ${js} })()`);
const reconnect = async () => { try { page.close(); } catch { /* closed */ } page = await connectWhenReady(); };

/* ---------------------------------------------------------- the app and its processes */
check("UI runs on the Android bridge", (await page.eval("window.moodix.platform")) === "android");
const kids = children();
const node = kids.find((k) => /libnode\.so/.test(k.args));
check("backend runs in the app's own Node", !!node, node?.args.slice(0, 80));
const libDir = `${shell(`pm path ${PKG}`).trim().replace(/^package:/, "").replace(/base\.apk$/, "")}lib/`;
const nodeVersion = su(`${libDir}$(ls ${libDir} | head -1)/libnode.so --version`).trim();
check("Node matches the desktop app's (24.22.3)", nodeVersion === "v24.22.3", nodeVersion);
check("UI is blocked from the network", /^blocked/.test(await page.eval("fetch('https://example.org/').then(() => 'REACHED', (e) => 'blocked: ' + e.message)")));
check("web storage is off", (await page.eval("(() => { try { return typeof localStorage === 'undefined' || localStorage === null ? 'off' : 'on'; } catch (e) { return 'off'; } })()")) === "off");
shot("01-setup");

/* ---------------------------------------------------------- create the vault through the UI, Tor on */
await ui(`for (let i = 0; i < 240 && document.querySelectorAll('input[type=password]').length < 2; i++) await new Promise((r) => setTimeout(r, 250));`);
await ui(`${NOANIM}
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  document.querySelectorAll('input[type=password]').forEach((p) => set(p, ${JSON.stringify(PW)}));
  const ack = [...document.querySelectorAll('input[type=checkbox]')].pop(); if (!ack.checked) ack.click();
  await new Promise((r) => setTimeout(r, 300));
  [...document.querySelectorAll('button')].find((b) => /Create encrypted vault/.test(b.textContent)).click();`);
let net;
const t0 = Date.now();
for (let i = 0; i < 150; i++) {
  await sleep(2000);
  try { net = (await call("data:get"))?.net; } catch { /* still creating */ }
  if (net && net.state !== "starting") break;
}
check("built-in Tor connects on the phone", net?.state === "ready", `${net?.state}: ${net?.message} after ${Math.round((Date.now() - t0) / 1000)} s`);
const psAll = () => shell("ps -A -o PID,PPID,ARGS").split("\n").slice(1).map((l) => l.trim().split(/\s+/)).map((c) => ({ pid: Number(c[0]), ppid: Number(c[1]), args: c.slice(2).join(" ") }));
const nodeProc = children().find((k) => /libnode\.so/.test(k.args));
const tor = psAll().find((p) => /libtor\.so/.test(p.args));
check("Tor runs as the backend's own child process", !!tor && tor.ppid === nodeProc?.pid, tor ? `pid ${tor.pid}, parent ${tor.ppid}` : "");
const t = await call("net:test").catch((e) => ({ ok: false, message: String(e) }));
check("traffic really goes through Tor (check.torproject.org)", t.ok === true && t.isTor === true, JSON.stringify(t));
shot("02-welcome");

/* ---------------------------------------------------------- accounts through Tor, while auditing the backend's sockets */
await call("accounts:add", { kind: "hyperliquid", addresses: "0x1111111111111111111111111111111111111111" }).catch(() => undefined);
await call("data:onboarded");
const remotes = new Set();
const nodePid = children().find((k) => /libnode\.so/.test(k.args))?.pid;
const audit = () => {
  // the backend's sockets → their remote ends (as root, from the kernel's tables)
  const inodes = new Set(su(`ls -l /proc/${nodePid}/fd 2>/dev/null`).split("\n").map((l) => l.match(/socket:\[(\d+)\]/)?.[1]).filter(Boolean));
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6", "/proc/net/udp", "/proc/net/udp6"]) {
    for (const row of su(`cat ${f}`).split("\n").slice(1)) {
      const c = row.trim().split(/\s+/);
      if (c.length > 9 && inodes.has(c[9])) remotes.add(`${f.split("/").pop()} ${c[2]}`);
    }
  }
};
await call("sync:now");
for (let i = 0; i < 60; i++) { audit(); const s = await call("data:get"); if (!s.sync.running && i > 3) break; await sleep(1000); }
/** /proc/net hex address → printable IP (IPv4, or IPv6 with IPv4-mapped shown as IPv4). */
const hexIp = (h) => {
  const v4 = (x) => x.match(/../g).reverse().map((b) => parseInt(b, 16)).join(".");
  if (h.length === 8) return v4(h);
  if (/^0{16}FFFF0000/i.test(h)) return v4(h.slice(24));
  return h.match(/.{8}/g).map((w) => w.match(/../g).reverse().join("")).join("").match(/.{4}/g).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
};
const ends = [...remotes].map((r) => { const [f, a] = r.split(" "); const [ip, port] = a.split(":"); return { f, ip: hexIp(ip), port: parseInt(port, 16) }; }).filter((e) => e.port !== 0);
const outside = ends.filter((e) => !(e.ip === "127.0.0.1" || e.ip === "0:0:0:0:0:0:0:1"));
check("the backend only ever talked to Tor on loopback", ends.length > 0 && outside.length === 0, `${ends.length} connections seen${outside.length ? `; outside: ${JSON.stringify(outside.slice(0, 3))}` : ""}`);
const snap = await call("data:get");
const hl = snap.accounts.find((a) => a.kind === "hyperliquid");
check("an account syncs through Tor", !!hl && !!snap.states[hl.id] && !snap.states[hl.id].error, snap.states[hl?.id]?.error ?? `${snap.states[hl?.id]?.daily?.length ?? 0} days`);
const v = await call("net:violations");
check("netguard blocked nothing (nothing tried to bypass Tor)", v.length === 0, v[0] ?? "");

/* ---------------------------------------------------------- demo data and every screen */
await call("data:demo", true);
await sleep(1500);
for (const [i, h] of ["today", "trends", "portfolio", "edge", "rules", "connections", "security"].entries()) {
  await ui(`${NOANIM} location.hash = '#/${h}'; await new Promise((r) => setTimeout(r, 900));`);
  const sw = await page.eval("[document.querySelector('.mx-scroll')?.scrollWidth, innerWidth]");
  const tabs = await page.eval("getComputedStyle(document.querySelector('.mx-tabs')).display");
  check(`${h}: fits the screen, tab bar shown`, sw[0] <= sw[1] && tabs !== "none", `content ${sw[0]} px in ${sw[1]} px`);
  shot(`${String(i + 3).padStart(2, "0")}-${h}`);
}
await ui(`location.hash = '#/today'; await new Promise((r) => setTimeout(r, 600)); document.querySelector('.mx-toolbar .lg-group button').click(); await new Promise((r) => setTimeout(r, 900));`);
shot("10-checkin-sheet");
shell("input keyevent KEYCODE_BACK");
await sleep(1200);
check("Back closes an open sheet first", !(await page.eval("!!document.querySelector('.mx-sheet-layer.is-open')")) && !!pidOf());
const orb = await page.eval("!!document.querySelector('.halo-orb.is-gl')");
check("the mood orb renders with WebGL", orb);

/* ---------------------------------------------------------- theme follows into the system bars */
await call("data:settings", { theme: "light" });
await sleep(1200);
shot("11-light");
await call("data:settings", { theme: "dark" });

/* ---------------------------------------------------------- lock and unlock */
await ui(`[...document.querySelectorAll('.mx-toolbar button')].find((b) => /^Lock/.test(b.getAttribute('aria-label') || ''))?.click();`);
await sleep(2500);
await reconnect();
check("locking reloads the UI and forgets the data", (await call("data:get")) === null && !(await call("vault:status")).unlocked);
check("Tor stops while locked", !psAll().some((p) => /libtor\.so/.test(p.args)));
shot("12-locked");
await ui(`for (let i = 0; i < 240 && !document.querySelector('form input[type=password]'); i++) await new Promise((r) => setTimeout(r, 250));`);
await ui(`${NOANIM}
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  set(document.querySelector('input[type=password]'), 'definitely the wrong password');
  document.querySelector('form').requestSubmit();`);
await sleep(2500);
check("a wrong password is refused", !(await call("vault:status")).unlocked);
await ui(`
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  set(document.querySelector('input[type=password]'), ${JSON.stringify(PW)});
  document.querySelector('form').requestSubmit();`);
for (let i = 0; i < 20 && !(await call("vault:status")).unlocked; i++) await sleep(1000);
check("unlocking through the UI brings the data back", ((await call("data:get"))?.health?.length ?? 0) > 100);

/* ---------------------------------------------------------- encrypted backup through Android's file picker */
/** Taps the on-screen element whose text matches (Android's own screens, e.g. the file picker). */
const tapText = async (re, tries = 20) => {
  for (let i = 0; i < tries; i++) {
    shell("uiautomator dump /sdcard/ui.xml", { quiet: true });
    const xml = shell("cat /sdcard/ui.xml");
    const node = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => re.test(n.match(/ text="([^"]*)"/)?.[1] ?? ""));
    if (node) {
      const [x1, y1, x2, y2] = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).slice(1).map(Number);
      shell(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
      return true;
    }
    await sleep(1000);
  }
  return false;
};
shell("rm -f /sdcard/Download/moodix-backup-*.mdxvault", { quiet: true });
const exported = page.eval("window.moodix.call('vault:export')");
await sleep(3000);
shot("13-save-picker");
const saved = await tapText(/^(Save|SAVE)$/);
if (!saved) shell("input keyevent KEYCODE_BACK");
const ex = await exported.catch((e) => String(e));
const files = shell("ls /sdcard/Download/ 2>/dev/null").split("\n").filter((f) => /moodix-backup-.*\.mdxvault/.test(f));
check("export saves an encrypted backup where the user picks", saved && ex === true && files.length === 1, `${files[0] ?? "no file"} (${ex})`);
if (files.length) {
  const head = shell(`head -c 200 /sdcard/Download/${files[0].trim()}`);
  check("the backup is encrypted (no readable data in it)", !/health|hyperliquid|demo/.test(head) && /"ct"|"kdf"|"iv"/.test(head));
}
const restored = page.eval(`window.moodix.call('vault:restore', ${JSON.stringify(PW)})`);
await sleep(3000);
let picked = await tapText(/^moodix-backup-.*\.mdxvault$/, 10);
if (!picked) { await tapText(/^Downloads?$/, 5); picked = await tapText(/^moodix-backup-.*\.mdxvault$/, 10); }
if (!picked) shell("input keyevent KEYCODE_BACK"); // cancel, so the call returns
// Restoring locks the vault, which reloads the UI (as on the desktop), so the call may not get to answer.
const rs = await restored.catch((e) => (/context was destroyed|Inspected target navigated/i.test(String(e)) ? "reloaded" : String(e)));
await sleep(2000);
await reconnect();
check("restore reads the picked backup and locks for the backup's password", picked && (rs === true || rs === "reloaded") && !(await call("vault:status")).unlocked, String(rs));
check("the temporary copy of the backup is gone", !su(`ls /data/data/${PKG}/cache/ 2>/dev/null`).includes(".mdxvault"));
await call("vault:unlock", PW);

/* ---------------------------------------------------------- the phone's lifecycle */
shell("input keyevent KEYCODE_BACK");
await sleep(1500);
check("Back leaves the app running and the vault open", !!pidOf() && (await call("vault:status")).unlocked);
start();
await sleep(1500);
await reconnect();
shell("input keyevent KEYCODE_SLEEP");
await sleep(2500);
shell("input keyevent KEYCODE_WAKEUP");
shell("wm dismiss-keyguard");
await sleep(1500);
await reconnect();
check("turning the screen off locks (the default setting)", !(await call("vault:status")).unlocked);
await call("vault:unlock", PW);

const oldNode = children().find((k) => /libnode\.so/.test(k.args))?.pid;
su(`kill -9 ${oldNode}`);
await sleep(4000);
await reconnect();
const newNode = children().find((k) => /libnode\.so/.test(k.args))?.pid;
check("a crashed backend is restarted (and the vault is locked)", !!newNode && newNode !== oldNode && !(await call("vault:status")).unlocked, `pid ${oldNode} → ${newNode}`);
await call("vault:unlock", PW);

stop();
await sleep(1000);
check("closing the app stops the backend and Tor", !children().length && !shell("ps -A -o ARGS").split("\n").some((l) => /libnode\.so|libtor\.so/.test(l)));
start();
await reconnect();
check("after a restart the vault opens again with its data", !(await call("vault:status")).unlocked && ((await call("vault:unlock", PW))?.health?.length ?? 0) > 100);

/* ---------------------------------------------------------- what's on disk */
const filesList = su(`find /data/data/${PKG} -type f`).split("\n").filter(Boolean);
const leaky = filesList.filter((f) => !/\/(no_backup\/backend\/|files\/moodix\/(vault\.mdxvault|tor\/)|app_webview\/|cache\/|code_cache\/|shared_prefs\/(WebViewChromiumPrefs|AwOriginVisitLoggerPrefs)\.xml)/.test(f)); // the WebView's own bookkeeping (a hash of the app's one origin)
check("nothing but the encrypted vault, Tor's state and the WebView's own files on disk", leaky.length === 0, leaky.slice(0, 4).join(", "));
const plain = su(`grep -rli -e 0x1111111111111111111111111111111111111111 -e "orbit maple" /data/data/${PKG} 2>/dev/null || true`).trim();
check("no wallet address or password in plain text anywhere in the app's data", plain === "", plain);
const perms = shell(`dumpsys package ${PKG}`).match(/requested permissions:[\s\S]*?install permissions:/)?.[0] ?? "";
check("the only permission is INTERNET", (perms.match(/android\.permission\.[A-Z_]+/g) ?? []).every((p) => p === "android.permission.INTERNET"), (perms.match(/android\.permission\.[A-Z_]+/g) ?? []).join(", "));

page.close();
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshots: ${OUT}`);
process.exit(failed.length ? 1 : 0);
