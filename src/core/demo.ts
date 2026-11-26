import type { Account, AccountState, CheckIn, Decision, Flow, GarminActivity, GarminFitness, HealthDay, PnlParts, PositionTrip, Trade, ValuePoint } from "./types";
import { markToMarket } from "./portfolio";
import { readinessSeries } from "./readiness";
import { addDays, clamp, gauss, mulberry32, parseISODate, toISODate, today } from "./stats";
import { tripsToTrades } from "./positions";
import { dailyFromSeries } from "./history";

/*
 * Synthetic, clearly-labelled demo data: 180 days of Garmin-style wellness metrics and a
 * Hyperliquid account traded the way a swing/position trader does (positions held for hours to
 * weeks), whose results depend on the body state on the morning each position was opened, so
 * every screen has something real to show before you connect anything.
 */

interface Market { coin: string; px: number }
const MARKETS: Market[] = [{ coin: "BTC", px: 96_000 }, { coin: "ETH", px: 3_350 }, { coin: "SOL", px: 188 }, { coin: "HYPE", px: 38 }];

export interface DemoData { health: HealthDay[]; trades: Trade[]; checkins: CheckIn[]; trips: PositionTrip[]; activities: GarminActivity[]; fitness: GarminFitness }

export function generateDemo(endDate = today(), days = 180, seed = 7): DemoData {
  const rand = mulberry32(seed);
  const N = () => gauss(rand);
  // A second stream for the newer fields (naps, SpO2, skin temperature, fitness, activities),
  // so the original metrics and the trading history keep their exact values.
  const rand2 = mulberry32(seed + 101);
  const N2 = () => gauss(rand2);
  const health: HealthDay[] = [];
  const activities: GarminActivity[] = [];
  let prevShort = false;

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

    // Training: the runs above, plus strength on some Mondays and Wednesdays and a ride on some Saturdays.
    const sessions: { type: string; name: string; min: number; load: number; km?: number; hr: number; te: number; label: string; hour: number }[] = [];
    if (run) {
      const min = long ? 92 + N2() * 10 : 44 + N2() * 7;
      sessions.push({ type: "running", name: long ? "Long run" : "Easy run", min, load: long ? 205 + N2() * 25 : 88 + N2() * 18, km: min / (long ? 5.7 : 5.4), hr: long ? 146 : 139, te: long ? 3.8 : 2.9, label: long ? "AEROBIC_BASE" : "RECOVERY", hour: weekend ? 9 : 7 });
    }
    if (!sick && (dow === 1 || dow === 3) && rand2() < 0.55) sessions.push({ type: "strength_training", name: "Strength", min: 42 + N2() * 6, load: 38 + N2() * 9, hr: 112, te: 1.9, label: "ANAEROBIC_CAPACITY", hour: 18 });
    if (!sick && !away && dow === 6 && !run && rand2() < 0.5) sessions.push({ type: "road_biking", name: "Saturday ride", min: 105 + N2() * 20, load: 170 + N2() * 30, km: 48 + N2() * 6, hr: 134, te: 3.4, label: "TEMPO", hour: 10 });
    for (const [k, x] of sessions.entries()) {
      const hh = String(x.hour).padStart(2, "0");
      activities.push({
        id: `demo-${date}-${k}`, start: `${date}T${hh}:${String(5 + k * 7).padStart(2, "0")}`, date, type: x.type, name: x.name,
        durationMin: round(x.min, 1), ...(x.km ? { distanceKm: round(x.km, 2) } : {}), kcal: round(x.min * 10.5), avgHr: round(x.hr + N2() * 4), maxHr: round(x.hr + 22 + N2() * 5),
        aerobicTE: round(clamp(x.te + N2() * 0.3, 0, 5), 1), anaerobicTE: round(clamp(0.6 + rand2() * 0.9, 0, 5), 1), load: round(Math.max(10, x.load)), label: x.label,
        bodyBattery: round(-x.min * 0.22), demo: true,
      });
    }
    const nap = (weekend && rand2() < 0.32) || (prevShort && rand2() < 0.4) || rand2() < 0.05 ? round(18 + rand2() * 45) : 0;
    prevShort = sleepHours < 6.4;
    const progress = (days - 1 - i) / Math.max(1, days - 1);

    health.push({
      date,
      napMin: nap,
      sleepNeedH: round(clamp(7.9 + 0.35 * fatigue + (sleepHours < 6.5 ? 0.3 : 0) - nap / 120 + N2() * 0.1, 7, 9.5), 1),
      spo2: round(clamp(95.6 + N2() * 0.7 - sick * 2.6 - away * 1.8 - (drink ? 0.6 : 0), 86, 99)),
      spo2Low: round(clamp(91 + N2() * 1.4 - sick * 4 - away * 3, 78, 97)),
      skinTemp: round(N2() * 0.14 + sick * 1.1 + (drink ? 0.35 : 0) + fatigue * 0.06, 1),
      ...(run ? { vo2max: round(47.1 + progress * 1.9 - sick * 0.4 + N2() * 0.15, 1) } : {}),
      endurance: round(6050 + progress * 420 + fatigue * 25 - sick * 80 + N2() * 12),
      trainingLoad: round(sessions.reduce((s, x) => s + Math.max(10, x.load), 0)),
      trainingMin: round(sessions.reduce((s, x) => s + x.min, 0)),
      hrv: round(hrv), rhr: round(rhr),
      sleepHours: round(sleepHours, 2), deepHours: round(sleepHours * deepR, 2), remHours: round(sleepHours * remR, 2),
      lightHours: round(sleepHours * (1 - deepR - remR), 2), awakeHours: round(clamp(0.35 + N() * 0.15 + s * 0.2, 0.05, 1.2), 2),
      sleepScore: round(sleepScore), stress: round(stress), bodyBattery: round(bodyBattery),
      bodyBatteryLow: round(clamp(bodyBattery - 48 - intensity * 0.15 + N() * 7, 5, 60)),
      steps: round(steps), activeKcal: round(steps * 0.038 + (run ? 380 : 0) + N() * 60),
      intensityMin: round(Math.max(0, intensity)), respiration: round(14.4 + sick * 1.6 + N() * 0.4 + (drink ? 0.3 : 0), 1),
      source: "demo",
    });
  }

  const ready = readinessSeries(health);
  const checkins: CheckIn[] = [];
  const trips: PositionTrip[] = [];
  const now = Math.min(Date.now(), new Date(`${endDate}T20:00:00`).getTime());
  const H = 3_600_000, D = 24 * H;

  for (const h of health) {
    const i = Math.round((parseISODate(endDate).getTime() - parseISODate(h.date).getTime()) / D);
    const r = ready.get(h.date);
    if (!r) continue;
    if (rand() < 0.62) checkins.push({
      date: h.date,
      focus: Math.round(clamp(r.score + N() * 14, 5, 100)),
      calm: Math.round(clamp(r.score - (r.mood === "stressed" ? 18 : 0) + N() * 14, 5, 100)),
    });
    if (i <= travel[0] && i >= travel[1]) continue;

    // Opening a position is a decision made a few times a week; wired or stressed mornings tempt more.
    const pOpen = 0.6 + (r.mood === "energised" ? 0.2 : 0) + (r.mood === "stressed" ? 0.14 : 0) - (r.mood === "low" ? 0.14 : 0);
    if (rand() >= pOpen) continue;
    const openedAt = new Date(`${h.date}T00:00:00`).getTime() + (8 + rand() * 13) * H;
    if (openedAt > now - H) continue;
    if (trips.filter((t) => t.openedAt <= openedAt && (t.closedAt ?? Infinity) > openedAt).length >= 5) continue;

    const kind = rand();
    const hold = kind < 0.22 ? (2 + rand() * 18) * H : kind < 0.85 ? (1 + rand() * 9) * D : (14 + rand() * 36) * D;
    const lastLoss = [...trips].filter((t) => t.closedAt && t.closedAt <= openedAt && t.pnl < 0).sort((x, y) => y.closedAt! - x.closedAt!)[0];
    const hot = r.mood === "stressed" || r.mood === "energised";
    const revenge = !!lastLoss && openedAt - lastLoss.closedAt! < 48 * H && hot && rand() < 0.6;
    const e = (r.score - 60) / 40;
    const moodAdj = { calm: 0.1, balanced: 0.03, energised: -0.04, stressed: -0.12, low: -0.08 }[r.mood];
    const shortSleep = (h.sleepHours ?? 7) < 6.4 ? 0.1 : 0;
    const win = rand() < clamp(0.5 + 0.18 * e + moodAdj - shortSleep - (revenge ? 0.1 : 0), 0.18, 0.82);

    const m = MARKETS[Math.floor(rand() * MARKETS.length)];
    const side = rand() < 0.58 ? "long" : "short";
    const notional = (4_000 + rand() * 8_000) * (revenge ? 1.5 + rand() * 0.4 : 1);
    const R = notional * (0.035 + rand() * 0.02);
    const gross = win ? R * (1.1 + Math.abs(N()) * 0.9) : -R * (0.7 + Math.abs(N()) * 0.4);
    const entry = round(m.px * (1 + N() * 0.06), m.px > 1000 ? 1 : 3);
    const size = round(notional / entry, 4);
    const added = rand() < 0.3, reduced = rand() < 0.35;
    const maxSize = round(size * (added ? 1.5 : 1), 4);
    const exit = round(entry * (1 + (gross / (maxSize * entry)) * (side === "long" ? 1 : -1)), m.px > 1000 ? 1 : 3);
    const closedAt = openedAt + hold;
    const open = closedAt > now;
    const sgn = side === "long" ? 1 : -1;
    const decisions: Decision[] = [{ t: openedAt, kind: "open", size: sgn * size, px: entry }];
    if (added && openedAt + hold * 0.3 < now) decisions.push({ t: openedAt + hold * 0.3, kind: "add", size: sgn * size * 0.5, px: round(entry * (1 + N() * 0.01), 3) });
    if (reduced && openedAt + hold * 0.7 < now) decisions.push({ t: openedAt + hold * 0.7, kind: "reduce", size: -sgn * maxSize * 0.5, px: round((entry + exit) / 2, 3) });
    if (!open) decisions.push({ t: closedAt, kind: "close", size: -sgn * maxSize * (reduced ? 0.5 : 1), px: exit });
    const until = Math.min(closedAt, now);
    const fees = round(notional * 0.00045 * decisions.length, 2);
    const funding = round(-notional * 0.0001 * 3 * ((until - openedAt) / D) * (side === "long" ? 1 : -0.35) + N() * 2, 2);
    const frac = open ? (now - openedAt) / hold : 1;
    const realized = open ? 0 : round(gross, 2);
    const unrealized = open ? round(gross * frac + notional * 0.01 * N(), 2) : undefined;
    trips.push({
      id: `demo:${m.coin}:${Math.round(openedAt)}`, accountId: DEMO_HL_ID, coin: m.coin, side, openedAt, closedAt: open ? undefined : closedAt,
      decisions, maxSize, entry, exit: open ? undefined : exit, realized, fees, funding, unrealized,
      pnl: round(realized - fees + funding + (unrealized ?? 0), 2),
    });
  }
  const trades = tripsToTrades(trips, localIso, "demo");
  const load = (lastDays: number) => health.slice(-lastDays).reduce((s, h) => s + (h.trainingLoad ?? 0), 0);
  const acute = load(7), chronic = load(28) / 4;
  const ratio = chronic > 0 ? acute / chronic : 1;
  const fitness: GarminFitness = {
    date: endDate, demo: true, acuteLoad: round(acute), chronicLoad: round(chronic), ratio: round(ratio, 1),
    status: ratio > 1.5 ? "Overreaching" : ratio > 1.1 ? "Productive" : ratio > 0.8 ? "Maintaining" : "Recovery",
  };
  return { health, trades, checkins, trips, activities, fitness };
}

const localIso = (ms: number) => {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function round(v: number, d = 0) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export const DEMO_HL_ID = "demo-hyperliquid";
export const DEMO_WALLET_ID = "demo-wallet";

/** Wraps the demo journal as a Hyperliquid-style account, plus a passive ETH/USDC wallet. */
export function demoAccounts(d: DemoData, endDate = today(), seed = 11): { accounts: Account[]; states: Record<string, AccountState> } {
  const rand = mulberry32(seed);
  const added = d.health[0]?.date ?? endDate;
  const accounts: Account[] = [
    { id: DEMO_HL_ID, kind: "hyperliquid", label: "Demo perps", addresses: ["0x0000000000000000000000000000000000000d3e"], inEdge: true, addedAt: added, demo: true },
    { id: DEMO_WALLET_ID, kind: "evm", label: "Demo wallet", addresses: ["0x000000000000000000000000000000000000d3e0"], chains: ["ethereum", "base"], inEdge: false, addedAt: added, demo: true },
  ];

  const perps = demoPerps(d, endDate, rand);

  // wallet: ETH on a random walk, USDC flat
  const price = new Map<string, number>(), bal = new Map<string, number>();
  let px = 3050;
  for (let i = 179; i >= 0; i--) {
    const date = addDays(endDate, -i);
    px *= 1 + gauss(rand) * 0.028 + 0.0006;
    price.set(date, round(px, 2));
    if (i === 179) bal.set(date, 3.1);
    if (i === 96) bal.set(date, 4.25); // a deposit: changes value, not P&L
  }
  const mtm = markToMarket(bal, price, addDays(endDate, -179), endDate);
  const usdc = 8000;
  const walletEquity = mtm.equity.map((e) => ({ date: e.date, value: round(e.value + usdc, 2) }));
  const last = price.get(endDate)!;
  const wallet: AccountState = {
    accountId: DEMO_WALLET_ID, syncedAt: new Date().toISOString(), value: round(4.25 * last + usdc, 2), positions: [],
    holdings: [
      { asset: "ETH", chain: "ethereum", amount: 3.1, price: last, value: round(3.1 * last, 2) },
      { asset: "ETH", chain: "base", amount: 1.15, price: last, value: round(1.15 * last, 2) },
      { asset: "USDC", chain: "base", amount: usdc, price: 1, value: usdc },
    ],
    daily: mtm.daily.map((x) => ({ ...x, pnl: round(x.pnl, 2) })), equity: walletEquity, trades: [], snapshots: [],
  };
  return { accounts, states: { [DEMO_HL_ID]: perps, [DEMO_WALLET_ID]: wallet } };
}

/**
 * The demo Hyperliquid account as the tracker would see it: a value/P&L history every 4 hours
 * (cash from closed positions, fees and funding, open positions marked to market, an HLP vault
 * and some spot HYPE), deposits and withdrawals, and the positions themselves.
 */
function demoPerps(d: DemoData, endDate: string, rand: () => number): AccountState {
  const H = 3_600_000, D = 24 * H;
  const now = Math.min(Date.now(), new Date(`${endDate}T20:00:00`).getTime());
  const start = new Date(`${d.health[0]?.date ?? endDate}T06:00:00`).getTime();
  const flows: Flow[] = [
    { t: start, usd: 20_000, kind: "deposit", asset: "USDC", amount: 20_000, detail: "Bridge deposit" },
    { t: now - 96 * D, usd: 5_000, kind: "deposit", asset: "USDC", amount: 5_000, detail: "Bridge deposit" },
    { t: now - 30 * D + 5 * H, usd: -3_000, kind: "withdrawal", asset: "USDC", amount: 3_000, detail: "Withdrawal (fee $1)" },
  ];
  const vaultFrom = now - 120 * D, spotFrom = now - 60 * D;
  // HLP vault: slow, mostly positive daily returns. HYPE: a random walk.
  const vaultEq = new Map<number, number>(), hype = new Map<number, number>();
  let ve = 4_000, px = 31;
  for (let t = start; t <= now + D; t += D) {
    const day = Math.floor(t / D);
    if (t >= vaultFrom) ve *= 1 + 0.0007 + gauss(rand) * 0.003;
    px *= 1 + 0.0012 + gauss(rand) * 0.045;
    vaultEq.set(day, ve); hype.set(day, px);
  }
  const hypeQty = 150;
  const hypeAtBuy = hype.get(Math.floor(spotFrom / D))!;
  const trips = d.trips;
  const valueAt = (t: number) => {
    const day = Math.floor(t / D);
    let cash = flows.filter((f) => f.t <= t).reduce((s, f) => s + f.usd, 0);
    let unreal = 0;
    for (const tr of trips) {
      if (tr.openedAt > t) continue;
      const end = tr.closedAt ?? now;
      const frac = Math.min(1, (t - tr.openedAt) / Math.max(1, end - tr.openedAt));
      cash += tr.funding * frac - tr.fees * (tr.closedAt && t >= tr.closedAt ? 1 : 0.5);
      if (tr.closedAt && t >= tr.closedAt) cash += tr.realized;
      else {
        const final = tr.closedAt ? tr.realized : (tr.unrealized ?? 0);
        unreal += final * frac + Math.sin(frac * Math.PI * 3 + tr.openedAt / D) * Math.abs(final) * 0.25 * (1 - frac);
      }
    }
    let vault = 0, spot = 0;
    if (t >= vaultFrom) { cash -= 4_000; vault = vaultEq.get(day) ?? ve; }
    if (t >= spotFrom) { cash -= hypeQty * hypeAtBuy; spot = hypeQty * (hype.get(day) ?? px); }
    return { perp: cash + unreal, vault, spot, unreal };
  };
  const series: ValuePoint[] = [];
  for (let t = start; t <= now; t += 4 * H) {
    const v = valueAt(t);
    const total = v.perp + v.vault + v.spot;
    const net = flows.filter((f) => f.t <= t).reduce((s, f) => s + f.usd, 0);
    series.push({ t, v: round(total, 2), p: round(total - net, 2) });
  }
  const last = valueAt(now);
  const lastTotal = last.perp + last.vault + last.spot;
  series.push({ t: now, v: round(lastTotal, 2), p: round(lastTotal - flows.reduce((s, f) => s + f.usd, 0), 2) });

  // Hourly realised/fees/funding, and per-day components.
  const parts = new Map<number, PnlParts>();
  const part = (t: number) => { const h = Math.floor(t / H) * H; return parts.get(h) ?? (parts.set(h, [h, 0, 0, 0]), parts.get(h)!); };
  for (const tr of trips) {
    for (const dec of tr.decisions) part(dec.t)[2] += tr.fees / tr.decisions.length;
    if (tr.closedAt) part(tr.closedAt)[1] += tr.realized;
    const end = Math.min(tr.closedAt ?? now, now), days = Math.max(1, Math.round((end - tr.openedAt) / D));
    for (let k = 0; k < days; k++) part(tr.openedAt + ((k + 0.5) / days) * (end - tr.openedAt))[3] += tr.funding / days;
  }
  const comp = new Map<string, { realized: number; fees: number; funding: number; trades: number }>();
  for (const [t, r, f, fu] of parts.values()) {
    const day = toISODate(new Date(t));
    const c = comp.get(day) ?? { realized: 0, fees: 0, funding: 0, trades: 0 };
    c.realized += r; c.fees += f; c.funding += fu;
    comp.set(day, c);
  }
  for (const tr of trips) if (tr.closedAt) { const c = comp.get(toISODate(new Date(tr.closedAt))); if (c) c.trades++; }
  const daily = dailyFromSeries(series).map((x) => {
    const c = comp.get(x.date);
    return { date: x.date, pnl: round(x.pnl, 2), value: x.value, ...(c ? { realized: round(c.realized, 2), fees: round(c.fees, 2), funding: round(c.funding, 2), moves: round(x.pnl - c.realized + c.fees - c.funding, 2), ...(c.trades ? { trades: c.trades } : {}) } : { moves: round(x.pnl, 2) }) };
  });
  const open = trips.filter((t) => t.closedAt === undefined);
  const mark = (t: PositionTrip) => (t.entry ?? 0) + (t.unrealized ?? 0) / (t.maxSize * (t.side === "long" ? 1 : -1));
  const hypeNow = hype.get(Math.floor(now / D)) ?? px;
  return {
    accountId: DEMO_HL_ID, syncedAt: new Date().toISOString(), value: round(lastTotal, 2), unrealized: round(last.unreal + hypeQty * (hypeNow - hypeAtBuy), 2),
    positions: open.map((t) => ({ coin: t.coin, size: t.side === "long" ? t.maxSize : -t.maxSize, entry: t.entry, value: round(t.maxSize * mark(t), 2), unrealized: t.unrealized })),
    holdings: [{ asset: "HYPE", chain: "Hyperliquid spot", amount: hypeQty, price: round(hypeNow, 3), value: round(hypeQty * hypeNow, 2) }],
    vaults: [{ name: "Hyperliquidity Provider (HLP)", address: "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303", equity: round(last.vault, 2), allTimePnl: round(last.vault - 4_000, 2) }],
    split: [{ label: "Perps", value: round(last.perp, 2) }, { label: "Spot", value: round(last.spot, 2) }, { label: "Vaults", value: round(last.vault, 2) }],
    daily, equity: daily.map((x) => ({ date: x.date, value: x.value })), trades: d.trades.map((t) => ({ ...t, accountId: DEMO_HL_ID })), trips, series, flows,
    parts: [...parts.values()].sort((x, y) => x[0] - y[0]), snapshots: [],
    notes: ["Demo data: generated, not a real account."],
  };
}
