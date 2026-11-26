import { describe, expect, it, afterAll } from "vitest";
import net from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Vault, WrongPasswordError, VaultCorruptError } from "../src/main/vault";
import { socks5Connect, probeSocks } from "../src/main/socks";
import { NetClient } from "../src/main/http";
import { oauth1Header } from "../src/main/oauth1";
import { GarminClient, syncGarmin } from "../src/main/garmin";
import { hlDaily, type HlFill } from "../src/main/accounts/hyperliquid";
import { dydxDaily } from "../src/main/accounts/dydx";
import { parseTokens, nativeBalanceByDay } from "../src/main/accounts/evm";
import { btcBalanceByDay } from "../src/main/accounts/bitcoin";
import { solBalanceByDay } from "../src/main/accounts/solana";
import { isolationFor } from "../src/main/accounts/common";
import { edgeDays, markToMarket, snapshotPnl, validateAddress, splitAddresses } from "../src/core/portfolio";
import { passwordStrength } from "../src/core/password";
import { TorManager } from "../src/main/tor";
import { emptyState, type Account } from "../src/core/types";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moodix-test-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const FAST = { N: 2 ** 14, r: 8, p: 1 };

/* ------------------------------------------------------------ vault */
describe("vault", () => {
  it("round-trips data and rejects the wrong password", async () => {
    const f = path.join(tmp, "a.mdxvault");
    const v = new Vault<{ x: number; s: string }>(f, FAST);
    await v.create("correct horse battery staple", { x: 1, s: "secret wallet 0xabc" });
    expect(fs.readFileSync(f, "utf8")).not.toContain("secret wallet");
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    v.lock();
    await expect(v.unlock("wrong password here")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await v.unlock("correct horse battery staple")).toEqual({ x: 1, s: "secret wallet 0xabc" });
  });
  it("uses a fresh IV for every save", async () => {
    const f = path.join(tmp, "b.mdxvault");
    const v = new Vault<number>(f, FAST);
    await v.create("pw pw pw pw pw pw", 1);
    const iv1 = JSON.parse(fs.readFileSync(f, "utf8")).iv;
    await v.save(1);
    expect(JSON.parse(fs.readFileSync(f, "utf8")).iv).not.toBe(iv1);
  });
  it("detects tampering with the ciphertext or the KDF header", async () => {
    const f = path.join(tmp, "c.mdxvault");
    const v = new Vault<string>(f, FAST);
    await v.create("pw pw pw pw pw pw", "hello");
    v.lock();
    const orig = JSON.parse(fs.readFileSync(f, "utf8"));
    const ct = Buffer.from(orig.ct, "base64"); ct[0] ^= 1;
    fs.writeFileSync(f, JSON.stringify({ ...orig, ct: ct.toString("base64") }));
    await expect(v.unlock("pw pw pw pw pw pw")).rejects.toBeInstanceOf(WrongPasswordError);
    fs.writeFileSync(f, JSON.stringify({ ...orig, kdf: { ...orig.kdf, p: 2 } }));
    await expect(v.unlock("pw pw pw pw pw pw")).rejects.toBeInstanceOf(WrongPasswordError);
    fs.writeFileSync(f, JSON.stringify({ ...orig, kdf: { ...orig.kdf, N: 1024 } }));
    await expect(v.unlock("pw pw pw pw pw pw")).rejects.toBeInstanceOf(VaultCorruptError);
  });
  it("changes the password and re-salts", async () => {
    const f = path.join(tmp, "d.mdxvault");
    const v = new Vault<string>(f, FAST);
    await v.create("first password long", "data");
    const salt1 = JSON.parse(fs.readFileSync(f, "utf8")).kdf.salt;
    await expect(v.changePassword("nope nope nope", "second password long", "data")).rejects.toBeInstanceOf(WrongPasswordError);
    await v.changePassword("first password long", "second password long", "data");
    expect(JSON.parse(fs.readFileSync(f, "utf8")).kdf.salt).not.toBe(salt1);
    v.lock();
    await expect(v.unlock("first password long")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await v.unlock("second password long")).toBe("data");
  });
  it("uses strong default KDF parameters", async () => {
    const f = path.join(tmp, "e.mdxvault");
    await new Vault<number>(f).create("pw pw pw pw pw pw", 1);
    const kdf = JSON.parse(fs.readFileSync(f, "utf8")).kdf;
    expect(kdf).toMatchObject({ alg: "scrypt", N: 131072, r: 8, p: 1 });
  });
});

describe("password strength", () => {
  it("rejects short and common passwords, accepts passphrases", () => {
    expect(passwordStrength("short").ok).toBe(false);
    expect(passwordStrength("password12345").ok).toBe(false);
    expect(passwordStrength("aaaaaaaaaaaaaaaa").ok).toBe(false);
    expect(passwordStrength("abcdefgh12345678").ok).toBe(false);
    expect(passwordStrength("correct horse battery staple").ok).toBe(false); // 4 words ≈ 44 bits: too little
    expect(passwordStrength("maple orbit cactus velvet lantern").ok).toBe(true);
    expect(passwordStrength("v9#Lq2!xRt7&mZp4").ok).toBe(true);
  });
});

/* ------------------------------------------------------------ SOCKS + Tor-mode HTTP */
interface SocksLog { host: string; port: number; user?: string; atyp: number }
function mockSocks(): Promise<{ port: number; log: SocksLog[]; close(): void }> {
  const log: SocksLog[] = [];
  const server = net.createServer((c) => {
    let buf = Buffer.alloc(0), stage = 0, user: string | undefined;
    c.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 + buf[1]) {
        const methods = [...buf.subarray(2, 2 + buf[1])];
        buf = buf.subarray(2 + buf[1]);
        const m = methods.includes(2) ? 2 : 0;
        c.write(Buffer.from([5, m]));
        stage = m === 2 ? 1 : 2;
      }
      if (stage === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
        const ul = buf[1];
        user = buf.subarray(2, 2 + ul).toString();
        const pl = buf[2 + ul];
        buf = buf.subarray(3 + ul + pl);
        c.write(Buffer.from([1, 0]));
        stage = 2;
      }
      if (stage === 2 && buf.length >= 5) {
        const atyp = buf[3];
        const hl = atyp === 3 ? buf[4] : 4;
        const off = atyp === 3 ? 5 : 4;
        if (buf.length < off + hl + 2) return;
        const host = atyp === 3 ? buf.subarray(off, off + hl).toString() : [...buf.subarray(4, 8)].join(".");
        const port = buf.readUInt16BE(off + hl);
        buf = buf.subarray(off + hl + 2);
        log.push({ host, port, user, atyp });
        stage = 3;
        const up = net.connect(port, "127.0.0.1", () => {
          c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (buf.length) up.write(buf);
          c.pipe(up).pipe(c);
        });
        up.on("error", () => { c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); });
      }
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ port: (server.address() as net.AddressInfo).port, log, close: () => server.close() })));
}

function httpServer(handler: http.RequestListener): Promise<{ port: number; close(): void }> {
  const s = http.createServer(handler);
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r({ port: (s.address() as net.AddressInfo).port, close: () => { s.closeAllConnections(); s.close(); } })));
}

describe("SOCKS5 client", () => {
  it("sends the hostname to the proxy (no local DNS) and authenticates", async () => {
    const socks = await mockSocks();
    const web = await httpServer((_q, r) => r.end("hi"));
    const s = await socks5Connect({ proxyHost: "127.0.0.1", proxyPort: socks.port, destHost: "127.0.0.1", destPort: web.port, username: "u1", password: "x" });
    s.write("GET / HTTP/1.0\r\n\r\n");
    const body = await new Promise<string>((r) => { let t = ""; s.on("data", (d) => (t += d)); s.on("end", () => r(t)); });
    expect(body).toContain("hi");
    expect(socks.log[0]).toMatchObject({ host: "127.0.0.1", atyp: 3, user: "u1" });
    expect(await probeSocks("127.0.0.1", socks.port)).toBe(true);
    socks.close(); web.close();
  });
  it("fails cleanly when nothing listens", async () => {
    await expect(socks5Connect({ proxyHost: "127.0.0.1", proxyPort: 9, destHost: "example.org", destPort: 443 })).rejects.toThrow(/Tor proxy/);
  });
});

describe("NetClient", () => {
  it("in Tor mode, routes every request through SOCKS with per-key circuits", async () => {
    const socks = await mockSocks();
    const web = await httpServer((q, r) => r.end(JSON.stringify({ path: q.url })));
    const c = new NetClient();
    c.setMode({ kind: "tor", host: "127.0.0.1", port: socks.port });
    const a = await c.json<{ path: string }>(`http://127.0.0.1:${web.port}/a`, { isolation: isolationFor("0xAAA") });
    const b = await c.json<{ path: string }>(`http://127.0.0.1:${web.port}/b`, { isolation: isolationFor("0xBBB") });
    expect(a.path).toBe("/a");
    expect(b.path).toBe("/b");
    expect(socks.log.length).toBeGreaterThanOrEqual(2);
    const users = new Set(socks.log.map((l) => l.user));
    expect(users.size).toBe(2); // two addresses → two Tor circuits
    expect([...users].every((u) => u && !u.includes("0xAAA") && !u.includes("0xBBB"))).toBe(true); // addresses never in credentials
    socks.close(); web.close();
  });
  it("blocks everything when locked or waiting for Tor", async () => {
    const c = new NetClient();
    await expect(c.request({ url: "https://example.org" })).rejects.toThrow(/Locked/);
  });
  it("refuses plain HTTP to the internet", async () => {
    const c = new NetClient();
    c.setMode({ kind: "direct" });
    await expect(c.request({ url: "http://example.org" })).rejects.toThrow(/non-HTTPS/);
  });
});

describe("isolation keys", () => {
  it("differ per address, ignore case and whitespace", () => {
    expect(isolationFor("0xAbC")).toBe(isolationFor(" 0xabc "));
    expect(isolationFor("bc1qaaa")).not.toBe(isolationFor("bc1qbbb"));
  });
});

describe("TorManager (external)", () => {
  it("accepts a local SOCKS port and refuses remote ones", async () => {
    const socks = await mockSocks();
    const t = new TorManager();
    expect((await t.useExternal(`127.0.0.1:${socks.port}`)).state).toBe("ready");
    await expect(t.useExternal("10.0.0.5:9050")).rejects.toThrow(/this machine/);
    await expect(t.useExternal("127.0.0.1:19")).rejects.toThrow(/No Tor/);
    socks.close();
  });
});

/* ------------------------------------------------------------ OAuth1 + Garmin */
describe("OAuth1", () => {
  it("matches the RFC 5849 / Twitter reference signature", () => {
    const h = oauth1Header({
      method: "POST", url: "https://api.twitter.com/1.1/statuses/update.json?include_entities=true",
      consumerKey: "xvz1evFS4wEEPTGEFPHBog", consumerSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
      token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb", tokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
      bodyParams: { status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
      nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg", timestamp: "1318622958",
    });
    expect(h).toContain(`oauth_signature="${encodeURIComponent("hCtSmYh+iHYCEqBWrE7C7hYmtUk=")}"`);
  });
});

function verifyOAuth(header: string | undefined, method: "GET" | "POST", url: string, secret: string, tokenSecret?: string, body?: Record<string, string>) {
  if (!header?.startsWith("OAuth ")) return false;
  const p = Object.fromEntries([...header.slice(6).matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], decodeURIComponent(m[2])]));
  const expect = oauth1Header({ method, url, consumerKey: p.oauth_consumer_key, consumerSecret: secret, token: p.oauth_token, tokenSecret, bodyParams: body, nonce: p.oauth_nonce, timestamp: p.oauth_timestamp });
  return expect.includes(`oauth_signature="${encodeURIComponent(p.oauth_signature)}"`);
}

const CONSUMER_SECRET = "E08WAR897WEy2knn7aFBrvegVAf0AFdWBBF";

function garminMock(opts: { mfa: boolean }) {
  const seen: string[] = [];
  return httpServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    seen.push(`${req.method} ${u.pathname}`);
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const form = Object.fromEntries(new URLSearchParams(body));
      const html = (title: string, extra = "") => res.end(`<html><head><title>${title}</title></head><body>${extra}</body></html>`);
      const full = `http://127.0.0.1:${(req.socket.address() as net.AddressInfo).port}${req.url}`;
      if (u.pathname === "/sso/embed") { res.setHeader("set-cookie", ["GARMIN-SSO=1; Path=/"]); return html("embed"); }
      if (u.pathname === "/sso/signin" && req.method === "GET") {
        if (!String(req.headers.cookie).includes("GARMIN-SSO=1")) { res.statusCode = 400; return res.end(); }
        return html("GARMIN Authentication Application", `<input type="hidden" name="_csrf" value="CSRF1" />`);
      }
      if (u.pathname === "/sso/signin" && req.method === "POST") {
        if (form._csrf !== "CSRF1" || form.username !== "me@example.com" || form.password !== "hunter2 hunter2") return html("GARMIN Authentication Application");
        if (opts.mfa) return html("Enter MFA code for login", `<input name="_csrf" value="CSRF2">`);
        return html("Success", `<script>var u = "https://sso.garmin.com/sso/embed?ticket=ST-0001-abc";</script>`);
      }
      if (u.pathname === "/sso/verifyMFA/loginEnterMfaCode") {
        return form["mfa-code"] === "123456" && form._csrf === "CSRF2"
          ? html("Success", `"https://sso.garmin.com/sso/embed?ticket=ST-0002-mfa"`) : html("Enter MFA code for login", `<input name="_csrf" value="CSRF2">`);
      }
      if (u.pathname === "/oauth-service/oauth/preauthorized") {
        if (!verifyOAuth(req.headers.authorization, "GET", full, CONSUMER_SECRET) || !u.searchParams.get("ticket")?.startsWith("ST-")) { res.statusCode = 401; return res.end(); }
        return res.end("oauth_token=T1&oauth_token_secret=S1&mfa_token=MFA1");
      }
      if (u.pathname === "/oauth-service/oauth/exchange/user/2.0") {
        if (!verifyOAuth(req.headers.authorization, "POST", full, CONSUMER_SECRET, "S1", form) || form.mfa_token !== "MFA1") { res.statusCode = 401; return res.end(); }
        return res.end(JSON.stringify({ access_token: "A1", refresh_token: "R1", expires_in: 3600 }));
      }
      if (req.headers.authorization !== "Bearer A1") { res.statusCode = 401; return res.end(); }
      const date = u.searchParams.get("calendarDate") ?? u.searchParams.get("date") ?? u.pathname.split("/").pop();
      if (u.pathname === "/userprofile-service/socialProfile") return res.end(JSON.stringify({ displayName: "tester" }));
      if (u.pathname.startsWith("/usersummary-service/usersummary/daily/tester"))
        return res.end(JSON.stringify({ calendarDate: date, totalSteps: 9000, restingHeartRate: 51, averageStressLevel: 28, bodyBatteryHighestValue: 82 }));
      if (u.pathname.startsWith("/wellness-service/wellness/dailySleepData/tester"))
        return res.end(JSON.stringify({
          dailySleepDTO: { id: 1, calendarDate: date, sleepTimeSeconds: 27000, deepSleepSeconds: 5400, napTimeSeconds: date === "2026-11-26" ? 1800 : 0, sleepScores: { overall: { value: 81 } }, sleepNeed: { actual: 470, baseline: 480 } },
          skinTempDataExists: true, avgSkinTempDeviationC: 0.3, wellnessSpO2SleepSummaryDTO: { averageSpO2: 95.4, lowestSpO2: 89 },
        }));
      if (u.pathname === "/activitylist-service/activities/search/activities") {
        seen.push(`activities ${u.searchParams.get("startDate")}..${u.searchParams.get("endDate")} @${u.searchParams.get("start")}`);
        if (u.searchParams.get("start") !== "0") return res.end("[]");
        return res.end(JSON.stringify([
          { activityId: 11, activityName: "Morning Run", startTimeLocal: "2026-11-25 07:10:00", activityType: { typeKey: "running" }, duration: 2700, distance: 8100, averageHR: 141, activityTrainingLoad: 96.4, aerobicTrainingEffect: 3.1, trainingEffectLabel: "TEMPO" },
          { activityId: 12, startTimeLocal: "2026-11-25 18:00:00", activityType: { typeKey: "strength_training" }, duration: 2400, activityTrainingLoad: 31 },
        ]));
      }
      if (u.pathname.startsWith("/metrics-service/metrics/maxmet/daily/"))
        return res.end(JSON.stringify([{ userId: 1, generic: { calendarDate: "2026-11-25", vo2MaxPreciseValue: 48.6, vo2MaxValue: 49 }, cycling: { calendarDate: "2026-11-25", vo2MaxPreciseValue: 52.1 } }]));
      if (u.pathname === "/metrics-service/metrics/endurancescore/stats") { res.statusCode = 500; return res.end(); } // a watch without it
      if (u.pathname.startsWith("/metrics-service/metrics/trainingstatus/aggregated/"))
        return res.end(JSON.stringify({ mostRecentTrainingStatus: { latestTrainingStatusData: { "99": { calendarDate: date, trainingStatusFeedbackPhrase: "PRODUCTIVE_2", primaryTrainingDevice: true, acuteTrainingLoadDTO: { dailyTrainingLoadAcute: 410, dailyTrainingLoadChronic: 360, dailyAcuteChronicWorkloadRatio: 1.1 } } } } }));
      if (u.pathname.startsWith("/hrv-service/hrv/")) { if (date === "2026-11-24") { res.statusCode = 204; return res.end(); } return res.end(JSON.stringify({ hrvSummary: { calendarDate: date, lastNightAvg: 58 } })); }
      if (u.pathname.startsWith("/metrics-service/metrics/trainingreadiness/")) return res.end(JSON.stringify([{ calendarDate: date, score: 71, level: "MODERATE" }]));
      res.statusCode = 404; res.end();
    });
  }).then((s) => ({ ...s, seen }));
}

describe("Garmin client (against a local mock of the sign-in flow)", () => {
  const client = (port: number) => {
    const c = new NetClient();
    c.setMode({ kind: "direct" });
    return new GarminClient(c, { sso: `http://127.0.0.1:${port}/sso`, api: `http://127.0.0.1:${port}`, consumerUrl: `http://127.0.0.1:${port}/consumer.json` });
  };
  it("signs in, signs OAuth correctly, and syncs days", async () => {
    const m = await garminMock({ mfa: false });
    const g = client(m.port);
    const secrets = await g.login("me@example.com", "hunter2 hunter2", async () => { throw new Error("no MFA expected"); });
    expect(secrets.oauth1).toMatchObject({ token: "T1", secret: "S1", mfaToken: "MFA1" });
    expect(secrets.oauth2.access_token).toBe("A1");
    const progress: number[] = [];
    const r = await syncGarmin(g, secrets, "2026-11-24", "2026-11-26", undefined, (d) => progress.push(d), 0);
    expect(r.displayName).toBe("tester");
    expect(progress).toEqual([1, 2, 3]);
    expect(r.days).toHaveLength(3);
    expect(r.days[2]).toMatchObject({ date: "2026-11-26", steps: 9000, rhr: 51, stress: 28, bodyBattery: 82, sleepHours: 7.5, sleepScore: 81, hrv: 58, garminReadiness: 71, source: "garmin-sync" });
    expect(r.days[0].hrv).toBeUndefined(); // 204 for that day
    // naps, sleep need, SpO2 and skin temperature come with the sleep request
    expect(r.days[2]).toMatchObject({ napMin: 30, sleepNeedH: 7.83, spo2: 95.4, spo2Low: 89, skinTemp: 0.3 });
    expect(r.days[0].napMin).toBe(0);
    // once per sync: activities (with each day's load), VO2 max (running, not cycling) and training status
    expect(r.activities?.map((x) => [x.id, x.type, x.durationMin, x.load])).toEqual([["11", "running", 45, 96], ["12", "strength_training", 40, 31]]);
    expect(r.days[1]).toMatchObject({ date: "2026-11-25", trainingLoad: 127, trainingMin: 85, vo2max: 48.6 });
    expect(r.days[2]).toMatchObject({ trainingLoad: 0, trainingMin: 0 });
    expect(r.fitness).toEqual({ date: "2026-11-26", status: "Productive", acuteLoad: 410, chronicLoad: 360, ratio: 1.1 });
    expect(r.failed).toBe(0); // the endurance score endpoint failing doesn't count: not every watch has it
    expect(m.seen).toContain("activities 2026-11-24..2026-11-26 @0");
    const chunks: number[] = [];
    await syncGarmin(g, secrets, "2026-11-14", "2026-11-26", "tester", () => undefined, 0, (p) => chunks.push(p.days.length));
    expect(chunks).toEqual([5, 10]); // saved after day 5 and day 10 of 13, then the final result
    m.close();
  });
  it("asks for an MFA code and continues", async () => {
    const m = await garminMock({ mfa: true });
    let asked = 0;
    const s = await client(m.port).login("me@example.com", "hunter2 hunter2", async () => { asked++; return "123456"; });
    expect(asked).toBe(1);
    expect(s.oauth2.access_token).toBe("A1");
    expect(m.seen).toContain("POST /sso/verifyMFA/loginEnterMfaCode");
    m.close();
  });
  it("reports a wrong password without leaking it", async () => {
    const m = await garminMock({ mfa: false });
    const err = (await client(m.port).login("me@example.com", "wrong wrong", async () => "").catch((e) => e)) as Error;
    expect(err.message).toMatch(/didn't accept/);
    expect(err.message).not.toContain("wrong wrong");
    m.close();
  });
});

/* ------------------------------------------------------------ trackers */
describe("Hyperliquid parsing", () => {
  const t0 = new Date(2026, 10, 25, 10, 0).getTime();
  const fills: HlFill[] = [
    { coin: "ETH", px: "3000", sz: "1", side: "B", time: t0, dir: "Open Long", closedPnl: "0", oid: 1, fee: "1", tid: 1, feeToken: "USDC" },
    { coin: "ETH", px: "3050", sz: "0.6", side: "A", time: t0 + 3_600_000, dir: "Close Long", closedPnl: "30", oid: 2, fee: "0.5", tid: 2, feeToken: "USDC" },
    { coin: "ETH", px: "3083.33", sz: "0.4", side: "A", time: t0 + 3_660_000, dir: "Close Long", closedPnl: "33.33", oid: 2, fee: "0.5", tid: 3, feeToken: "USDC" },
  ];
  it("computes daily P&L (realised − fees + funding) and closing trades", () => {
    const { daily, trades } = hlDaily(fills, [{ time: t0 + 7_200_000, delta: { type: "funding", coin: "ETH", usdc: "-2" } }], "acc");
    expect(daily).toHaveLength(1);
    expect(daily[0]).toMatchObject({ date: "2026-11-25", realized: 63.33, fees: 2, funding: -2, pnl: 59.33, trades: 1 });
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ id: "hl-2", side: "long", qty: 1, pnl: 62.33, symbol: "ETH" });
  });

});

describe("dYdX parsing", () => {
  it("turns cumulative P&L snapshots into daily P&L", () => {
    const { daily, equity } = dydxDaily([
      { equity: "1000", totalPnl: "0", netTransfers: "1000", createdAt: "2026-11-23T20:00:00.000Z" },
      { equity: "1040", totalPnl: "40", netTransfers: "1000", createdAt: "2026-11-24T20:00:00.000Z" },
      { equity: "1530", totalPnl: "30", netTransfers: "1500", createdAt: "2026-11-25T20:00:00.000Z" },
    ]);
    expect(daily.map((d) => d.pnl)).toEqual([40, -10]); // the 500 deposit is not P&L
    expect(equity.at(-1)!.value).toBe(1530);
  });
});

describe("wallet parsing", () => {
  it("keeps priced ERC-20s and drops spam and dust", () => {
    const h = parseTokens([
      { token: { symbol: "USDC", decimals: "6", exchange_rate: "1", type: "ERC-20" }, value: "2500000000" },
      { token: { symbol: "SCAM", decimals: "18", exchange_rate: null, type: "ERC-20" }, value: "1000000000000000000000" },
      { token: { symbol: "DUST", decimals: "18", exchange_rate: "0.5", type: "ERC-20" }, value: "1000" },
      { token: { symbol: "NFT", decimals: null, exchange_rate: "10", type: "ERC-721" }, value: "1" },
    ], "Base");
    expect(h).toEqual([{ asset: "USDC", chain: "Base", amount: 2500, price: 1, value: 2500 }]);
  });
  it("rebuilds native balances per day", () => {
    const m = nativeBalanceByDay([{ block_timestamp: "2026-11-20T10:00:00Z", value: "1000000000000000000" }, { block_timestamp: "2026-11-20T15:00:00Z", value: "2000000000000000000" }], 1.5, "2026-11-26");
    expect(m.get("2026-11-20")).toBe(2);
    expect(m.get("2026-11-26")).toBe(1.5);
  });
  it("rebuilds BTC balance history from transactions", () => {
    const me = "bc1qme";
    const ts = (d: string) => Math.floor(new Date(`${d}T12:00:00`).getTime() / 1000);
    const txs = [
      { txid: "a", status: { confirmed: true, block_time: ts("2026-11-20") }, vin: [{ prevout: { scriptpubkey_address: "bc1qx", value: 200_000_000 } }], vout: [{ scriptpubkey_address: me, value: 100_000_000 }] },
      { txid: "b", status: { confirmed: true, block_time: ts("2026-11-22") }, vin: [{ prevout: { scriptpubkey_address: "bc1qy", value: 80_000_000 } }], vout: [{ scriptpubkey_address: me, value: 70_000_000 }] },
      { txid: "c", status: { confirmed: true, block_time: ts("2026-11-24") }, vin: [{ prevout: { scriptpubkey_address: me, value: 70_000_000 } }], vout: [{ scriptpubkey_address: "bc1qz", value: 20_000_000 }, { scriptpubkey_address: me, value: 49_990_000 }] },
    ];
    const m = btcBalanceByDay(txs, new Set([me]), 1.4999, "2026-11-26");
    expect(m.get("2026-11-19")).toBeCloseTo(0, 8);
    expect(m.get("2026-11-20")).toBeCloseTo(1, 8);
    expect(m.get("2026-11-22")).toBeCloseTo(1.7, 8);
    expect(m.get("2026-11-24")).toBeCloseTo(1.4999, 8);
  });
  it("rebuilds SOL balances from post-balances", () => {
    const t = (d: string) => Math.floor(new Date(`${d}T12:00:00`).getTime() / 1000);
    const m = solBalanceByDay([{ blockTime: t("2026-11-21"), post: 3 }, { blockTime: t("2026-11-21") + 60, post: 4 }], 4.2, "2026-11-26");
    expect(m.get("2026-11-21")).toBe(4);
  });
});

describe("holding P&L", () => {
  it("counts price moves on start-of-day holdings, never deposits", () => {
    const bal = new Map([["2026-11-01", 1], ["2026-11-03", 2]]);
    const px = new Map([["2026-11-01", 100], ["2026-11-02", 110], ["2026-11-03", 120], ["2026-11-04", 130]]);
    const { daily, equity } = markToMarket(bal, px, "2026-11-01", "2026-11-04");
    expect(daily.map((d) => [d.date, d.pnl])).toEqual([["2026-11-02", 10], ["2026-11-03", 10], ["2026-11-04", 20]]);
    expect(equity.at(-1)).toEqual({ date: "2026-11-04", value: 260 });
  });
  it("tracks token P&L forward from snapshots", () => {
    const p = snapshotPnl([
      { date: "2026-11-01", holdings: [{ asset: "ARB", amount: 100, price: 1 }] },
      { date: "2026-11-02", holdings: [{ asset: "ARB", amount: 150, price: 1.1 }] },
    ]);
    expect(p[0].pnl).toBeCloseTo(10);
  });
  it("judges closed positions by their opening day, only from accounts marked for Edge", () => {
    const accts: Account[] = [
      { id: "dex", kind: "hyperliquid", label: "", addresses: ["0x"], inEdge: true, addedAt: "2026-01-01" },
      { id: "off", kind: "hyperliquid", label: "", addresses: ["0x"], inEdge: false, addedAt: "2026-01-01" },
    ];
    const at = (d: number, h = 10) => new Date(2026, 10, d, h).getTime();
    const trip = (id: string, open: number, close: number | undefined, pnl: number, partial?: boolean) => ({
      id, accountId: "dex", coin: "BTC", side: "long" as const, openedAt: open, closedAt: close, partial, decisions: [], maxSize: 1, realized: pnl, fees: 0, funding: 0, pnl,
    });
    const days = edgeDays(accts, {
      dex: { ...emptyState("dex"), daily: [{ date: "2026-11-02", pnl: 50 }], trips: [trip("a", at(2), at(9), 120), trip("b", at(2, 15), at(3), -40), trip("c", at(5), undefined, 10), trip("d", at(1), at(4), 99, true)] },
      off: { ...emptyState("off"), trips: [trip("e", at(2), at(3), 900)] },
    });
    expect(days.map((d) => [d.date, d.pnl, d.wins, d.losses])).toEqual([["2026-11-02", 120, 1, 0], ["2026-11-02", -40, 0, 1]]);
    expect(days[0].position!.heldDays).toBeCloseTo(7);
  });
});

describe("address validation", () => {
  it("accepts real formats and rejects others", () => {
    expect(validateAddress("evm", "0x" + "a".repeat(40))).toBeNull();
    expect(validateAddress("evm", "0x123")).not.toBeNull();
    expect(validateAddress("bitcoin", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBeNull();
    expect(validateAddress("bitcoin", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa")).toBeNull();
    expect(validateAddress("bitcoin", "xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz")).toBeNull();
    expect(validateAddress("bitcoin", "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi")).toMatch(/private key/);
    expect(validateAddress("solana", "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).toBeNull();
    expect(validateAddress("dydx", "dydx1" + "q".repeat(38))).toBeNull();
    expect(splitAddresses("a b\nc, a")).toEqual(["a", "b", "c"]);
  });
});

describe("wallet parsing edge cases", () => {
  it("skips Blockscout entries without token info", () => {
    expect(parseTokens([{ token: null, value: "1" }, { token: { symbol: "USDC", decimals: "6", exchange_rate: "1", type: "ERC-20" }, value: "1000000" }] as never, "Base")).toHaveLength(1);
  });
});

describe("NetClient split routing", () => {
  it("sends the split host directly and everything else through Tor", async () => {
    const socks = await mockSocks();
    const web = await httpServer((q, r) => r.end(JSON.stringify({ path: q.url })));
    const c = new NetClient();
    c.setMode({ kind: "tor", host: "127.0.0.1", port: socks.port }, ["localhost"]);
    const viaDirect = await c.json<{ path: string }>(`http://localhost:${web.port}/garmin`, { isolation: "garmin" });
    const viaTor = await c.json<{ path: string }>(`http://127.0.0.1:${web.port}/wallet`, { isolation: "addr-x" });
    expect(viaDirect.path).toBe("/garmin");
    expect(viaTor.path).toBe("/wallet");
    expect(socks.log.map((l) => l.host)).toEqual(["127.0.0.1"]); // only the wallet request went through the proxy
    socks.close(); web.close();
  });
  it("never keeps the exception while locked", async () => {
    const c = new NetClient();
    c.setMode({ kind: "blocked", reason: "Locked" }, ["localhost"]);
    expect(c.isDirect("localhost")).toBe(false);
  });
});

import { pricedTokens } from "../src/main/accounts/solana";
describe("Solana token pricing", () => {
  it("drops tokens without real liquidity", () => {
    expect(pricedTokens({ A: { usdPrice: 1, liquidity: 2_000_000 }, B: { usdPrice: 0.004, liquidity: 900 }, C: null, D: { usdPrice: 2 } })).toEqual({ A: 1, D: 2 });
  });
});
describe("onion URLs", () => {
  it("are only allowed in Tor mode", async () => {
    const c = new NetClient();
    c.setMode({ kind: "direct" });
    await expect(c.request({ url: "http://exampleonionaddress.onion/x" })).rejects.toThrow(/need Tor/);
  });
});

import { cumulativePnl } from "../src/core/portfolio";
describe("cumulative P&L chart", () => {
  it("adds daily P&L across accounts without jumps from late history", () => {
    const accts: Account[] = [
      { id: "a", kind: "evm", label: "A", addresses: ["0x"], inEdge: false, addedAt: "2026-01-01" },
      { id: "b", kind: "solana", label: "B", addresses: ["x"], inEdge: false, addedAt: "2026-11-26" },
    ];
    const c = cumulativePnl(accts, {
      a: { ...emptyState("a"), daily: [{ date: "2026-11-24", pnl: 10 }, { date: "2026-11-26", pnl: -4 }], equity: [{ date: "2026-11-24", value: 100 }] },
      b: { ...emptyState("b"), daily: [], equity: [{ date: "2026-11-26", value: 1e9 }] },
    }, "2026-11-24", "2026-11-26");
    expect(c.map((x) => x.value)).toEqual([10, 10, 6]);
  });
});

import { lastSignaturePerDay } from "../src/main/accounts/solana";
describe("Solana history", () => {
  it("needs only the newest transaction of each day", () => {
    const t = (d: string, h: number) => Math.floor(new Date(`${d}T${String(h).padStart(2, "0")}:00:00`).getTime() / 1000);
    const r = lastSignaturePerDay([
      { signature: "c", blockTime: t("2026-11-25", 20) }, { signature: "b", blockTime: t("2026-11-25", 9) },
      { signature: "a", blockTime: t("2026-11-24", 12) }, { signature: "x", blockTime: null },
    ]);
    expect(r).toEqual([{ signature: "c", date: "2026-11-25" }, { signature: "a", date: "2026-11-24" }]);
  });
});

import { spotIndex, spotHoldings } from "../src/main/accounts/hyperliquid";
describe("Hyperliquid spot", () => {
  const meta = {
    tokens: [{ name: "USDC", index: 0 }, { name: "PURR", index: 1 }, { name: "HYPE", index: 150 }, { name: "ODD", index: 7 }],
    universe: [{ name: "PURR/USDC", tokens: [1, 0] as [number, number], index: 0 }, { name: "@107", tokens: [150, 0] as [number, number], index: 107 }],
  };
  const ctxs = [{ coin: "PURR/USDC", midPx: "0.073", markPx: "0.0729" }, { coin: "@107", midPx: "61.64", markPx: "61.6" }];
  it("maps spot markets to token names and USDC prices", () => {
    const sx = spotIndex(meta, ctxs);
    expect(sx.name("@107")).toBe("HYPE");
    expect(sx.name("BTC")).toBe("BTC");
    expect(sx.price("HYPE")).toBe(61.64);
    expect(sx.price("USDC")).toBe(1);
    expect(sx.price("ODD")).toBeUndefined();
  });
  it("values balances and computes unrealised P&L from the cost basis", () => {
    const sx = spotIndex(meta, ctxs);
    const r = spotHoldings([
      { coin: "USDC", token: 0, total: "100", entryNtl: "0" },
      { coin: "HYPE", token: 150, total: "10", entryNtl: "500" },
      { coin: "ODD", token: 7, total: "3" },
    ], sx.price);
    expect(r.holdings[0]).toMatchObject({ asset: "HYPE", value: 616.4 });
    expect(r.spotUnrealized).toBeCloseTo(116.4);
    expect(r.unpriced).toEqual(["ODD"]);
  });
  it("charges spot fees paid in the bought token at its price", () => {
    const sx = spotIndex(meta, ctxs);
    const t0 = new Date(2026, 10, 25, 10).getTime();
    const { daily } = hlDaily([{ coin: "@107", px: "60", sz: "10", side: "B", time: t0, dir: "Buy", closedPnl: "0", oid: 9, fee: "0.01", tid: 9, feeToken: "HYPE" }], [], "a",
      { feeUsd: (f) => (f.feeToken === "USDC" ? Number(f.fee) : Number(f.fee) * (sx.price(f.feeToken!) ?? 0)), name: sx.name });
    expect(daily[0].fees).toBeCloseTo(0.62, 2);
  });
});

import { EVM_CHAINS } from "../src/core/portfolio";
describe("EVM chain list", () => {
  it("covers the major chains, each with a data source and a unique id", () => {
    const ids = EVM_CHAINS.map((c) => c.id);
    for (const want of ["ethereum", "polygon", "arbitrum", "base", "optimism", "bnb", "avalanche", "zksync", "linea", "scroll"]) expect(ids).toContain(want);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of EVM_CHAINS) {
      expect(c.blockscout || c.rpc).toBeTruthy();
      expect((c.blockscout ?? c.rpc)!).toMatch(/^https:\/\//);
    }
  });
});

import { GarminError, torBanned } from "../src/main/garmin";
describe("Garmin refusals", () => {
  it("are classified as blocked and name the step", async () => {
    const web = await httpServer((req, res) => {
      if (req.url!.startsWith("/sso/embed")) return res.end("<title>embed</title>");
      res.statusCode = 403; res.setHeader("cf-mitigated", "challenge"); res.end("<html>Just a moment...</html>");
    });
    const c = new NetClient();
    c.setMode({ kind: "direct" });
    const g = new GarminClient(c, { sso: `http://127.0.0.1:${web.port}/sso`, api: `http://127.0.0.1:${web.port}`, consumerUrl: "x" });
    const err = (await g.login("a@b.c", "pw pw", async () => "").catch((e) => e)) as GarminError;
    expect(err).toBeInstanceOf(GarminError);
    expect(err.kind).toBe("blocked");
    expect(err.message).toMatch(/HTTP 403 at the sign-in page/);
    expect(err.message).toMatch(/bot protection/);
    web.close();
  });
  it("recognise Garmin's Tor ban (Cloudflare 1009) at sign-in and in the data API", async () => {
    // The body Cloudflare returned to Tor exits on 2026-11-26 (ray and zone removed).
    const ban = JSON.stringify({ title: "Error 1009: Access denied", status: 403, error_code: 1009, error_name: "country_banned", cloudflare_error: true });
    const web = await httpServer((_req, res) => {
      res.statusCode = 403; res.setHeader("content-type", "application/json"); res.end(ban);
    });
    const c = new NetClient();
    c.setMode({ kind: "direct" });
    const g = new GarminClient(c, { sso: `http://127.0.0.1:${web.port}/sso`, api: `http://127.0.0.1:${web.port}`, consumerUrl: "x" });
    const err = (await g.login("a@b.c", "pw pw", async () => "").catch((e) => e)) as GarminError;
    expect(err.kind).toBe("blocked");
    expect(err.message).toMatch(/every connection that comes through Tor/);
    const apiErr = (await g.api({ oauth1: { token: "t", secret: "s" }, oauth2: { access_token: "a", expires_at: Date.now() / 1000 + 3600 } } as never, "/x").catch((e) => e)) as GarminError;
    expect(apiErr).toBeInstanceOf(GarminError);
    expect(apiErr.kind).toBe("blocked");
    // Garmin's own 403 (no Cloudflare ban) is not mistaken for it
    expect(torBanned('{"message":"HTTP 403 Forbidden","error":"ForbiddenException"}')).toBe(false);
    web.close();
  });
});
