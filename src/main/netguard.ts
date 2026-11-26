/*
 * Network guard: a last line of defence in the main process.
 *
 * Every outbound TCP connection in Node goes through net.Socket#connect (http,
 * https, tls, undici all end up there), every name lookup through node:dns,
 * every UDP packet through dgram. The guard wraps those and enforces a policy:
 *
 *   blocked  — nothing leaves the machine (locked vault, or Tor not ready)
 *   tor      — only 127.0.0.1/::1 on the Tor SOCKS port; no DNS at all
 *   direct   — normal networking (Tor off)
 *
 * Unix sockets and local IPC are always allowed. The policy defaults to
 * blocked, so code that runs before the vault is unlocked can't reach out.
 */
import net from "node:net";
import dns from "node:dns";
import dgram from "node:dgram";

/**
 * directHosts: hostnames allowed to bypass Tor (e.g. Garmin when the user chose
 * that). Their DNS lookups are allowed, and TCP only to the addresses those
 * lookups returned. Nothing else changes.
 */
export type Policy = { mode: "blocked"; directHosts?: string[] } | { mode: "direct" } | { mode: "tor"; ports: number[]; directHosts?: string[] };

let policy: Policy = { mode: "blocked" };
let installed = false;
const violations: string[] = [];
type Listener = (v: string) => void;
const listeners = new Set<Listener>();

/** Addresses that allowed direct hostnames resolved to (address → expiry ms). */
const directIps = new Map<string, number>();

export function setPolicy(p: Policy) {
  policy = p;
  if (!("directHosts" in p) || !p.directHosts?.length) directIps.clear();
}
const directHost = (name: string) => policy.mode !== "direct" && !!policy.directHosts?.includes(name.toLowerCase());
const directIp = (ip: string) => { const t = directIps.get(ip); return t !== undefined && t > Date.now(); };
export function getPolicy(): Policy { return policy; }
export function onViolation(fn: Listener) { listeners.add(fn); return () => listeners.delete(fn); }
export function recentViolations() { return [...violations]; }

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export class BlockedConnectionError extends Error {
  code = "EMOODIXBLOCKED";
}

function record(what: string): BlockedConnectionError {
  const msg = policy.mode === "tor" ? `Blocked: ${what} would bypass Tor` : `Blocked: ${what} (network is off while locked)`;
  violations.push(`${new Date().toISOString()} ${msg}`);
  if (violations.length > 50) violations.shift();
  listeners.forEach((l) => l(msg));
  return new BlockedConnectionError(msg);
}

export function allowedTcp(host: string | undefined, port: number | undefined): boolean {
  if (policy.mode === "direct") return true;
  if (host && (directHost(host) || directIp(host))) return true;
  if (policy.mode === "blocked") return false;
  return !!host && LOOPBACK.has(host) && port !== undefined && policy.ports.includes(Number(port));
}

function allowedName(name: string): boolean {
  if (policy.mode === "direct") return true;
  // IP literals need no DNS; split-routed hosts may be looked up; anything else is resolved by Tor (or not at all).
  return net.isIP(name) !== 0 || directHost(name);
}

/** Remembers what a split-routed host resolved to, so only those addresses can be connected to. */
function recordDirect(result: unknown) {
  const until = Date.now() + 10 * 60_000;
  const add = (a: unknown) => {
    const ip = typeof a === "string" ? a : (a as { address?: string })?.address;
    if (ip) directIps.set(ip, until);
  };
  if (Array.isArray(result)) result.forEach(add); else add(result);
}

type ConnectArgs = unknown[];
function target(args: ConnectArgs): { path?: string; host?: string; port?: number } {
  const a0 = args[0] as Record<string, unknown> | unknown[] | number | string;
  if (Array.isArray(a0)) return target(a0); // internal normalized form [options, cb]
  if (a0 && typeof a0 === "object") {
    const o = a0 as { path?: string; host?: string; port?: number | string };
    if (o.path) return { path: o.path };
    return { host: o.host ?? "localhost", port: o.port !== undefined ? Number(o.port) : undefined };
  }
  if (typeof a0 === "string" && isNaN(Number(a0))) return { path: a0 };
  return { port: Number(a0), host: typeof args[1] === "string" ? (args[1] as string) : "localhost" };
}

export function installGuard() {
  if (installed) return;
  installed = true;

  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const t = target(args);
    if (!t.path && !allowedTcp(t.host, t.port)) {
      const err = record(`TCP connection to ${t.host}:${t.port}`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  const wrapLookup = <F extends (...a: never[]) => unknown>(orig: F): F =>
    function (this: unknown, ...args: unknown[]) {
      const name = String(args[0]);
      if (!allowedName(name)) {
        const err = record(`DNS lookup for ${name}`);
        const cb = args.find((x) => typeof x === "function") as ((e: Error) => void) | undefined;
        if (cb) { process.nextTick(() => cb(err)); return; }
        return Promise.reject(err);
      }
      if (policy.mode !== "direct" && directHost(name)) {
        // wrap the callback / promise to record the resolved addresses
        const i = args.findIndex((x) => typeof x === "function");
        if (i >= 0) {
          const cb = args[i] as (e: Error | null, a?: unknown, f?: number) => void;
          args[i] = (e: Error | null, a?: unknown, f?: number) => { if (!e) recordDirect(a); cb(e, a, f); };
          return (orig as unknown as (...a: unknown[]) => unknown).apply(this, args);
        }
        const r = (orig as unknown as (...a: unknown[]) => unknown).apply(this, args);
        if (r && typeof (r as Promise<unknown>).then === "function") return (r as Promise<unknown>).then((v) => { recordDirect(v); return v; });
        return r;
      }
      return (orig as unknown as (...a: unknown[]) => unknown).apply(this, args);
    } as unknown as F;

  const fnNames = ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveTxt", "resolveSrv", "resolvePtr", "resolveNaptr", "resolveSoa", "resolveCaa", "reverse"] as const;
  const d = dns as unknown as Record<string, unknown>;
  const dp = dns.promises as unknown as Record<string, unknown>;
  const rp = dns.Resolver.prototype as unknown as Record<string, unknown>;
  const rpp = dns.promises.Resolver.prototype as unknown as Record<string, unknown>;
  for (const n of fnNames) {
    for (const obj of [d, dp, rp, rpp]) {
      if (typeof obj[n] === "function") obj[n] = wrapLookup(obj[n] as (...a: never[]) => unknown);
    }
  }

  const origSend = dgram.Socket.prototype.send;
  dgram.Socket.prototype.send = function (this: dgram.Socket, ...args: unknown[]) {
    if (policy.mode !== "direct") {
      const err = record("UDP packet");
      const cb = args.find((x) => typeof x === "function") as ((e: Error) => void) | undefined;
      if (cb) process.nextTick(() => cb(err));
      return;
    }
    return (origSend as (...a: unknown[]) => void).apply(this, args);
  } as typeof dgram.Socket.prototype.send;
  const origUdpConnect = dgram.Socket.prototype.connect;
  dgram.Socket.prototype.connect = function (this: dgram.Socket, ...args: unknown[]) {
    if (policy.mode !== "direct") throw record("UDP connect");
    return (origUdpConnect as (...a: unknown[]) => void).apply(this, args);
  } as typeof dgram.Socket.prototype.connect;
}
