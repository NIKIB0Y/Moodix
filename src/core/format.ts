/* Number and text formatting shared by the engine and the UI. */

let CURRENCY = "USD";
export function setCurrency(c: string) { CURRENCY = c; }

export function money(v: number, opts: { sign?: boolean; compact?: boolean; cents?: boolean } = {}): string {
  if (!Number.isFinite(v)) return "–";
  const abs = Math.abs(v);
  const s = new Intl.NumberFormat("en-US", {
    style: "currency", currency: CURRENCY,
    maximumFractionDigits: opts.cents ? 2 : opts.compact && abs >= 10_000 ? 1 : abs >= 100 ? 0 : 2,
    minimumFractionDigits: opts.cents ? 2 : 0,
    notation: opts.compact && abs >= 10_000 ? "compact" : "standard",
  }).format(abs);
  const sign = v < 0 ? "−" : opts.sign && v > 0 ? "+" : "";
  return sign + s;
}

export function pct(v: number, digits = 0): string {
  return Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : "–";
}

/** Signed number with a true minus sign: +4.2 / −4.2 */
export function signed(v: number, digits = 1, suffix = ""): string {
  if (!Number.isFinite(v)) return "–";
  const s = Math.abs(v).toFixed(digits);
  return (v > 0 ? "+" : v < 0 ? "−" : "") + s + suffix;
}

export function plural(n: number, one: string, many = one + "s"): string {
  return `${n} ${n === 1 ? one : many}`;
}

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function dayName(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return DOW[new Date(y, m - 1, d).getDay()];
}

export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${MON[m - 1]} ${d}`;
}

export function longDate(iso: string): string {
  return `${dayName(iso)}, ${shortDate(iso)}`;
}
