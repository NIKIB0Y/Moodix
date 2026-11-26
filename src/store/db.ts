/* Minimal IndexedDB wrapper. All data stays on this machine (Electron's userData folder). */
import type { CheckIn, HealthDay, Settings, Trade } from "../core/types";

const DB = "moodix";
const VERSION = 1;
export type StoreName = "health" | "trades" | "checkins" | "meta";

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("health")) db.createObjectStore("health", { keyPath: "date" });
      if (!db.objectStoreNames.contains("trades")) db.createObjectStore("trades", { keyPath: "id" });
      if (!db.objectStoreNames.contains("checkins")) db.createObjectStore("checkins", { keyPath: "date" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const done = (tx: IDBTransaction) => new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

export async function getAll<T>(store: StoreName): Promise<T[]> {
  const db = await open();
  return new Promise((res, rej) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result as T[]);
    r.onerror = () => rej(r.error);
  });
}

export async function putMany(store: StoreName, items: unknown[]) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const it of items) os.put(it);
  await done(tx);
}

export async function remove(store: StoreName, keys: IDBValidKey[]) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  for (const k of keys) tx.objectStore(store).delete(k);
  await done(tx);
}

export async function clear(...stores: StoreName[]) {
  const db = await open();
  const tx = db.transaction(stores, "readwrite");
  for (const s of stores) tx.objectStore(s).clear();
  await done(tx);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise((res, rej) => {
    const r = db.transaction("meta").objectStore("meta").get(key);
    r.onsuccess = () => res(r.result as T | undefined);
    r.onerror = () => rej(r.error);
  });
}

export async function setMeta(key: string, value: unknown) {
  const db = await open();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put(value, key);
  await done(tx);
}

export interface Snapshot {
  health: HealthDay[];
  trades: Trade[];
  checkins: CheckIn[];
  settings?: Settings;
}

export async function loadAll(): Promise<Snapshot> {
  const [health, trades, checkins, settings] = await Promise.all([
    getAll<HealthDay>("health"), getAll<Trade>("trades"), getAll<CheckIn>("checkins"), getMeta<Settings>("settings"),
  ]);
  return { health, trades, checkins, settings };
}
