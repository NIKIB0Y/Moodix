import type { CheckIn, HealthDay, Trade } from "./types";
import { readinessSeries } from "./readiness";
import { addDays, clamp, gauss, mulberry32, parseISODate, today } from "./stats";

/*
 * Synthetic, clearly-labelled demo data: 180 days of Garmin-style wellness
 * metrics and a futures/equities journal whose results depend on the body
 * state — so every screen has something real to show before you import.
 */

interface Instrument { sym: string; mult: number; px: number; qty: [number, number] }
const INSTRUMENTS: Instrument[] = [
  { sym: "ES", mult: 50, px: 6120, qty: [1, 3] },
  { sym: "NQ", mult: 20, px: 21800, qty: [1, 2] },
  { sym: "CL", mult: 1000, px: 71, qty: [1, 2] },
  { sym: "GC", mult: 100, px: 2680, qty: [1, 2] },
  { sym: "NVDA", mult: 1, px: 142, qty: [60, 220] },
  { sym: "AAPL", mult: 1, px: 231, qty: [40, 160] },
  { sym: "TSLA", mult: 1, px: 348, qty: [30, 120] },
];

export interface DemoData { health: HealthDay[]; trades: Trade[]; checkins: CheckIn[] }

export function generateDemo(endDate = today(), days = 180, seed = 7): DemoData {
  const rand = mulberry32(seed);
  const N = () => gauss(rand);
  const health: HealthDay[] = [];

  // life events, in days before endDate
  const busy = [[132, 120], [44, 33]]; // two crunch periods
  const ill = [76, 71];
  const travel = [104, 101];

  let fatigue = 0, lastDrink = false;
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(endDate, -i);
    const dow = parseISODate(date).getDay();
    const weekend = dow === 0 || dow === 6;
    const s = busy.some(([a, b]) => i <= a && i >= b) ? 0.8 + rand() * 0.4 : 0.15 * rand();
    const sick = i <= ill[0] && i >= ill[1] ? 1 - Math.abs(i - (ill[0] + ill[1]) / 2) / 4 : 0;
    const away = i <= travel[0] && i >= travel[1] ? 1 : 0;
    const drink = lastDrink;
    lastDrink = (dow === 5 || dow === 6) && rand() < 0.3;

    const run = !sick && (dow === 2 || dow === 4 || dow === 6 || dow === 0) && rand() < 0.75;
    const long = run && dow === 0;
    const intensity = run ? (long ? 95 : 45) + N() * 12 : Math.max(0, 8 + N() * 8);
    fatigue = clamp(0.72 * fatigue + intensity / 140 + N() * 0.08, 0, 1.6);

    const hrv = 63 * (1 - 0.1 * fatigue - 0.09 * s - 0.28 * sick - (drink ? 0.2 : 0) - away * 0.1) + N() * 4;
    const rhr = 50.5 + 2.4 * fatigue + 2.2 * s + 7 * sick + (drink ? 3 : 0) + away * 2 + N() * 1.1;
    const sleepHours = clamp(7.3 + (weekend ? 0.45 : 0) - 0.75 * s - away * 1.9 - sick * 0.3 + (drink ? -0.4 : 0) + N() * 0.55, 3.8, 9.6);
    const deepR = clamp(0.18 + N() * 0.03 - (drink ? 0.04 : 0), 0.08, 0.28);
    const remR = clamp(0.22 + N() * 0.03, 0.12, 0.3);
    const sleepScore = clamp(38 + (sleepHours - 5) * 13 + (deepR - 0.18) * 160 - (drink ? 12 : 0) - sick * 10 + N() * 4.5, 30, 98);
    const stress = clamp(23 + 15 * s + 5 * fatigue + 12 * sick + (drink ? 6 : 0) + away * 8 + N() * 3.5, 9, 72);
    const bodyBattery = clamp(sleepScore * 0.72 + 27 - 9 * fatigue - 9 * s - 18 * sick + N() * 4, 12, 100);
    const steps = Math.max(1200, 6800 + (run ? (long ? 15500 : 8200) : 0) + (weekend ? 1500 : 0) - sick * 4000 + N() * 2100);

    health.push({
      date,
      hrv: round(hrv), rhr: round(rhr),
      sleepHours: round(sleepHours, 2), deepHours: round(sleepHours * deepR, 2), remHours: round(sleepHours * remR, 2),
      lightHours: round(sleepHours * (1 - deepR - remR), 2), awakeHours: round(clamp(0.35 + N() * 0.15 + s * 0.2, 0.05, 1.2), 2),
      sleepScore: round(sleepScore), stress: round(stress), bodyBattery: round(bodyBattery),
      bodyBatteryLow: round(clamp(bodyBattery - 48 - intensity * 0.15 + N() * 7, 5, 60)),
      steps: round(steps), activeKcal: round(steps * 0.038 + (run ? 380 : 0) + N() * 60),
      intensityMin: round(Math.max(0, intensity)), respiration: round(14.4 + sick * 1.6 + N() * 0.4, 1),
      source: "demo",
    });
  }

  const ready = readinessSeries(health);
  const trades: Trade[] = [];
  const checkins: CheckIn[] = [];
  let id = 0;

  for (const h of health) {
    const dow = parseISODate(h.date).getDay();
    const i = Math.round((parseISODate(endDate).getTime() - parseISODate(h.date).getTime()) / 86_400_000);
    if (dow === 0 || dow === 6 || (i <= travel[0] && i >= travel[1]) || rand() < 0.06) continue;
    const r = ready.get(h.date);
    if (!r) continue;

    if (rand() < 0.62) checkins.push({
      date: h.date,
      focus: Math.round(clamp(r.score + N() * 14, 5, 100)),
      calm: Math.round(clamp(r.score - (r.mood === "stressed" ? 18 : 0) + N() * 14, 5, 100)),
    });

    const e = (r.score - 60) / 40;
    const moodAdj = { calm: 0.09, balanced: 0.02, energised: -0.03, stressed: -0.11, low: -0.07 }[r.mood];
    const hot = r.mood === "stressed" || r.mood === "energised";
    let n = Math.round(3 + N() * 1.2 + (r.mood === "energised" ? 2.2 : 0) + (r.mood === "stressed" ? 1.6 : 0) - (r.mood === "low" ? 0.8 : 0));
    n = clamp(n, 1, 11);
    if (i === 0) n = Math.min(n, 2); // today: the session is still young

    let t = 9 * 60 + 35 + rand() * 25;
    let prevLoss = false, prevSize = 1;
    for (let k = 0; k < n; k++) {
      const revenge = prevLoss && hot && rand() < 0.6;
      const size = revenge ? Math.min(2.4, prevSize * (1.45 + rand() * 0.4)) : 1;
      const shortSleep = (h.sleepHours ?? 7) < 6.4 ? 0.09 : 0;
      const p = clamp(0.5 + 0.13 * e + moodAdj - shortSleep - (revenge ? 0.1 : 0), 0.2, 0.8);
      const win = rand() < p;
      const inst = INSTRUMENTS[Math.floor(rand() * INSTRUMENTS.length)];
      const baseQty = inst.qty[0] + Math.floor(rand() * (inst.qty[1] - inst.qty[0] + 1));
      const qty = Math.max(1, Math.round(baseQty * size));
      const riskPerUnit = 120 / baseQty;
      const R = riskPerUnit * qty;
      const gross = win ? R * (1.15 + Math.abs(N()) * 0.7) : -R * (0.8 + Math.abs(N()) * 0.3);
      const fees = inst.mult > 1 ? 4.2 * qty : 0.005 * qty;
      const pnl = round(gross - fees, 2);
      const side = rand() < 0.55 ? "long" : "short";
      const entry = round(inst.px * (1 + N() * 0.015), 2);
      const move = (gross / (qty * inst.mult)) * (side === "long" ? 1 : -1);
      const hold = 4 + rand() * 38;
      const open = clockAt(h.date, t), close = clockAt(h.date, t + hold);
      trades.push({
        id: `demo-${++id}`, openedAt: open, closedAt: close, symbol: inst.sym, side, qty, entry,
        exit: round(entry + move, 2), pnl, fees: round(fees, 2), risk: round(R, 2),
        followedPlan: !(revenge || (hot && rand() < 0.15)), source: "demo",
      });
      prevLoss = !win; prevSize = size;
      t += hold + (prevLoss && hot ? 2 + rand() * 7 : 18 + rand() * 45);
      if (t > 15 * 60 + 45) break;
    }
  }
  return { health, trades, checkins };
}

function clockAt(date: string, minutes: number): string {
  const h = Math.floor(minutes / 60), m = Math.floor(minutes % 60), s = Math.floor((minutes * 60) % 60);
  return `${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function round(v: number, d = 0) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}
