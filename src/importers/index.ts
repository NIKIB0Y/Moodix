import type { HealthDay } from "../core/types";
import { finish, newAccumulator, readGarminJSON, readGarminZip } from "./garmin";
import { parseCSV, rowsToHealth, sniffCSV } from "./csv";

export interface PendingTradeCSV {
  name: string;
  rows: string[][];
}

export interface ImportResult {
  health: HealthDay[];
  /** Trade CSVs need the user to confirm the column mapping first. */
  tradeFiles: PendingTradeCSV[];
  kinds: string[];
  files: number;
  errors: string[];
}

/** Reads any mix of Garmin ZIP/JSON, health CSV and trade CSV files. */
export async function importFiles(files: File[]): Promise<ImportResult> {
  const acc = newAccumulator();
  const csvHealth: HealthDay[] = [];
  const tradeFiles: PendingTradeCSV[] = [];
  const errors: string[] = [];
  for (const f of files) {
    const name = f.name.toLowerCase();
    try {
      if (name.endsWith(".zip")) await readGarminZip(await f.arrayBuffer(), acc);
      else if (name.endsWith(".json")) readGarminJSON(JSON.parse(await f.text()), acc);
      else if (name.endsWith(".csv") || name.endsWith(".txt") || name.endsWith(".tsv")) {
        const rows = parseCSV(await f.text());
        const kind = sniffCSV(rows);
        if (kind === "health") { csvHealth.push(...rowsToHealth(rows)); acc.kinds.add("health CSV"); acc.files++; }
        else if (kind === "trades" || rows.length > 1) tradeFiles.push({ name: f.name, rows });
        else errors.push(`${f.name}: empty file`);
      } else errors.push(`${f.name}: not a ZIP, JSON or CSV file`);
    } catch (e) {
      errors.push(`${f.name}: ${e instanceof Error ? e.message : "could not be read"}`);
    }
  }
  return { health: mergeHealth(finish(acc), csvHealth), tradeFiles, kinds: [...acc.kinds], files: acc.files, errors };
}

/** Merges health days by date. Later lists fill gaps but don't overwrite. */
export function mergeHealth(...lists: HealthDay[][]): HealthDay[] {
  const map = new Map<string, HealthDay>();
  for (const list of lists) {
    for (const d of list) {
      const cur = map.get(d.date);
      if (!cur) { map.set(d.date, { ...d }); continue; }
      for (const [k, v] of Object.entries(d)) {
        if ((cur as unknown as Record<string, unknown>)[k] === undefined) (cur as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}
