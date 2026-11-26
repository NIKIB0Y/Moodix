/** Calendar day in local time, "YYYY-MM-DD". */
export type ISODate = string;

export type HealthSource = "garmin-export" | "garmin-sync" | "csv" | "demo";
export type TradeSource = "csv" | "manual" | "demo";

/** One day of wellness data, normalised from whatever Garmin source it came from. */
export interface HealthDay {
  date: ISODate;
  /** Overnight average heart-rate variability, ms. */
  hrv?: number;
  /** Resting heart rate, bpm. */
  rhr?: number;
  /** Garmin sleep score, 0–100. */
  sleepScore?: number;
  /** Total sleep (deep + light + REM), hours. */
  sleepHours?: number;
  deepHours?: number;
  remHours?: number;
  lightHours?: number;
  awakeHours?: number;
  /** All-day average stress, 0–100. */
  stress?: number;
  /** Highest (morning) Body Battery, 0–100. */
  bodyBattery?: number;
  /** Lowest Body Battery of the day, 0–100. */
  bodyBatteryLow?: number;
  steps?: number;
  activeKcal?: number;
  /** Moderate + 2 × vigorous intensity minutes. */
  intensityMin?: number;
  /** Garmin's own training readiness score, if the device reports one. */
  garminReadiness?: number;
  respiration?: number;
  source: HealthSource;
}

export type Side = "long" | "short";

export interface Trade {
  id: string;
  /** ISO datetime of entry (local time, no zone needed). */
  openedAt: string;
  closedAt?: string;
  symbol: string;
  side: Side;
  qty: number;
  entry?: number;
  exit?: number;
  /** Net realised P&L after fees, account currency. */
  pnl: number;
  fees?: number;
  /** Planned risk in currency, for R-multiples. */
  risk?: number;
  followedPlan?: boolean;
  note?: string;
  source: TradeSource;
}

/** Pre-market self check-in. */
export interface CheckIn {
  date: ISODate;
  /** 0–100 */
  focus: number;
  /** 0–100 */
  calm: number;
  note?: string;
}

export type Mood = "calm" | "balanced" | "energised" | "stressed" | "low";

export interface Guardrails {
  /** Normal maximum daily loss, account currency. */
  dailyLossLimit: number;
  /** Shrink the daily loss limit with readiness. */
  scaleWithReadiness: boolean;
  /** Stop for the day after this many consecutive losses (0 = off). */
  maxConsecutiveLosses: number;
  /** Max trades on Stressed or Low days (0 = off). */
  maxTradesOnRedDays: number;
  /** Warn when last night's sleep was shorter than this (0 = off). */
  minSleepHours: number;
}

export interface Settings {
  currency: string;
  theme: "system" | "light" | "dark";
  guardrails: Guardrails;
  /** Set once the user has passed onboarding. */
  onboarded: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  currency: "USD",
  theme: "system",
  onboarded: false,
  guardrails: {
    dailyLossLimit: 600,
    scaleWithReadiness: true,
    maxConsecutiveLosses: 3,
    maxTradesOnRedDays: 3,
    minSleepHours: 6,
  },
};

/** The numeric health fields that can be trended and correlated. */
export type MetricKey =
  | "hrv"
  | "rhr"
  | "sleepScore"
  | "sleepHours"
  | "stress"
  | "bodyBattery"
  | "steps"
  | "activeKcal"
  | "intensityMin"
  | "respiration";
