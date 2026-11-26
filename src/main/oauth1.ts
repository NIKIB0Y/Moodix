/* OAuth 1.0a request signing (RFC 5849), HMAC-SHA1. */
import { createHmac, randomBytes } from "node:crypto";

export const pct = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export interface OAuth1Input {
  method: "GET" | "POST";
  url: string;
  consumerKey: string;
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  /** Form-encoded body parameters (they are part of the signature). */
  bodyParams?: Record<string, string>;
  /** For tests: fixed nonce and timestamp. */
  nonce?: string;
  timestamp?: string;
}

export function oauth1Header(o: OAuth1Input): string {
  const u = new URL(o.url);
  const oauth: Record<string, string> = {
    oauth_consumer_key: o.consumerKey,
    oauth_nonce: o.nonce ?? randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: o.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_version: "1.0",
  };
  if (o.token) oauth.oauth_token = o.token;
  const params: [string, string][] = [];
  u.searchParams.forEach((v, k) => params.push([k, v]));
  for (const [k, v] of Object.entries(o.bodyParams ?? {})) params.push([k, v]);
  for (const [k, v] of Object.entries(oauth)) params.push([k, v]);
  const norm = params.map(([k, v]) => [pct(k), pct(v)] as const).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const paramStr = norm.map(([k, v]) => `${k}=${v}`).join("&");
  const baseUrl = `${u.protocol}//${u.host}${u.pathname}`;
  const base = [o.method.toUpperCase(), pct(baseUrl), pct(paramStr)].join("&");
  const key = `${pct(o.consumerSecret)}&${pct(o.tokenSecret ?? "")}`;
  const sig = createHmac("sha1", key).update(base).digest("base64");
  const header = { ...oauth, oauth_signature: sig };
  return "OAuth " + Object.entries(header).map(([k, v]) => `${pct(k)}="${pct(v)}"`).join(", ");
}
