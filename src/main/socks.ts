/*
 * Minimal SOCKS5 client (RFC 1928 + RFC 1929 username/password).
 * The destination is always sent as a hostname (ATYP 0x03), so DNS is resolved
 * by Tor, never on this machine. Username/password select a Tor circuit
 * (IsolateSOCKSAuth): different credentials → different circuits.
 */
import { connect as netConnect, type Socket } from "node:net";

export interface SocksOptions {
  proxyHost: string;
  proxyPort: number;
  destHost: string;
  destPort: number;
  username?: string;
  password?: string;
  timeoutMs?: number;
}

const REPLIES: Record<number, string> = {
  1: "general failure", 2: "connection not allowed", 3: "network unreachable", 4: "host unreachable",
  5: "connection refused", 6: "TTL expired (timed out)", 7: "command not supported", 8: "address type not supported",
};

export class SocksError extends Error {}

export function socks5Connect(o: SocksOptions): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const host = Buffer.from(o.destHost, "utf8");
    if (host.length > 255) return reject(new SocksError("Hostname too long"));
    const sock = netConnect({ host: o.proxyHost, port: o.proxyPort });
    let buf = Buffer.alloc(0);
    let stage: "greet" | "auth" | "connect" | "done" = "greet";
    const timer = setTimeout(() => fail(new SocksError(stage === "connect" ? `Tor couldn't reach ${o.destHost} in time` : "Timed out talking to the Tor proxy")), o.timeoutMs ?? 30_000);
    const fail = (e: Error) => {
      clearTimeout(timer);
      sock.removeAllListeners("data");
      sock.destroy();
      reject(e);
    };
    sock.once("error", (e) => fail(new SocksError(`Can't reach the Tor proxy at ${o.proxyHost}:${o.proxyPort}: ${e.message}`)));
    sock.once("connect", () => {
      const methods = o.username !== undefined ? [0x02] : [0x00];
      sock.write(Buffer.from([0x05, methods.length, ...methods]));
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        while (true) {
          if (stage === "greet") {
            if (buf.length < 2) return;
            if (buf[0] !== 0x05) return fail(new SocksError("Not a SOCKS5 proxy"));
            const m = buf[1];
            buf = buf.subarray(2);
            if (m === 0x02) {
              const u = Buffer.from(o.username ?? "", "utf8"), p = Buffer.from(o.password ?? "", "utf8");
              sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
              stage = "auth";
            } else if (m === 0x00) {
              sendConnect();
            } else return fail(new SocksError("Proxy refused our authentication methods"));
          } else if (stage === "auth") {
            if (buf.length < 2) return;
            if (buf[1] !== 0x00) return fail(new SocksError("Proxy rejected the circuit credentials"));
            buf = buf.subarray(2);
            sendConnect();
          } else if (stage === "connect") {
            if (buf.length < 5) return;
            if (buf[0] !== 0x05) return fail(new SocksError("Bad SOCKS reply"));
            if (buf[1] !== 0x00) return fail(new SocksError(`Tor couldn't connect to ${o.destHost}: ${REPLIES[buf[1]] ?? `error ${buf[1]}`}`));
            const atyp = buf[3];
            const len = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? 1 + buf[4] : -1;
            if (len < 0) return fail(new SocksError("Bad address type in SOCKS reply"));
            const total = 4 + len + 2;
            if (buf.length < total) return;
            const rest = buf.subarray(total);
            stage = "done";
            clearTimeout(timer);
            sock.removeAllListeners("data");
            sock.removeAllListeners("error");
            if (rest.length) sock.unshift(rest);
            return resolve(sock);
          } else return;
        }
      } catch (e) {
        fail(e as Error);
      }
    });
    function sendConnect() {
      const port = Buffer.from([(o.destPort >> 8) & 0xff, o.destPort & 0xff]);
      sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]), host, port]));
      stage = "connect";
    }
  });
}

/** Opens a SOCKS greeting to check something is listening and speaks SOCKS5. */
export function probeSocks(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = netConnect({ host, port });
    const done = (ok: boolean) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), timeoutMs);
    s.once("error", () => done(false));
    s.once("connect", () => s.write(Buffer.from([0x05, 0x01, 0x00])));
    s.once("data", (d) => done(d[0] === 0x05));
  });
}
