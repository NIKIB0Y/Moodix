import type { CheckIn, HealthDay, ISODate, MetricKey, Trade } from "./types";
import { METRICS, byDate, summarize, value, baselineAt, formatMetric } from "./metrics";
import { MOOD_META, bodySignals, type Readiness } from "./readiness";
import { bestThreshold, byMood, correlations, type JoinedDay } from "./edge";
import { tiltReport, type TradingDay } from "./trading";
import { addDays, isNum, mean, welchP } from "./stats";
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
  for (const k of ["hrv", "rhr", "sleepHours", "stress", "bodyBattery", "skinTemp", "respiration"] as MetricKey[]) push(streakInsight(k, c.asOf, hmap));

  /* Body: overnight strain signals this morning, and how positions opened on such mornings went */
  const sig = bodySignals(c.asOf, hmap);
  if (sig.length) {
    const flagged = c.joined.filter((j) => bodySignals(j.date, hmap).length > 0);
    const rest = c.joined.filter((j) => !flagged.includes(j));
    const hist = flagged.length >= 5 && rest.length >= 10
      ? ` Positions you opened on mornings like this averaged ${money(mean(flagged.map((j) => j.trading.pnl)), { sign: true })}, against ${money(mean(rest.map((j) => j.trading.pnl)), { sign: true })} otherwise.` : "";
    const list = sig.map((s) => s.text);
    const text = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
    push({
      id: "strain", eyebrow: "This morning", tone: "bad", scene: "room", weight: 86 + sig.length * 3, route: `#/trends/${sig[0].key}`,
      title: sig.length > 1 ? "Signs of strain overnight" : sig[0].key === "skinTemp" ? "Skin temperature is up overnight" : sig[0].key === "spo2" ? "Blood oxygen was low overnight" : "Breathing was fast overnight",
      detail: `${text[0].toUpperCase()}${text.slice(1)}. Often an early sign of illness, alcohol or overreaching.${hist}`,
    });
  }

  /* Fitness: VO2 max over three months (carried forward between Garmin's updates) */
  const vNow = value(hmap.get(c.asOf), "vo2max");
  let vThen: number | undefined;
  for (let i = 90; i >= 60 && vThen === undefined; i--) vThen = value(hmap.get(addDays(c.asOf, -i)), "vo2max");
  if (vNow !== undefined && vThen !== undefined && Math.abs(vNow - vThen) >= 1) push({
    id: "vo2", eyebrow: "Fitness", tone: vNow > vThen ? "good" : "neutral", scene: "run", weight: vNow > vThen ? 42 : 48, route: "#/trends/vo2max",
    title: `VO2 max ${vNow > vThen ? "up" : "down"} ${Math.abs(vNow - vThen).toFixed(1)} in three months`,
    detail: vNow > vThen ? `Now ${vNow.toFixed(1)}. Aerobic fitness also helps you recover from stress and short nights.` : `Now ${vNow.toFixed(1)}. It follows training volume; a few weeks of steady aerobic work usually brings it back.`,
  });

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

  /* Positions: best one opened in the last 30 days */
  const recent = c.tradingDays.filter((d) => d.date >= addDays(c.asOf, -30) && d.position);
  if (recent.length >= 3) {
    const best = recent.reduce((a, b) => (b.pnl > a.pnl ? b : a));
    if (best.pnl > 0 && best.position) {
      const r = c.readiness.get(best.date);
      push({
        id: "best-position", eyebrow: dayName(best.date), tone: "good", scene: "sunrise", weight: 45, route: "#/portfolio",
        title: `Best recent position: ${best.position.coin} ${best.position.side}`,
        detail: `${money(best.pnl, { sign: true })}, held ${best.position.heldDays < 1 ? `${Math.round(best.position.heldDays * 24)} h` : `${best.position.heldDays.toFixed(1)} days`}${r ? `. You opened it on a ${MOOD_META[r.mood].label.toLowerCase()} morning (${Math.round(r.score)})` : ""}.`,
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
        title: `Positions opened on ${MOOD_META[best.mood].label.toLowerCase()} mornings do best`,
        detail: `${money(best.avgPnl, { sign: true })} per position on average, ${pct(best.winRate)} won (${plural(best.n, "position")}).`,
      });
      if (worst.avgPnl < 0 && worst.mood !== best.mood) push({
        id: "mood-worst", eyebrow: "Your leak", tone: "bad", scene: "desk", weight: 75, route: "#/edge",
        title: `Positions opened on ${MOOD_META[worst.mood].label.toLowerCase()} mornings lose ${money(-worst.avgPnl)}`,
        detail: `That's the average across ${plural(worst.n, "position")}, ${pct(worst.winRate)} of them won.`,
      });
    }

    /* Sleep threshold */
    const th = bestThreshold(c.joined, "sleepHours", "Sleep");
    if (th && th.below.avgPnl < 0 && th.above.avgPnl > th.below.avgPnl && th.p < 0.2) push({
      id: "sleep-cut", eyebrow: "Sleep and decisions", tone: "bad", scene: "night", weight: 80, route: "#/edge",
      title: `Positions opened after under ${formatMetric("sleepHours", th.cut)} of sleep lose money`,
      detail: `${money(th.below.avgPnl, { sign: true })} per position after less sleep (${th.below.n}), ${money(th.above.avgPnl, { sign: true })} after more (${th.above.n}).`,
    });

    /* Training the day before you open */
    const prevLoad = (j: JoinedDay) => value(hmap.get(addDays(j.date, -1)), "trainingLoad");
    const known = c.joined.map((j) => ({ j, l: prevLoad(j) })).filter((x): x is { j: JoinedDay; l: number } => isNum(x.l));
    const loads = known.map((x) => x.l).filter((l) => l > 0).sort((a, b) => a - b);
    if (known.length >= 20 && loads.length >= 8) {
      const cut = loads[Math.floor(loads.length * 0.6)];
      const hard = known.filter((x) => x.l >= cut).map((x) => x.j.trading.pnl), restDays = known.filter((x) => x.l === 0).map((x) => x.j.trading.pnl);
      if (hard.length >= 6 && restDays.length >= 6 && welchP(hard, restDays) < 0.2) {
        const better = mean(hard) > mean(restDays);
        push({
          id: "train-before", eyebrow: "Training and decisions", tone: better ? "good" : "bad", scene: "run", weight: 62, route: "#/trends/trainingLoad",
          title: `Positions opened the day after hard training do ${better ? "better" : "worse"}`,
          detail: `${money(mean(hard), { sign: true })} per position after a training load of ${Math.round(cut)} or more (${hard.length}), ${money(mean(restDays), { sign: true })} after rest days (${restDays.length}).`,
        });
      }
    }

    /* Strongest correlation */
    const cors = correlations(c.joined, c.health).filter((x) => x.feature !== "readiness" && x.p < 0.1);
    if (cors.length) {
      const top = cors.reduce((a, b) => (Math.abs(b.rho) > Math.abs(a.rho) ? b : a));
      push({
        id: "corr-top", eyebrow: "Strongest link", tone: "neutral", scene: "room", weight: 50, route: "#/edge",
        title: `${top.label} tracks your results most closely`,
        detail: `${top.rho > 0 ? "Higher" : "Lower"} ${phrase(top.label)}${/day before/.test(top.label) ? "" : " on the morning you open"} comes with better positions (ρ ${signed(top.rho, 2)}, ${top.n} positions).`,
      });
    }
  }

  /* Behaviour: tilt and overtrading */
  const tilt = tiltReport(c.trades);
  const sizingUp = tilt.sizeAfterLoss >= 1.2, chasing = tilt.revengeTrades.length >= 5 && tilt.revengePnl < 0;
  if (tilt.samples >= 12 && (sizingUp || chasing)) push({
    id: "tilt", eyebrow: "After a loss", tone: "bad", scene: "desk", weight: 72, route: "#/portfolio",
    title: sizingUp ? `You size up ${tilt.sizeAfterLoss.toFixed(1)}× after a losing position` : `Quick, bigger re-entries cost you ${money(-tilt.revengePnl)}`,
    detail: `${plural(tilt.revengeTrades.length, "position")} opened within 48 h of a losing close, at 1.3× your usual size or more, netted ${money(tilt.revengePnl, { sign: true })}.`,
  });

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
