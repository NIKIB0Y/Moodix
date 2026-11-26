#!/usr/bin/env node
/*
 * Leak test for the Android app (the desktop one is tools/leak-test.sh), on a rooted emulator.
 *
 *  · The phone's firewall sends everything the app's user id sends off the device — and every DNS
 *    lookup any process on the phone makes — to tools/android/recorder.py on this computer, which
 *    records it and answers nothing useful. Nothing gets out.
 *  · A fake Tor (tools/leak/socks_logger.py) on this computer, reached from the phone's own
 *    loopback via `adb reverse`, records every connection the app makes through "Tor".
 *  · The app is driven through the desktop test's scenario (tools/leak/scenario.js): every account
 *    type, Garmin, the Tor check, a sync, and the UI trying to reach the internet itself.
 *
 * Runs: tor (strict), split (Garmin may go direct: only its lookups may show), off (the control:
 * leaks are expected and must be seen, proving the capture works).
 * Usage: ANDROID_SERIAL=emulator-5584 node tools/android/leak-test.mjs <debug.apk> [outdir]
 */
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, su, shell, install, uid, start, stop, connectWhenReady, screenshot, sleep, background, PKG, waitForBoot } from "./device.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APK = process.argv[2];
const OUT = resolve(process.argv[3] ?? "/tmp/moodix-android-leak");
if (!APK || !existsSync(APK)) { console.error("usage: leak-test.mjs <debug.apk> [outdir]"); process.exit(2); }

const GARMIN = new Set(["sso.garmin.com", "connectapi.garmin.com", "thegarth.s3.amazonaws.com"]);
const jsonl = (f) => existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

await waitForBoot();
adb(["root"], { quiet: true });
await sleep(2500);
if (su("id -u").trim() !== "0") { console.error("needs a rooted emulator (a Google APIs image, not Play Store)"); process.exit(2); }
install(APK);
const UID = uid();
su("settings put global private_dns_mode off");
console.log(`app uid ${UID}`);

function firewall(on) {
  const cmds = on ? [
    "iptables -t nat -N MXL", "iptables -t nat -F MXL",
    "iptables -t nat -A MXL -o lo -j RETURN", "iptables -t nat -A MXL -d 127.0.0.0/8 -j RETURN",
    "iptables -t nat -A MXL -p tcp -j DNAT --to-destination 10.0.2.2:19999",
    "iptables -t nat -A MXL -p udp -j DNAT --to-destination 10.0.2.2:19998",
    `iptables -t nat -I OUTPUT 1 -m owner --uid-owner ${UID} -j MXL`,
    "iptables -t nat -I OUTPUT 2 -p udp --dport 53 -j DNAT --to-destination 10.0.2.2:19953",
    "iptables -t nat -I OUTPUT 3 -p tcp --dport 53 -j DNAT --to-destination 10.0.2.2:19999",
    "iptables -N MXF", "iptables -F MXF",
    "iptables -A MXF -o lo -j RETURN",
    "iptables -A MXF -d 10.0.2.2 -p tcp --dport 19999 -j RETURN",
    "iptables -A MXF -d 10.0.2.2 -p udp --dport 19998 -j RETURN",
    "iptables -A MXF -d 10.0.2.2 -p udp --dport 19953 -j RETURN",
    "iptables -A MXF -j REJECT",
    `iptables -I OUTPUT 1 -m owner --uid-owner ${UID} -j MXF`,
    "ip6tables -N MXF6", "ip6tables -F MXF6", "ip6tables -A MXF6 -o lo -j RETURN", "ip6tables -A MXF6 -j REJECT",
    `ip6tables -I OUTPUT 1 -m owner --uid-owner ${UID} -j MXF6`,
  ] : [
    `iptables -t nat -D OUTPUT -m owner --uid-owner ${UID} -j MXL`,
    "iptables -t nat -D OUTPUT -p udp --dport 53 -j DNAT --to-destination 10.0.2.2:19953",
    "iptables -t nat -D OUTPUT -p tcp --dport 53 -j DNAT --to-destination 10.0.2.2:19999",
    "iptables -t nat -F MXL", "iptables -t nat -X MXL",
    `iptables -D OUTPUT -m owner --uid-owner ${UID} -j MXF`, "iptables -F MXF", "iptables -X MXF",
    `ip6tables -D OUTPUT -m owner --uid-owner ${UID} -j MXF6`, "ip6tables -F MXF6", "ip6tables -X MXF6",
  ];
  for (const c of cmds) { try { su(c, { quiet: true }); } catch (e) { if (on && !/-N /.test(c)) throw new Error(`${c}: ${e.message}`); } }
}
const rejected = () => {
  const n = (out) => out.split("\n").filter((l) => /REJECT/.test(l)).reduce((s, l) => s + Number(l.trim().split(/\s+/)[0] || 0), 0);
  return { v4: n(su("iptables -L MXF -v -n -x")), v6: n(su("ip6tables -L MXF6 -v -n -x")) };
};

const scenario = readFileSync(join(ROOT, "tools/leak/scenario.js"), "utf8");
let status = 0;
firewall(false); // a leftover from an interrupted run

for (const MODE of ["tor", "split", "off"]) {
  const D = join(OUT, MODE);
  mkdirSync(D, { recursive: true });
  console.log(`\n== run: Tor ${MODE} ==`);
  stop();
  shell(`pm clear ${PKG}`);
  const recorder = background("python3", ["-I", join(ROOT, "tools/android/recorder.py"), join(D, "recorder.jsonl")]);
  const socks = background("python3", ["-I", join(ROOT, "tools/leak/socks_logger.py"), "19050", join(D, "socks.jsonl")]);
  await sleep(800);
  adb(["reverse", "tcp:19050", "tcp:19050"]);
  firewall(true);
  let log, fw;
  try {
    start();
    const page = await connectWhenReady();
    log = await page.eval(`window.__LEAK_TOR__ = ${JSON.stringify(MODE)}; ${scenario}`, 600_000);
    screenshot(join(D, "screen.png"));
    page.close();
  } finally {
    fw = rejected();
    firewall(false);
    try { adb(["reverse", "--remove", "tcp:19050"], { quiet: true }); } catch { /* gone */ }
    await sleep(500);
    recorder.stop(); socks.stop();
  }

  // ---- analysis
  const rec = jsonl(join(D, "recorder.jsonl"));
  const sk = jsonl(join(D, "socks.jsonl"));
  const torHosts = new Set(sk.map((s) => s.host.toLowerCase()));
  const app = rec.filter((r) => r.kind === "app");
  const sysDns = rec.filter((r) => r.kind === "system-dns" && r.dns);
  const appNames = (r) => r.dns && (torHosts.has(r.dns) || GARMIN.has(r.dns) || /hyperliquid|dydx|mempool|blockstream|solana|helius|torproject|garmin|etherscan|coingecko|llama|ankr|publicnode|cloudflare-eth|alchemy/.test(r.dns));
  const leaks = [];
  for (const r of app) {
    if (MODE === "split" && r.proto === "udp" && GARMIN.has(r.dns)) continue; // Garmin's own lookups, by choice
    leaks.push(r);
  }
  for (const r of sysDns) {
    if (!appNames(r)) continue; // the phone's own lookups (connectivity checks, time, …)
    if (MODE === "split" && GARMIN.has(r.dns)) continue;
    leaks.push(r);
  }
  if (fw.v4 + fw.v6 > 0) leaks.push({ kind: "firewall", rejected: fw });
  const byUser = new Map();
  for (const s of sk) { const k = s.user ?? "none"; if (!byUser.has(k)) byUser.set(k, new Set()); byUser.get(k).add(s.host); }

  console.log(`SOCKS CONNECTs: ${sk.length} · all by hostname (no local DNS): ${sk.every((s) => s.atyp === 3)} · circuits: ${byUser.size}`);
  for (const [u, hosts] of byUser) console.log(`  ${String(u).split("-").pop().slice(0, 14).padEnd(16)} ${[...hosts].sort().join(", ")}`);
  console.log(`phone's own DNS lookups seen: ${sysDns.length} (${[...new Set(sysDns.map((r) => r.dns))].slice(0, 6).join(", ")}${sysDns.length > 6 ? ", …" : ""})`);
  if (MODE === "split") console.log(`Garmin lookups (allowed by choice): ${[...new Set([...app, ...sysDns].filter((r) => GARMIN.has(r.dns)).map((r) => r.dns))].join(", ") || "none"}`);
  const ui = log?.find((x) => "uiFetch" in x)?.uiFetch;
  console.log(`UI's own fetch to the internet: ${ui}`);
  const viol = log?.find((x) => "violations" in x)?.violations ?? [];
  console.log(`netguard blocked: ${viol.length}${viol.length ? ` (e.g. ${viol[0].replace(/^\S+ /, "")})` : ""}`);
  console.log(`firewall rejects (other protocols, IPv6): ${fw.v4 + fw.v6}`);
  if (leaks.length) { console.log(`PACKETS THAT BYPASSED THE PROXY: ${leaks.length}`); for (const l of leaks.slice(0, 12)) console.log("  ", JSON.stringify(l)); }
  else console.log("PACKETS THAT BYPASSED THE PROXY: none");

  let ok;
  if (MODE === "off") {
    ok = leaks.length > 0;
    console.log("RESULT:", ok ? "PASS (control run: leaks expected and seen)" : "FAIL (the capture saw nothing; the test proves nothing)");
  } else {
    const vacuous = sk.length === 0;
    if (vacuous) console.log("NO REQUESTS REACHED THE PROXY: the run proves nothing");
    const uiBlocked = typeof ui === "string" && ui.startsWith("blocked");
    if (!uiBlocked) console.log("THE UI REACHED THE NETWORK");
    ok = !leaks.length && !vacuous && uiBlocked && sk.every((s) => s.atyp === 3);
    console.log("RESULT:", ok ? "PASS" : "FAIL");
  }
  if (!ok) status = 1;
}
stop();
process.exit(status);
