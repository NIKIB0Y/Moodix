/*
 * Garmin Connect client. Garmin has no public API for individuals, so this
 * follows the same sign-in the Garmin Connect mobile app uses (as implemented
 * by the open-source `garth` library):
 *
 *   1. SSO: GET /sso/embed (cookies) → GET /sso/signin (CSRF) → POST /sso/signin
 *      (→ MFA code if enabled) → HTML containing a service ticket
 *   2. OAuth1: GET oauth-service/oauth/preauthorized?ticket=… (signed with the
 *      app's consumer key) → long-lived OAuth1 token (~1 year)
 *   3. OAuth2: POST oauth-service/oauth/exchange/user/2.0 (signed with the OAuth1
 *      token) → short-lived bearer token, refreshed from OAuth1 when it expires
 *
 * The password is used once and never stored; only the tokens go into the vault.
 */
import type { NetClient, HttpResponse } from "./http";
import { HttpError, pause } from "./http";
import { oauth1Header } from "./oauth1";
import type { GarminSecrets } from "../core/vaultdata";
import type { GarminActivity, GarminFitness, HealthDay, ISODate } from "../core/types";
import { applyTraining, finish, newAccumulator, readActivities, readGarminJSON, readTrainingStatus } from "../importers/garmin";
import { addDays } from "../core/stats";

export interface GarminEndpoints { sso: string; api: string; consumerUrl: string }
export const GARMIN: GarminEndpoints = {
  sso: "https://sso.garmin.com/sso",
  api: "https://connectapi.garmin.com",
  consumerUrl: "https://thegarth.s3.amazonaws.com/oauth_consumer.json",
};
/** Every host the Garmin client talks to (used when Garmin is set to bypass Tor). */
export const GARMIN_HOSTS = [new URL(GARMIN.sso).hostname, new URL(GARMIN.api).hostname, new URL(GARMIN.consumerUrl).hostname];
/** The Connect mobile app's OAuth consumer (public; also published by garth). Refetched if Garmin rotates it. */
const DEFAULT_CONSUMER = { key: "fc3e99d2-118c-44b8-8ae3-03370dde24c0", secret: "E08WAR897WEy2knn7aFBrvegVAf0AFdWBBF" };
/**
 * Garmin's Cloudflare edge answers every Tor exit with error 1009 ("country_banned": Cloudflare
 * files Tor under its own pseudo-country, and Garmin bans it on sso and connectapi alike).
 * A new circuit can't help, so it gets its own message.
 */
export const TOR_BANNED = "Garmin blocks every connection that comes through Tor (Cloudflare error 1009, set by Garmin). A new circuit won't help.";
export function torBanned(body: string): boolean { return /"error_code"\s*:\s*1009\b|country_banned|error code: 1009/.test(body); }

const SSO_UA = "GCM-iOS-5.7.2.1";
const OAUTH_UA = "com.garmin.android.apps.connectmobile";
const ISO = "garmin";

export class GarminError extends Error {
  /** "blocked": Garmin's edge refused the request (often a Tor exit); "credentials", "mfa", "other". */
  constructor(message: string, readonly kind: "blocked" | "credentials" | "mfa" | "other" = "other") { super(message); }
}
export class GarminMfaCancelled extends GarminError {}

class CookieJar {
  private c = new Map<string, string>();
  take(res: HttpResponse) {
    for (const sc of res.setCookies) {
      const [pair, ...attrs] = sc.split(";");
      const i = pair.indexOf("=");
      if (i < 1) continue;
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === "" ;
      if (expired) this.c.delete(name); else this.c.set(name, value);
    }
  }
  header(): string { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
}

const CSRF_RE = /name="_csrf"\s+value="(.+?)"/;
const TITLE_RE = /<title>(.+?)<\/title>/;
const TICKET_RE = /embed\?ticket=([^"]+)"/;

export class GarminClient {
  constructor(private http: NetClient, private ep: GarminEndpoints = GARMIN) {}

  /* ------------------------------------------------------------ sign-in */

  async login(email: string, password: string, askMfa: () => Promise<string>): Promise<GarminSecrets> {
    const jar = new CookieJar();
    const SSO = this.ep.sso, EMBED = `${SSO}/embed`;
    const embedParams = new URLSearchParams({ id: "gauth-widget", embedWidget: "true", gauthHost: SSO });
    const signinParams = new URLSearchParams({
      id: "gauth-widget", embedWidget: "true", gauthHost: EMBED, service: EMBED, source: EMBED,
      redirectAfterAccountLoginUrl: EMBED, redirectAfterAccountCreationUrl: EMBED,
    });
    let referer: string | undefined;
    const sso = async (method: "GET" | "POST", path: string, params: URLSearchParams, form?: Record<string, string>) => {
      let url = `${SSO.replace(/\/sso$/, "")}${path}?${params}`;
      let res: HttpResponse | undefined;
      for (let hop = 0; hop < 6; hop++) {
        res = await this.http.request({
          url, method: hop === 0 ? method : "GET", isolation: ISO, redirect: "manual",
          headers: {
            "user-agent": SSO_UA,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            ...(jar.header() ? { cookie: jar.header() } : {}),
            ...(referer ? { referer } : {}),
            ...(form && hop === 0 ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          },
          body: form && hop === 0 ? new URLSearchParams(form).toString() : undefined,
        });
        jar.take(res);
        const loc = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && loc) { url = new URL(loc, url).toString(); continue; }
        break;
      }
      if (!res) throw new GarminError("No response from Garmin");
      const step = path.includes("verifyMFA") ? "the code check" : method === "POST" ? "the password step" : path.endsWith("/embed") ? "the first page" : "the sign-in page";
      if (res.status === 429) throw new GarminError(`Garmin is rate limiting sign-ins (HTTP 429 at ${step}). Wait a few minutes before trying again.`, "blocked");
      if (res.status === 403) {
        if (torBanned(res.text)) throw new GarminError(TOR_BANNED, "blocked");
        const cf = res.headers.get("cf-mitigated") || /challenge-platform|cf-chl/.test(res.text) ? " by its bot protection" : "";
        throw new GarminError(`Garmin refused the request${cf} (HTTP 403 at ${step}).`, "blocked");
      }
      if (res.status >= 400) throw new GarminError(`Garmin sign-in failed (HTTP ${res.status})`);
      referer = res.url;
      return res;
    };

    await sso("GET", "/sso/embed", embedParams);
    const page = await sso("GET", "/sso/signin", signinParams);
    const csrf = page.text.match(CSRF_RE)?.[1];
    if (!csrf) throw new GarminError("Garmin's sign-in page changed (no CSRF token). Moodix needs an update.");
    let res = await sso("POST", "/sso/signin", signinParams, { username: email, password, embed: "true", _csrf: csrf });
    let title = res.text.match(TITLE_RE)?.[1] ?? "";
    if (/MFA/i.test(title)) {
      const csrf2 = res.text.match(CSRF_RE)?.[1];
      if (!csrf2) throw new GarminError("Garmin asked for a code but sent no form.");
      const code = (await askMfa()).trim();
      if (!code) throw new GarminMfaCancelled("Sign-in cancelled.");
      res = await sso("POST", "/sso/verifyMFA/loginEnterMfaCode", signinParams, { "mfa-code": code, embed: "true", _csrf: csrf2, fromPage: "setupEnterMfaCode" });
      title = res.text.match(TITLE_RE)?.[1] ?? "";
    }
    if (title !== "Success") {
      if (/locked/i.test(res.text)) throw new GarminError("Garmin says the account is locked. Unlock it at connect.garmin.com first.", "credentials");
      throw new GarminError(/MFA/i.test(title) ? "That code didn't work." : "Garmin didn't accept that email and password.", /MFA/i.test(title) ? "mfa" : "credentials");
    }
    const ticket = res.text.match(TICKET_RE)?.[1];
    if (!ticket) throw new GarminError("Signed in, but Garmin sent no ticket.");

    let consumer = DEFAULT_CONSUMER;
    let oauth1: GarminSecrets["oauth1"];
    try {
      oauth1 = await this.preauthorize(ticket, consumer);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 401) throw e;
      consumer = await this.fetchConsumer();
      oauth1 = await this.preauthorize(ticket, consumer);
    }
    const oauth2 = await this.exchange(oauth1, consumer);
    return { oauth1, oauth2, consumer: consumer === DEFAULT_CONSUMER ? undefined : consumer };
  }

  private async fetchConsumer() {
    const c = await this.http.json<{ consumer_key: string; consumer_secret: string }>(this.ep.consumerUrl, { isolation: ISO });
    return { key: c.consumer_key, secret: c.consumer_secret };
  }

  private async preauthorize(ticket: string, consumer: { key: string; secret: string }): Promise<GarminSecrets["oauth1"]> {
    const url = `${this.ep.api}/oauth-service/oauth/preauthorized?${new URLSearchParams({ ticket, "login-url": `${this.ep.sso}/embed`, "accepts-mfa-tokens": "true" })}`;
    const res = await this.http.request({
      url, isolation: ISO,
      headers: { "user-agent": OAUTH_UA, authorization: oauth1Header({ method: "GET", url, consumerKey: consumer.key, consumerSecret: consumer.secret }) },
    });
    if (res.status >= 400) throw new HttpError(`Garmin OAuth1 failed (HTTP ${res.status})`, res.status);
    const q = new URLSearchParams(res.text);
    const token = q.get("oauth_token"), secret = q.get("oauth_token_secret");
    if (!token || !secret) throw new GarminError("Garmin sent no OAuth token.");
    return { token, secret, mfaToken: q.get("mfa_token") ?? undefined };
  }

  private async exchange(oauth1: GarminSecrets["oauth1"], consumer: { key: string; secret: string }): Promise<GarminSecrets["oauth2"]> {
    const url = `${this.ep.api}/oauth-service/oauth/exchange/user/2.0`;
    const body: Record<string, string> = oauth1.mfaToken ? { mfa_token: oauth1.mfaToken } : {};
    const res = await this.http.request({
      url, method: "POST", isolation: ISO,
      headers: {
        "user-agent": OAUTH_UA, "content-type": "application/x-www-form-urlencoded",
        authorization: oauth1Header({ method: "POST", url, consumerKey: consumer.key, consumerSecret: consumer.secret, token: oauth1.token, tokenSecret: oauth1.secret, bodyParams: body }),
      },
      body: new URLSearchParams(body).toString(),
    });
    if (res.status === 401) throw new GarminError("Garmin signed you out. Connect Garmin again.");
    if (res.status >= 400) throw new GarminError(`Garmin token exchange failed (HTTP ${res.status})`);
    const t = res.json<{ access_token: string; refresh_token?: string; expires_in: number; refresh_token_expires_in?: number }>();
    const now = Math.floor(Date.now() / 1000);
    return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: now + (t.expires_in ?? 3600), refresh_token_expires_at: t.refresh_token_expires_in ? now + t.refresh_token_expires_in : undefined };
  }

  /** Returns secrets with a valid bearer token (re-exchanging the OAuth1 token if needed). */
  async ensureFresh(s: GarminSecrets): Promise<GarminSecrets> {
    if (s.oauth2.expires_at - 120 > Date.now() / 1000) return s;
    const oauth2 = await this.exchange(s.oauth1, s.consumer ?? DEFAULT_CONSUMER);
    return { ...s, oauth2 };
  }

  /* ------------------------------------------------------------ API */

  async api<T = unknown>(s: GarminSecrets, path: string): Promise<T | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.http.request({
        url: `${this.ep.api}${path}`, isolation: ISO,
        headers: { "user-agent": SSO_UA, authorization: `Bearer ${s.oauth2.access_token}`, "di-backend": new URL(this.ep.api).host },
      });
      if (res.status === 204 || (res.status === 200 && !res.text.trim())) return null;
      if (res.status === 404) return null;
      if (res.status === 429 && attempt === 0) { await pause(20_000); continue; }
      if (res.status === 401) throw new GarminError("Garmin signed you out. Connect Garmin again.");
      if (res.status === 403 && torBanned(res.text)) throw new GarminError(TOR_BANNED, "blocked");
      if (res.status >= 400) throw new HttpError(`Garmin API ${path.split("?")[0]} → HTTP ${res.status}`, res.status);
      return res.json<T>();
    }
    throw new GarminError("Garmin is rate limiting us. The next sync will continue.");
  }

  async displayName(s: GarminSecrets): Promise<string> {
    const p = await this.api<{ displayName?: string }>(s, "/userprofile-service/socialProfile");
    if (!p?.displayName) throw new GarminError("Couldn't read your Garmin profile.");
    return p.displayName;
  }
}

export interface GarminSyncResult {
  days: HealthDay[]; secrets: GarminSecrets; displayName: string; failed: number;
  /** The last day whose per-day requests are done (for resuming an interrupted backfill). */
  doneThrough?: ISODate;
  /** Activities in [from, to]; undefined if the activity list couldn't be read. */
  activities?: GarminActivity[];
  fitness?: GarminFitness;
}

/** Splits [from, to] into ranges of at most `days` days. */
export function chunks(from: ISODate, to: ISODate, days: number): [ISODate, ISODate][] {
  const out: [ISODate, ISODate][] = [];
  for (let a = from; a <= to; a = addDays(a, days)) {
    const b = addDays(a, days - 1);
    out.push([a, b < to ? b : to]);
  }
  return out;
}

/**
 * Pulls daily summary, sleep (with naps, sleep need, SpO2 and skin temperature), HRV and
 * training readiness for each day in [from, to], then once per sync: the activity list,
 * VO2 max, endurance score and the current training status.
 * Requests are spaced 0.7–1.3 s apart (like a person scrolling the app, not a scraper);
 * incremental syncs only refresh the last 3 days, so a normal sync is under 20 requests.
 */
export async function syncGarmin(g: GarminClient, secrets: GarminSecrets, from: ISODate, to: ISODate, displayName: string | undefined,
  onProgress: (done: number, total: number) => void, gapMs = 700,
  /** Called every few days with everything fetched so far, so progress survives a lock or quit. */
  onChunk?: (partial: GarminSyncResult) => void): Promise<GarminSyncResult> {
  let s = await g.ensureFresh(secrets);
  const name = displayName ?? (await g.displayName(s));
  const acc = newAccumulator();
  const dates: ISODate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  let failed = 0;
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    if (i % 20 === 0) s = await g.ensureFresh(s);
    const paths = [
      `/usersummary-service/usersummary/daily/${encodeURIComponent(name)}?calendarDate=${d}`,
      `/wellness-service/wellness/dailySleepData/${encodeURIComponent(name)}?date=${d}&nonSleepBufferMinutes=60`,
      `/hrv-service/hrv/${d}`,
      `/metrics-service/metrics/trainingreadiness/${d}`,
    ];
    for (const p of paths) {
      try {
        const json = await g.api(s, p);
        if (json) readGarminJSON(json, acc, "garmin-sync");
      } catch (e) {
        if (e instanceof GarminError) throw e;
        failed++;
      }
      if (gapMs) await pause(gapMs + Math.floor(Math.random() * gapMs * 0.85));
    }
    onProgress(i + 1, dates.length);
    if (onChunk && (i + 1) % 5 === 0 && i + 1 < dates.length) onChunk({ days: finish(acc), secrets: s, displayName: name, failed, doneThrough: d });
  }

  // Once per sync. Devices without a feature answer with nothing or an error; neither counts as a failure.
  const wait = () => (gapMs ? pause(gapMs + Math.floor(Math.random() * gapMs * 0.85)) : Promise.resolve());
  const optional = async <T>(path: string): Promise<T | null | undefined> => {
    try { return await g.api<T>(s, path); }
    catch (e) { if (e instanceof GarminError) throw e; return undefined; }
    finally { await wait(); }
  };
  s = await g.ensureFresh(s);
  // Paged until an empty page (Garmin may serve fewer than asked per page).
  let byId: Map<string, GarminActivity> | undefined = new Map();
  for (let start = 0, pages = 0; pages < 30; pages++) {
    const q = new URLSearchParams({ startDate: from, endDate: to, start: String(start), limit: "100" });
    const page = await optional<unknown[]>(`/activitylist-service/activities/search/activities?${q}`);
    if (page === undefined) { byId = undefined; break; }
    const list = Array.isArray(page) ? page : [];
    if (!list.length) break;
    for (const a of readActivities(list)) byId.set(a.id, a);
    start += list.length;
  }
  const activities = byId && [...byId.values()];
  if (activities) applyTraining(acc, activities, from, to);
  for (const [a, b] of chunks(from, to, 90)) {
    const vo2 = await optional(`/metrics-service/metrics/maxmet/daily/${a}/${b}`);
    if (vo2) readGarminJSON(vo2, acc, "garmin-sync");
  }
  for (const [a, b] of chunks(from, to, 28)) {
    const q = (aggregation: string) => new URLSearchParams({ startDate: a, endDate: b, aggregation });
    // Daily values where Garmin offers them, weekly averages otherwise.
    let es = await optional(`/metrics-service/metrics/endurancescore/stats?${q("daily")}`);
    if (es === undefined) es = await optional(`/metrics-service/metrics/endurancescore/stats?${q("weekly")}`);
    if (es) readGarminJSON(es, acc, "garmin-sync");
  }
  const ts = await optional(`/metrics-service/metrics/trainingstatus/aggregated/${to}`);
  const fitness = ts ? readTrainingStatus(ts, to) : undefined;
  return { days: finish(acc), secrets: s, displayName: name, failed, doneThrough: to, activities, fitness };
}

/** New activities replace the stored ones in the synced range (so deleted ones go too); older ones stay. */
export function mergeActivities(stored: GarminActivity[], fresh: GarminActivity[] | undefined, from: ISODate, to: ISODate): GarminActivity[] {
  if (!fresh) return stored;
  const ids = new Set(fresh.map((a) => a.id));
  const kept = stored.filter((a) => !ids.has(a.id) && (a.demo || a.date < from || a.date > to));
  return [...kept, ...fresh].sort((a, b) => a.start.localeCompare(b.start));
}
