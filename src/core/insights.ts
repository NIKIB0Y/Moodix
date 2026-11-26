import type { CheckIn, HealthDay, ISODate, MetricKey, Trade } from "./types";
import { METRICS, byDate, summarize, value, baselineAt, formatMetric } from "./metrics";
import { MOOD_META, type Readiness } from "./readiness";
import { bestThreshold, byMood, correlations, type JoinedDay } from "./edge";
import { overtradingDays, tiltReport, type TradingDay } from "./trading";
import { addDays } from "./stats";
import { dayName, money, pct, plural, shortDate, signed } from "./format";

export type Scene = "sunrise" | "forest" | "night" | "desk" | "run" | "room" | "sleep";

export interface Insight {
  id: string;
  eyebrow: string;
  title: string;
  detail?: string;
  tone: "good" | "bad" | "neutral";
  scene: Scene;
  /** Higher shows first. */
  weight: number;
  route?: string;
}

interface Ctx {
  asOf: ISODate;
  health: HealthDay[];
  trades: Trade[];
  checkins: CheckIn[];
  joined: JoinedDay[];
  tradingDays: TradingDay[];
  readiness: Map<ISODate, Readiness>;
}

export function buildInsights(c: Ctx): Insight[] {
  const out: Insight[] = [];
  const hmap = byDate(c.health);
  const push = (i: Insight | null | undefined) => i && out.push(i);

  /* Body: metric streaks relative to baseline */
  for (const k of ["hrv", "rhr", "sleepHours", "stress", "bodyBattery"] as MetricKey[]) push(streakInsight(k, c.asOf, hmap));

  /* Body: weekly movement worth flagging */
  const rhr = summarize(c.health, "rhr", c.asOf);
  if (rhr.avg7 !== undefined && rhr.baseline && rhr.avg7 - rhr.baseline.mean >= 3) {
    push({
      id: "rhr-up", eyebrow: "This week", tone: "bad", scene: "room", weight: 70, route: "#/trends/rhr",
      title: `Resting HR is up ${Math.round(rhr.avg7 - rhr.baseline.mean)} bpm`,
      detail: "That often comes before you feel run down. Go easy on size until it settles.",
    });
  }

  /* Sleep last night */
  const last = hmap.get(c.asOf);
  if (last?.sleepHours !== undefined) {
    const good = (last.sleepScore ?? 70) >= 80;
    push({
      id: "sleep-last", eyebrow: "Last night", tone: good ? "good" : last.sleepHours < 6 ? "bad" : "neutral", scene: "sleep", weight: good ? 40 : 55,
      route: "#/trends/sleepHours",
      title: `${formatMetric("sleepHours", last.sleepHours)} of sleep${last.sleepScore ? `, score ${Math.round(last.sleepScore)}` : ""}`,
    });
  }

  /* Trading: best day this month */
  const month = c.asOf.slice(0, 7);
  const monthDays = c.tradingDays.filter((d) => d.date.startsWith(month));
  if (monthDays.length >= 3) {
    const best = monthDays.reduce((a, b) => (b.pnl > a.pnl ? b : a));
    if (best.pnl > 0) {
      const r = c.readiness.get(best.date);
      push({
        id: "best-day", eyebrow: dayName(best.date), tone: "good", scene: "sunrise", weight: 45, route: "#/journal",
        title: "Best trading day this month",
        detail: `${money(best.pnl, { sign: true })} on ${plural(best.trades, "trade")}${r ? `, woke up ${MOOD_META[r.mood].label.toLowerCase()} (${Math.round(r.score)})` : ""}.`,
      });
    }
  }

  if (c.joined.length >= 20) {
    /* Edge by mood */
    const moods = byMood(c.joined).filter((b) => b.n >= 5);
    if (moods.length >= 2) {
      const best = moods.reduce((a, b) => (b.avgPnl > a.avgPnl ? b : a));
      const worst = moods.reduce((a, b) => (b.avgPnl < a.avgPnl ? b : a));
      if (best.avgPnl > 0) push({
        id: "mood-best", eyebrow: "Your edge", tone: "good", scene: "forest", weight: 65, route: "#/edge",
        title: `${MOOD_META[best.mood].label} days are your best`,
        detail: `${money(best.avgPnl, { sign: true })} a day on average, ${pct(best.winRate)} of trades win (${plural(best.n, "day")}).`,
      });
      if (worst.avgPnl < 0 && worst.mood !== best.mood) push({
        id: "mood-worst", eyebrow: "Your leak", tone: "bad", scene: "desk", weight: 75, route: "#/edge",
        title: `${MOOD_META[worst.mood].label} days cost you ${money(-worst.avgPnl)}`,
        detail: `That's the average across ${plural(worst.n, "day")}, at ${worst.tradesPerDay.toFixed(1)} trades a day.`,
      });
    }

    /* Sleep threshold */
    const th = bestThreshold(c.joined, "sleepHours", "Sleep");
    if (th && th.below.avgPnl < 0 && th.above.avgPnl > th.below.avgPnl && th.p < 0.2) push({
      id: "sleep-cut", eyebrow: "Sleep and P&L", tone: "bad", scene: "night", weight: 80, route: "#/edge",
      title: `Under ${formatMetric("sleepHours", th.cut)} of sleep, you lose money`,
      detail: `${money(th.below.avgPnl, { sign: true })} a day below (${th.below.n} days), ${money(th.above.avgPnl, { sign: true })} above (${th.above.n} days).`,
    });

    /* Strongest correlation */
    const cors = correlations(c.joined, c.health).filter((x) => x.feature !== "readiness" && x.p < 0.1);
    if (cors.length) {
      const top = cors.reduce((a, b) => (Math.abs(b.rho) > Math.abs(a.rho) ? b : a));
      push({
        id: "corr-top", eyebrow: "Strongest link", tone: "neutral", scene: "room", weight: 50, route: "#/edge",
        title: `${top.label} tracks your P&L most closely`,
        detail: `${top.rho > 0 ? "Higher" : "Lower"} ${phrase(top.label)} comes with better days (ρ ${signed(top.rho, 2)}, ${top.n} days).`,
      });
    }
  }

  /* Behaviour: tilt and overtrading */
  const tilt = tiltReport(c.trades);
  const sizingUp = tilt.sizeAfterLoss >= 1.2, chasing = tilt.revengeTrades.length >= 5 && tilt.revengePnl < 0;
  if (tilt.samples >= 20 && (sizingUp || chasing)) push({
    id: "tilt", eyebrow: "After a loss", tone: "bad", scene: "desk", weight: 72, route: "#/journal",
    title: sizingUp ? `You size up ${tilt.sizeAfterLoss.toFixed(1)}× after a losing trade` : `Fast, bigger re-entries cost you ${money(-tilt.revengePnl)}`,
    detail: `${plural(tilt.revengeTrades.length, "re-entry", "re-entries")} within 10 minutes of a loss, at 1.3× size or more, netted ${money(tilt.revengePnl, { sign: true })}.`,
  });
  if (c.tradingDays.length >= 20) {
    const ot = overtradingDays(c.tradingDays);
    if (ot.days.length >= 4 && ot.avgPnl < ot.normalAvgPnl && ot.avgPnl < 0) push({
      id: "overtrade", eyebrow: "Overtrading", tone: "bad", scene: "desk", weight: 60, route: "#/journal",
      title: `More than ${ot.threshold} trades a day doesn't pay`,
      detail: `Those ${ot.days.length} days averaged ${money(ot.avgPnl, { sign: true })}, against ${money(ot.normalAvgPnl, { sign: true })} otherwise.`,
    });
  }

  /* Activity: longest run of active days */
  const steps = c.health.filter((d) => d.date >= addDays(c.asOf, -30) && d.steps !== undefined);
  if (steps.length) {
    const top = steps.reduce((a, b) => ((b.steps ?? 0) > (a.steps ?? 0) ? b : a));
    if ((top.steps ?? 0) > 15000) push({
      id: "steps-top", eyebrow: dayName(top.date), tone: "good", scene: "run", weight: 25, route: "#/trends/steps",
      title: `Most active day in a month`, detail: `${formatMetric("steps", top.steps)} steps on ${shortDate(top.date)}.`,
    });
  }

  return out.sort((a, b) => b.weight - a.weight);
}

/** "HRV above baseline for 4 days running" */
function streakInsight(k: MetricKey, asOf: ISODate, map: Map<ISODate, HealthDay>): Insight | null {
  const def = METRICS[k];
  let n = 0, dir = 0;
  for (let i = 0; i < 14; i++) {
    const d = addDays(asOf, -i);
    const v = value(map.get(d), k), b = baselineAt(map, k, d);
    if (v === undefined || !b) break;
    const z = (v - b.mean) / b.sd;
    const s = z > 0.6 ? 1 : z < -0.6 ? -1 : 0;
    if (s === 0 || (dir !== 0 && s !== dir)) break;
    dir = s; n++;
  }
  if (n < 3) return null;
  const good = def.good !== 0 && dir === def.good;
  const word = dir > 0 ? "above" : "below";
  return {
    id: `streak-${k}`, eyebrow: `${n} days running`, tone: def.good === 0 ? "neutral" : good ? "good" : "bad",
    scene: k === "sleepHours" ? "sleep" : good ? "forest" : "room", weight: good ? 35 + n : 58 + n, route: `#/trends/${k}`,
    title: `${def.short} ${word} your baseline`,
    detail: good ? "Your body is ahead of its usual level." : "Recovery is falling behind its usual level.",
  };
}

/** "Resting HR" → "resting HR", "HRV" stays "HRV", "Body Battery" stays a name. */
function phrase(label: string): string {
  if (/^[A-Z]{2}/.test(label) || label.startsWith("Body Battery") || label.startsWith("Moodix")) return label;
  return label[0].toLowerCase() + label.slice(1);
}
