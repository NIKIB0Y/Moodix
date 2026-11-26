/*
 * The Android app's bridge: the same window.moodix the desktop preload exposes, carried over the
 * WebView's message channel (window.moodixAndroid, which only this app's own pages receive) to
 * the app, which passes calls on to the backend process and events back. Like the preload, it
 * offers a fixed list of events; the app and the backend each check the call list again.
 */
interface Port {
  postMessage(message: string): void;
  addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
}
declare global { interface Window { moodixAndroid?: Port } }

const EVENTS = new Set(["snapshot", "net", "sync", "garmin-mfa", "violation", "error", "window-state"]);

export function installAndroidBridge(): void {
  const port = window.moodixAndroid;
  if (!port || window.moodix) return;
  document.documentElement.dataset.platform = "android";
  let nextId = 0;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  port.addEventListener("message", (e) => {
    let m: { t?: string; id?: number; ok?: boolean; value?: unknown; error?: string; ch?: string; payload?: unknown };
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.t === "result" && typeof m.id === "number") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error ?? "Failed"));
    } else if (m.t === "event" && m.ch && EVENTS.has(m.ch)) {
      listeners.get(m.ch)?.forEach((cb) => cb(m.payload ?? undefined));
    } else if (m.t === "backend-restarted") {
      // The backend process was restarted (it holds no data until unlocked): start over.
      for (const p of pending.values()) p.reject(new Error("Moodix restarted. Try again."));
      pending.clear();
      location.reload();
    }
  });

  // The app colours the status and navigation bars to match the UI's theme.
  const theme = () => port.postMessage(JSON.stringify({ t: "ui", theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light" }));
  new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  theme();

  window.moodix = {
    platform: "android",
    call(channel, ...args) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        port.postMessage(JSON.stringify({ t: "call", id, ch: channel, args }));
      });
    },
    on(event, cb) {
      if (!EVENTS.has(event)) throw new Error(`Unknown event ${event}`);
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(cb);
      return () => { set!.delete(cb); };
    },
  };
}
