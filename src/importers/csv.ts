import type { HealthDay } from "../core/types";

/* ---------- CSV parsing ---------- */

export function detectDelimiter(text: string): string {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const counts = [",", ";", "\t", "|"].map((d) => [d, countOutsideQuotes(head, d)] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

function countOutsideQuotes(s: string, ch: string) {
  let n = 0, q = false;
  for (const c of s) {
    if (c === '"') q = !q;
    else if (c === ch && !q) n++;
  }
  return n;
}

/** RFC 4180-ish parser: quoted fields, escaped quotes, CRLF, BOM. */
export function parseCSV(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((f) => f.trim()));
}

/* ---------- values ---------- */

/**
 * Parses "1,234.56", "1.234,56", "$-12.40", "(45.10)", "−3,5", "12 %".
 * Returns undefined for empty or "--" cells.
 */
export function parseNumber(raw: string | undefined): number | undefined {
  if (raw == null) return undefined;
  let s = raw.trim().replace(/[−–]/g, "-");
  if (!s || /^(-+|n\/?a|null|none)$/i.test(s)) return undefined;
  let neg = false;
  s = s.replace(/[^\d.,\-+eE()]/g, "");
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  s = s.replace(/^\+/, "");
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    // the later separator is the decimal one
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    // "1,234" / "1,234,567" are thousands; "3,5" / "12,50" are decimal commas
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, ""); // "1.234.567"
  const v = Number(s);
  if (!Number.isFinite(v)) return undefined;
  return neg ? -v : v;
}

/** "7h 32min", "7h32m", "7:32", "452" (minutes, if > 24), "7.5" → hours */
export function parseDurationHours(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toLowerCase();
  const hm = s.match(/(\d+(?:[.,]\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*m)?/);
  if (hm) return parseFloat(hm[1].replace(",", ".")) + (hm[2] ? +hm[2] / 60 : 0);
  const mOnly = s.match(/^(\d+)\s*m(in)?/);
  if (mOnly) return +mOnly[1] / 60;
  const colon = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (colon) return +colon[1] + +colon[2] / 60 + (colon[3] ? +colon[3] / 3600 : 0);
  const n = parseNumber(s);
  if (n === undefined) return undefined;
  return n > 24 ? n / 60 : n;
}

export type DateOrder = "ymd" | "mdy" | "dmy";

/** Decides MM/DD vs DD/MM for a whole column by looking for parts > 12. */
export function detectDateOrder(samples: string[]): DateOrder {
  let firstBig = false, secondBig = false, dots = false;
  for (const s of samples) {
    const m = s.trim().match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
    if (!m) continue;
    if (s.includes(".")) dots = true;
    if (+m[1] > 12) firstBig = true;
    if (+m[2] > 12) secondBig = true;
  }
  if (firstBig && !secondBig) return "dmy";
  if (secondBig && !firstBig) return "mdy";
  return dots ? "dmy" : "mdy";
}

/** Returns a local ISO datetime "YYYY-MM-DDTHH:MM:SS", or undefined. */
export function parseDateTime(raw: string | undefined, order: DateOrder = "mdy"): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  let y: number, mo: number, d: number, rest = "";
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(.*)$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4]; }
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(.*)$/))) {
    const a = +m[1], b = +m[2];
    y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    [mo, d] = order === "dmy" ? [b, a] : [a, b];
    rest = m[4];
  } else if (/^\d{10,13}$/.test(s)) {
    const t = new Date(s.length === 13 ? +s : +s * 1000);
    return localIso(t);
  } else {
    const t = new Date(s);
    return Number.isNaN(t.getTime()) ? undefined : localIso(t);
  }
  if (mo < 1 || mo > 12 || d < 1 || new Date(y, mo - 1, d).getDate() !== d) return undefined;
  let hh = 0, mm = 0, ss = 0;
  const tm = rest.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (tm) {
    hh = +tm[1]; mm = +tm[2]; ss = tm[3] ? +tm[3] : 0;
    if (tm[4]) { const pm = tm[4].toLowerCase() === "pm"; if (pm && hh < 12) hh += 12; if (!pm && hh === 12) hh = 0; }
  }
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}T${p(hh)}:${p(mm)}:${p(ss)}`;
}

function localIso(t: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9&]/g, "");

/* ---------- health CSV (Garmin Connect report exports and hand-made sheets) ---------- */

type HealthField = "date" | "hrv" | "rhr" | "sleepScore" | "sleepHours" | "stress" | "bodyBattery" | "steps" | "activeKcal" | "respiration";
const HEALTH_SYNONYMS: Record<HealthField, string[]> = {
  date: ["date", "calendardate", "day", "datum"],
  hrv: ["hrv", "overnighthrv", "hrvms", "lastnightavg", "hrvstatus", "heartratevariability"],
  rhr: ["restingheartrate", "restinghr", "rhr", "resting"],
  sleepScore: ["sleepscore", "score", "overallscore", "quality"],
  sleepHours: ["duration", "sleepduration", "totalsleep", "sleeptime", "sleephours", "sleep", "asleep"],
  stress: ["stress", "averagestress", "avgstress", "stresslevel", "stresslevelvalue"],
  bodyBattery: ["bodybattery", "bodybatteryhigh", "bodybatterycharged", "bb"],
  steps: ["steps", "totalsteps", "actual"],
  activeKcal: ["activecalories", "activekcal", "activekilocalories"],
  respiration: ["respiration", "avgrespiration", "breathing"],
};

export function rowsToHealth(rows: string[][]): HealthDay[] {
  if (rows.length < 2) return [];
  const h = rows[0].map(norm);
  const map: Partial<Record<HealthField, number>> = {};
  const used = new Set<number>();
  for (const f of Object.keys(HEALTH_SYNONYMS) as HealthField[]) {
    for (const syn of HEALTH_SYNONYMS[f]) {
      const i = h.findIndex((x, idx) => !used.has(idx) && (x === syn || (syn.length > 5 && x.startsWith(syn))));
      if (i >= 0) { map[f] = i; used.add(i); break; }
    }
  }
  if (map.date === undefined) return [];
  const body = rows.slice(1);
  const order = detectDateOrder(body.map((r) => r[map.date!] ?? ""));
  const out: HealthDay[] = [];
  for (const r of body) {
    const dt = parseDateTime(r[map.date], order);
    if (!dt) continue;
    const num = (f: HealthField) => (map[f] !== undefined ? parseNumber(r[map[f]!]) : undefined);
    const day: HealthDay = { date: dt.slice(0, 10), source: "csv" };
    const hrv = num("hrv"); if (hrv !== undefined && hrv > 5 && hrv < 300) day.hrv = hrv;
    const rhr = num("rhr"); if (rhr !== undefined && rhr > 25 && rhr < 130) day.rhr = rhr;
    const sc = num("sleepScore"); if (sc !== undefined && sc >= 0 && sc <= 100) day.sleepScore = sc;
    if (map.sleepHours !== undefined) { const sh = parseDurationHours(r[map.sleepHours]); if (sh !== undefined && sh > 0 && sh < 16) day.sleepHours = sh; }
    const st = num("stress"); if (st !== undefined && st >= 0 && st <= 100) day.stress = st;
    const bb = num("bodyBattery"); if (bb !== undefined && bb >= 0 && bb <= 100) day.bodyBattery = bb;
    const steps = num("steps"); if (steps !== undefined && steps >= 0) day.steps = steps;
    const kc = num("activeKcal"); if (kc !== undefined) day.activeKcal = kc;
    const rs = num("respiration"); if (rs !== undefined && rs > 4 && rs < 40) day.respiration = rs;
    if (Object.keys(day).length > 2) out.push(day);
  }
  return out;
}
