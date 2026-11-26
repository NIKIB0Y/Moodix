/* The guard patches Node's networking globally, so it gets its own test file (own worker). */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import net from "node:net";
import dns from "node:dns";
import dgram from "node:dgram";
import https from "node:https";
import { installGuard, setPolicy } from "../src/main/netguard";
import { NetClient } from "../src/main/http";

let allowed: net.Server, other: net.Server, allowedPort = 0, otherPort = 0;

beforeAll(async () => {
  const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as net.AddressInfo).port)));
  allowed = net.createServer((c) => c.end());
  other = net.createServer((c) => c.end());
  allowedPort = await listen(allowed);
  otherPort = await listen(other);
  installGuard();
});
afterAll(() => { setPolicy({ mode: "direct" }); allowed.close(); other.close(); });

const tryConnect = (port: number, host = "127.0.0.1") => new Promise<string>((resolve) => {
  const s = net.connect(port, host);
  s.once("connect", () => { s.destroy(); resolve("connected"); });
  s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
});

describe("netguard in Tor mode", () => {
  beforeAll(() => setPolicy({ mode: "tor", ports: [allowedPort] }));
  it("allows only the Tor SOCKS port on loopback", async () => {
    expect(await tryConnect(allowedPort)).toBe("connected");
    expect(await tryConnect(otherPort)).toBe("EMOODIXBLOCKED");
    expect(await tryConnect(443, "93.184.215.14")).toBe("EMOODIXBLOCKED");
    expect(await tryConnect(allowedPort, "localhost")).toBe("EMOODIXBLOCKED"); // a name would need DNS
  });
  it("refuses every DNS lookup of a name", async () => {
    const cbErr = await new Promise<NodeJS.ErrnoException | null>((r) => dns.lookup("example.org", (e) => r(e)));
    expect(cbErr?.message).toMatch(/bypass Tor/);
    await expect(dns.promises.lookup("example.org")).rejects.toThrow(/bypass Tor/);
    await expect(dns.promises.resolve4("example.org")).rejects.toThrow(/bypass Tor/);
    await expect(new dns.promises.Resolver().resolveTxt("example.org")).rejects.toThrow(/bypass Tor/);
  });
  it("stops https.get, global fetch and UDP before any packet leaves", async () => {
    const e1 = await new Promise<Error>((r) => https.get("https://example.org/", () => r(new Error("connected?"))).on("error", r));
    expect(e1.message).toMatch(/bypass Tor/);
    await expect(fetch("https://example.org/")).rejects.toThrow();
    const sock = dgram.createSocket("udp4");
    const udpErr = await new Promise<Error | null>((r) => sock.send(Buffer.from("x"), 53, "1.1.1.1", (e) => r(e)));
    expect(udpErr?.message).toMatch(/bypass Tor/);
    sock.close();
  });
  it("NetClient in Tor mode can't fall back to a direct connection", async () => {
    const c = new NetClient();
    c.setMode({ kind: "tor", host: "127.0.0.1", port: 9 }); // Tor not running
    await expect(c.request({ url: "https://example.org/" })).rejects.toThrow();
  });
});

describe("netguard when locked", () => {
  beforeAll(() => setPolicy({ mode: "blocked" }));
  it("blocks even loopback and every lookup", async () => {
    expect(await tryConnect(allowedPort)).toBe("EMOODIXBLOCKED");
    await expect(dns.promises.lookup("example.org")).rejects.toThrow(/locked/);
  });
});

describe("netguard when Tor is off", () => {
  beforeAll(() => setPolicy({ mode: "direct" }));
  it("lets normal connections through", async () => {
    expect(await tryConnect(otherPort)).toBe("connected");
  });
});

import { TorManager } from "../src/main/tor";
describe("existing-Tor probe under the guard", () => {
  it("can reach the configured port while everything else stays blocked", async () => {
    const socks = net.createServer((c) => c.once("data", () => c.end(Buffer.from([5, 0]))));
    const port = await new Promise<number>((r) => socks.listen(0, "127.0.0.1", () => r((socks.address() as net.AddressInfo).port)));
    setPolicy({ mode: "tor", ports: [port] });
    expect((await new TorManager().useExternal(`127.0.0.1:${port}`)).state).toBe("ready");
    expect(await tryConnect(otherPort)).toBe("EMOODIXBLOCKED");
    socks.close();
  });
});

describe("split routing (Garmin direct, everything else Tor)", () => {
  it("lets only the named host resolve and connect, and only to its own addresses", async () => {
    setPolicy({ mode: "tor", ports: [allowedPort], directHosts: ["localhost"] });
    const addrs = await dns.promises.lookup("localhost", { all: true });
    expect(addrs.length).toBeGreaterThan(0);
    expect(await tryConnect(otherPort, "localhost")).not.toBe("EMOODIXBLOCKED"); // the split host, by name (may pick ::1 first)
    const v4 = addrs.find((a) => a.family === 4);
    if (v4) expect(await tryConnect(otherPort, v4.address)).toBe("connected");  // ...and by an address it resolved to
    await expect(dns.promises.lookup("example.org")).rejects.toThrow(/bypass Tor/);
    expect(await tryConnect(443, "93.184.215.14")).toBe("EMOODIXBLOCKED");    // any other address stays blocked
  });
  it("forgets the exception when the policy changes", async () => {
    setPolicy({ mode: "tor", ports: [allowedPort] });
    await expect(dns.promises.lookup("localhost")).rejects.toThrow(/bypass Tor/);
  });
});
