/*
 * The one HTTP client of the app. Nothing else in Moodix talks to the network.
 *
 * direct mode — undici with the default connector.
 * tor mode    — undici with a custom connector: SOCKS5 to Tor (hostname sent
 *               to Tor, so no local DNS) → TLS on top. One connection pool per
 *               isolation key, each with its own SOCKS credentials, so Tor builds
 *               separate circuits per account and providers can't link them.
 * blocked     — every request fails before touching a socket.
 */
import { Agent, fetch, type Dispatcher } from "undici";
import tls from "node:tls";
import { socks5Connect } from "./socks";
import { setPolicy } from "./netguard";
import { randomBytes } from "node:crypto";

export type NetMode = { kind: "blocked"; reason: string } | { kind: "direct" } | { kind: "tor"; host: string; port: number };

export interface HttpRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Requests with the same key share a Tor circuit. */
  isolation?: string;
  timeoutMs?: number;
  redirect?: "follow" | "manual";
}

export interface HttpResponse {
  status: number;
  url: string;
  headers: Headers;
  setCookies: string[];
  text: string;
  json<T = unknown>(): T;
}

export class HttpError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string) { super(message); }
}

const MAX_BODY = 40 * 1024 * 1024;
const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

export class NetClient {
  private mode: NetMode = { kind: "blocked", reason: "Locked" };
  private agents = new Map<string, Dispatcher>();
  private directHosts = new Set<string>();
  private directAgent: Dispatcher | null = null;
  /** Random per-run salt for circuit credentials, so isolation keys aren't stable across runs. */
  private salt = randomBytes(8).toString("hex");

  getMode(): NetMode { return this.mode; }

  setMode(mode: NetMode, directHosts: string[] = []) {
    this.mode = mode;
    for (const a of this.agents.values()) a.close().catch(() => undefined);
    this.agents.clear();
    this.salt = randomBytes(8).toString("hex");
    // Split routing only makes sense next to Tor (or while waiting for it); never while locked.
    const hosts = mode.kind === "tor" || (mode.kind === "blocked" && mode.reason !== "Locked") ? directHosts.map((h) => h.toLowerCase()) : [];
    this.directHosts = new Set(hosts);
    this.directAgent?.close().catch(() => undefined);
    this.directAgent = null;
    setPolicy(mode.kind === "direct" ? { mode: "direct" } : mode.kind === "tor" ? { mode: "tor", ports: [mode.port], directHosts: hosts } : { mode: "blocked", directHosts: hosts });
  }

  /** True when this host bypasses Tor by the user's choice. */
  isDirect(host: string) { return this.directHosts.has(host.toLowerCase()); }

  /** New Tor circuits for everything from now on. */
  newIdentity() { this.setMode(this.mode, [...this.directHosts]); }

  private agent(isolation: string): Dispatcher {
    const m = this.mode;
    const key = m.kind === "tor" ? isolation : "direct";
    let a = this.agents.get(key);
    if (a) return a;
    if (m.kind === "tor") {
      const username = `moodix-${this.salt}-${isolation}`;
      a = new Agent({
        connections: 4,
        keepAliveTimeout: 20_000,
        connect: (opts: { hostname: string; port?: string | number; protocol: string; servername?: string }, cb: (err: Error | null, socket: unknown) => void) => {
          const port = Number(opts.port) || (opts.protocol === "https:" ? 443 : 80);
          socks5Connect({ proxyHost: m.host, proxyPort: m.port, destHost: opts.hostname, destPort: port, username, password: "x", timeoutMs: 60_000 })
            .then((sock) => {
              if (opts.protocol !== "https:") return cb(null, sock);
              const t = tls.connect({ socket: sock, servername: opts.servername || opts.hostname, ALPNProtocols: ["http/1.1"] });
              t.once("secureConnect", () => cb(null, t));
              t.once("error", (e) => cb(e, null));
            })
            .catch((e) => cb(e, null));
        },
      } as ConstructorParameters<typeof Agent>[0]);
    } else {
      a = new Agent({ connections: 4, keepAliveTimeout: 20_000 });
    }
    this.agents.set(key, a);
    return a;
  }

  async request(r: HttpRequest): Promise<HttpResponse> {
    try {
      return await this.requestOnce(r);
    } catch (e) {
      // A slow or refused Tor exit is common; try once more on a fresh circuit (still unique to this key).
      if (this.mode.kind === "tor" && !this.isDirect(new URL(r.url).hostname) && e instanceof HttpError && /Tor couldn't|timed out/i.test(e.message)) {
        return this.requestOnce({ ...r, isolation: `${r.isolation ?? "default"}~retry` });
      }
      throw e;
    }
  }

  private async requestOnce(r: HttpRequest): Promise<HttpResponse> {
    const m = this.mode;
    const u = new URL(r.url);
    const split = this.directHosts.has(u.hostname.toLowerCase());
    if (m.kind === "blocked" && !split) throw new HttpError(m.reason);
    const onion = u.hostname.endsWith(".onion");
    if (onion && m.kind !== "tor") throw new HttpError(".onion addresses need Tor");
    if (u.protocol !== "https:" && !(u.protocol === "http:" && (isLoopback(u.hostname) || onion))) throw new HttpError(`Refusing non-HTTPS request to ${u.hostname}`);
    const res = await fetch(r.url, {
      method: r.method ?? "GET",
      headers: { "user-agent": UA, accept: "application/json, text/plain, */*", "accept-language": "en-US,en;q=0.5", ...r.headers },
      body: r.body,
      redirect: r.redirect ?? "follow",
      dispatcher: split ? (this.directAgent ??= new Agent({ connections: 4, keepAliveTimeout: 20_000 })) : this.agent(r.isolation ?? "default"),
      signal: AbortSignal.timeout(r.timeoutMs ?? (m.kind === "tor" ? 90_000 : 30_000)),
    }).catch((e: Error & { cause?: Error }) => {
      const cause = e.cause?.message ?? e.message;
      throw new HttpError(`${u.hostname}: ${e.name === "TimeoutError" ? "timed out" : cause}`);
    });
    const text = await readCapped(res);
    return {
      status: res.status,
      url: res.url || r.url,
      headers: res.headers as unknown as Headers,
      setCookies: typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [],
      text,
      json<T>() {
        try { return JSON.parse(text) as T; } catch { throw new HttpError(`${u.hostname} sent something that isn't JSON (HTTP ${res.status})`, res.status, text.slice(0, 300)); }
      },
    };
  }

  /** GET/POST JSON with a status check. */
  async json<T>(url: string, opts: Omit<HttpRequest, "url"> & { json?: unknown } = {}): Promise<T> {
    const { json, ...rest } = opts;
    const res = await this.request({
      url, ...rest,
      method: json !== undefined ? "POST" : rest.method,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
      headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...rest.headers },
    });
    if (res.status === 429) throw new HttpError(`${new URL(url).hostname} is rate limiting us; will retry on the next sync`, 429);
    if (res.status >= 400) throw new HttpError(`${new URL(url).hostname} answered HTTP ${res.status}`, res.status, res.text.slice(0, 300));
    return res.json<T>();
  }
}

function isLoopback(h: string) {
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

async function readCapped(res: Awaited<ReturnType<typeof fetch>>): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) { await reader.cancel(); throw new HttpError("Response too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Sleep helper for polite pacing. */
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
