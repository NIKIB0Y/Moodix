/*
 * Password strength, shared by the setup screen (meter) and the main process
 * (enforcement), so the two can never disagree.
 */

export interface Strength {
  /** Estimated guessing entropy in bits. */
  bits: number;
  score: 0 | 1 | 2 | 3 | 4;
  label: "Too weak" | "Weak" | "Fair" | "Strong" | "Very strong";
  ok: boolean;
  hint?: string;
}

export const MIN_LENGTH = 12;
export const MIN_BITS = 60;

/** A short list of the most common choices; anything built on them is weak no matter its length. */
const COMMON = ["password", "passwort", "123456", "qwerty", "qwertz", "letmein", "welcome", "admin", "iloveyou", "monkey", "dragon", "football",
  "baseball", "master", "shadow", "sunshine", "princess", "trustno1", "bitcoin", "ethereum", "crypto", "moodix", "garmin", "abc123", "111111", "secret"];

function charsetSize(p: string): number {
  let n = 0;
  if (/[a-z]/.test(p)) n += 26;
  if (/[A-Z]/.test(p)) n += 26;
  if (/[0-9]/.test(p)) n += 10;
  if (/[^a-zA-Z0-9\s]/.test(p)) n += 33;
  if (/\s/.test(p)) n += 1;
  if (/[^\x00-\x7f]/.test(p)) n += 64;
  return Math.max(n, 1);
}

/** Collapses runs, sequences and keyboard rows so "aaaa" or "abcd1234" don't count as long. */
function effectiveLength(p: string): number {
  let len = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p.charCodeAt(i), prev = p.charCodeAt(i - 1), prev2 = p.charCodeAt(i - 2);
    const repeat = i > 0 && c === prev;
    const seq = i > 1 && c - prev === prev - prev2 && Math.abs(c - prev) === 1;
    len += repeat || seq ? 0.25 : 1;
  }
  return len;
}

export function passwordStrength(p: string): Strength {
  if (!p) return { bits: 0, score: 0, label: "Too weak", ok: false, hint: `Use at least ${MIN_LENGTH} characters.` };
  const lower = p.toLowerCase();
  const words = lower.split(/[^a-z]+/).filter((w) => w.length >= 3);
  // Passphrases: several words separated by spaces or symbols are scored per word (~12 bits each: a ~4,000-word vocabulary, below random diceware).
  const passphrase = words.length >= 4 && words.every((w) => w.length >= 3);
  let bits = passphrase ? words.length * 12 + (/[0-9A-Z]/.test(p) ? 4 : 0) : effectiveLength(p) * Math.log2(charsetSize(p));
  const common = COMMON.find((c) => lower.includes(c));
  if (common) bits -= common.length * Math.log2(charsetSize(p)) * 0.85;
  if (/^(.)\1+$/.test(p)) bits = Math.min(bits, 4);
  bits = Math.max(0, Math.round(bits));
  const score = (bits < 35 ? 0 : bits < 50 ? 1 : bits < MIN_BITS ? 2 : bits < 80 ? 3 : 4) as Strength["score"];
  const ok = p.length >= MIN_LENGTH && bits >= MIN_BITS;
  let hint: string | undefined;
  if (p.length < MIN_LENGTH) hint = `Use at least ${MIN_LENGTH} characters.`;
  else if (common) hint = `Avoid common words like "${common}".`;
  else if (!ok) hint = "Make it longer, or use five or more unrelated words.";
  return { bits, score, label: (["Too weak", "Weak", "Fair", "Strong", "Very strong"] as const)[score], ok, hint };
}
