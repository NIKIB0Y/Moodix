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
  /** Average breaths per minute while asleep. */
  respiration?: number;
  /** Minutes of naps that day (0 when Garmin reported the day and there was none). */
  napMin?: number;
  /** Garmin's sleep need for that night, hours (adjusted for training, HRV and naps). */
  sleepNeedH?: number;
  /** Average blood oxygen overnight (pulse oximeter), %. */
  spo2?: number;
  /** Lowest overnight blood oxygen, %. */
  spo2Low?: number;
  /** Overnight skin temperature against your own baseline, °C (Garmin computes the deviation). */
  skinTemp?: number;
  /** VO2 max, on days Garmin updated it. */
  vo2max?: number;
  /** Garmin endurance score. */
  endurance?: number;
  /** Sum of the training load of that day's activities (0 on days without one, once activities are synced). */
  trainingLoad?: number;
  /** Minutes of recorded activities that day. */
  trainingMin?: number;
  source: HealthSource;
}

/** One recorded Garmin activity (a run, a ride, a strength session …). */
export interface GarminActivity {
  id: string;
  /** Local start date and time, "YYYY-MM-DDTHH:mm". */
  start: string;
  date: ISODate;
  /** Garmin's type key, e.g. "running", "strength_training". */
  type: string;
  name?: string;
  durationMin: number;
  distanceKm?: number;
  kcal?: number;
  avgHr?: number;
  maxHr?: number;
  /** Garmin training effect, 0–5. */
  aerobicTE?: number;
  anaerobicTE?: number;
  /** Garmin's training load for the activity (EPOC-based). */
  load?: number;
  /** Garmin's primary benefit, e.g. "TEMPO", "RECOVERY". */
  label?: string;
  /** Body Battery change during the activity. */
  bodyBattery?: number;
  demo?: boolean;
}

/** Garmin's current training status, from the most recent sync. */
export interface GarminFitness {
  date: ISODate;
  /** e.g. "Productive", "Maintaining", "Recovery". */
  status?: string;
  acuteLoad?: number;
  chronicLoad?: number;
  /** Acute ÷ chronic load as Garmin reports it. */
  ratio?: number;
  demo?: boolean;
}

export type Side = "long" | "short";

/** A closing execution with realised P&L, from a DEX account (or demo data). */
export interface Trade {
  id: string;
  accountId?: string;
  /** ISO datetime (local time, no zone). */
  openedAt: string;
  closedAt?: string;
  symbol: string;
  side: Side;
  qty: number;
  entry?: number;
  exit?: number;
  /** Net realised P&L after the closing fee, USD. */
  pnl: number;
  fees?: number;
  source: "hyperliquid" | "dydx" | "demo";
}

/* ---------------------------------------------------------------- accounts */

export type AccountKind = "hyperliquid" | "dydx" | "evm" | "bitcoin" | "solana";

export interface Account {
  id: string;
  kind: AccountKind;
  label: string;
  /** One address for most kinds; Bitcoin accounts can hold several. */
  addresses: string[];
  /** EVM: chain ids to scan (see EVM_CHAINS). */
  chains?: string[];
  /** Bitcoin extended key: address type and gap limit. */
  btc?: { script: "p2pkh" | "p2sh-p2wpkh" | "p2wpkh" | "p2tr"; gap: number };
  /** Counts toward Edge (body state vs P&L). On for DEX accounts, off for wallets by default. */
  inEdge: boolean;
  addedAt: string;
  demo?: boolean;
}

export interface Position {
  coin: string;
  /** Signed size: positive long, negative short. */
  size: number;
  entry?: number;
  value?: number;
  unrealized?: number;
}

export interface Holding {
  asset: string;
  chain?: string;
  amount: number;
  price?: number;
  value?: number;
}

export interface DailyPnl {
  date: ISODate;
  /** Total P&L for the day, USD. */
  pnl: number;
  realized?: number;
  /** Price moves of open positions and holdings (pnl − realised + fees − funding). */
  moves?: number;
  funding?: number;
  fees?: number;
  /** Closing trades that day (DEX). */
  trades?: number;
  /** A multi-day step from account history, not a single day: counted in totals, left out of Edge. */
  coarse?: boolean;
}

/**
 * One point of an account's history. `p` is cumulative P&L since the account began, with
 * fees, funding and open positions included, so P&L between two times is p(b) − p(a) and
 * deposits/withdrawals in between are (v(b) − v(a)) − (p(b) − p(a)).
 */
export interface ValuePoint { t: number; v: number; p: number }

/** Money moving into or out of an account. `usd` is signed: + in, − out (0 if it couldn't be priced). */
export interface Flow {
  t: number;
  usd: number;
  kind: "deposit" | "withdrawal" | "transfer-in" | "transfer-out";
  asset?: string;
  amount?: number;
  detail?: string;
}

/** P&L components per hour (only hours with activity): realised on closes, fees paid, funding received (+) or paid (−). */
export type PnlParts = [t: number, realized: number, fees: number, funding: number];

/** A trading decision inside a position: opening it, adding, reducing, closing. */
export interface Decision { t: number; kind: "open" | "add" | "reduce" | "close"; size: number; px: number }

/** A position from the first fill that opened it to the fill that brought it back to flat. */
export interface PositionTrip {
  id: string;
  accountId: string;
  coin: string;
  side: Side;
  openedAt: number;
  closedAt?: number;
  /** Fills before this one are outside the history Moodix has; the start is approximate. */
  partial?: boolean;
  decisions: Decision[];
  /** Largest absolute size held. */
  maxSize: number;
  /** Size-weighted entry price of opens and adds; exit likewise for reduces and closes. */
  entry?: number;
  exit?: number;
  realized: number;
  fees: number;
  funding: number;
  /** Open positions only: unrealised P&L right now. */
  unrealized?: number;
  /** realised − fees + funding (+ unrealised while open). */
  pnl: number;
}

export interface VaultHolding { name: string; address: string; equity: number; pnl?: number; allTimePnl?: number; lockedUntil?: number }

export interface AccountState {
  accountId: string;
  syncedAt?: string;
  error?: string;
  /** Current value, USD. */
  value?: number;
  unrealized?: number;
  positions: Position[];
  holdings: Holding[];
  daily: DailyPnl[];
  equity: { date: ISODate; value: number }[];
  trades: Trade[];
  /** Wallets: daily holdings snapshots, so token P&L can be tracked from the day the wallet was added. */
  snapshots: { date: ISODate; holdings: Holding[] }[];
  /** Tracker-specific resume points (e.g. last fill time). */
  cursor?: Record<string, number | string>;
  /** Plain-language caveats shown with the account. */
  notes?: string[];
  /** Fine-grained value and P&L history (Hyperliquid); other kinds use daily + equity. */
  series?: ValuePoint[];
  /** Deposits, withdrawals and transfers. */
  flows?: Flow[];
  /** Hourly realised/fees/funding, for exact breakdowns of any time range. */
  parts?: PnlParts[];
  /** Positions rebuilt from fills, closed and open. */
  trips?: PositionTrip[];
  vaults?: VaultHolding[];
  /** Where the value sits, e.g. Perps / Spot / Vaults. */
  split?: { label: string; value: number }[];
  /** Tracker raw data (e.g. fills) kept in the vault for incremental syncs; not sent to the UI. */
  raw?: unknown;
}

export const emptyState = (accountId: string): AccountState => ({ accountId, positions: [], holdings: [], daily: [], equity: [], trades: [], snapshots: [] });

/* ---------------------------------------------------------------- Garmin + network */

export interface GarminStatus {
  connected: boolean;
  email?: string;
  displayName?: string;
  lastSync?: string;
  error?: string;
  /** Training status from the last sync. */
  fitness?: GarminFitness;
}

/** off: direct · builtin: the Tor that ships inside Moodix · external: an existing Tor SOCKS port on this machine. */
export type TorMode = "off" | "builtin" | "external";

export interface NetworkSettings {
  tor: TorMode;
  /** host:port of an existing Tor SOCKS port (external mode). Loopback only. */
  externalSocks: string;
  /** Optional custom Solana RPC (public one is rate limited). */
  solanaRpc?: string;
  /** Garmin connects directly even when Tor is on (everything else still uses Tor). */
  garminDirect?: boolean;
}

export interface NetStatus {
  mode: TorMode;
  state: "blocked" | "direct" | "starting" | "ready" | "error";
  progress?: number;
  message?: string;
}

export interface SyncStatus {
  running: boolean;
  step?: string;
  lastRun?: string;
  errors?: string[];
}

/** Pre-market self check-in. */
export interface CheckIn {
  date: ISODate;
  /** 0–100 */
  focus: number;
  /** 0–100 */
  calm: number;
  note?: string;
  demo?: boolean;
}

export type Mood = "calm" | "balanced" | "energised" | "stressed" | "low";

/** Rules about when to take on new risk (swing and position trading). 0 switches a rule off. */
export interface Guardrails {
  /** Hold off on opening or adding when the morning's Moodix index is below this. */
  minReadinessToOpen: number;
  /** Hold off on opening or adding after a night shorter than this (hours). */
  minSleepHours: number;
  /** Stop adding risk when P&L is this far below its 90-day peak (% of account value). */
  maxDrawdownPct: number;
  /** Total perp exposure ÷ account value. */
  maxLeverage: number;
  /** Largest single position as % of account value. */
  maxPositionPct: number;
  /** A closed position losing this much (% of account value) starts a cool-off… */
  bigLossPct: number;
  /** …of this many days without opening new positions. */
  coolOffDays: number;
  /** Hold off on opening or adding when this many overnight strain signals show at once (skin temperature, blood oxygen, breathing rate). */
  strainSignals: number;
}

export interface SecuritySettings {
  /** Lock after this many idle minutes (0 = never). */
  autoLockMinutes: number;
  /** Lock when the screen locks or the computer sleeps. */
  lockOnSleep: boolean;
}

export interface Settings {
  theme: "system" | "light" | "dark";
  guardrails: Guardrails;
  security: SecuritySettings;
  network: NetworkSettings;
  /** Hours between automatic syncs while unlocked. */
  syncEveryHours: number;
  /** Days of Garmin history to fetch on first connect. */
  garminInitialDays: number;
  /** Set once the user has passed onboarding. */
  onboarded: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  onboarded: false,
  security: { autoLockMinutes: 15, lockOnSleep: true },
  // Everything over the built-in Tor, except Garmin, which blocks Tor outright (Cloudflare 1009).
  network: { tor: "builtin", externalSocks: "127.0.0.1:9050", garminDirect: true },
  syncEveryHours: 2,
  garminInitialDays: 90,
  guardrails: {
    minReadinessToOpen: 45,
    minSleepHours: 6,
    maxDrawdownPct: 15,
    maxLeverage: 3,
    maxPositionPct: 50,
    bigLossPct: 5,
    coolOffDays: 2,
    strainSignals: 2,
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
  | "respiration"
  | "napMin"
  | "spo2"
  | "skinTemp"
  | "vo2max"
  | "endurance"
  | "trainingLoad"
  | "trainingMin";
