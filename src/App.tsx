import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ActionsCtx, go, type Actions } from "./ui/actions";
import { useStore } from "./store/store";
import { useAnalytics } from "./store/analytics";
import { useGlass } from "./design/glass";
import { Icon, type IconName } from "./ui/icons";
import { GlassButton, GlassGroup, Toast } from "./ui/controls";
import { Orb } from "./ui/kit";
import { MOOD_META } from "./core/readiness";
import { longDate } from "./core/format";
import { importFiles, type PendingTradeCSV } from "./importers";
import { TodayScreen } from "./ui/screens/Today";
import { TrendsScreen } from "./ui/screens/Trends";
import { JournalScreen } from "./ui/screens/Journal";
import { EdgeScreen } from "./ui/screens/Edge";
import { RulesScreen } from "./ui/screens/Rules";
import { DataScreen } from "./ui/screens/Data";
import { Onboarding } from "./ui/screens/Onboarding";
import { CheckInSheet, LogTradeSheet, TradeCsvSheet } from "./ui/screens/Sheets";
import type { MetricKey } from "./core/types";
import { TREND_METRICS } from "./core/metrics";

/* ---------- routing ---------- */
export type Route = { name: "today" | "trends" | "journal" | "edge" | "rules" | "data"; metric?: MetricKey };

function parseHash(h: string): Route {
  const [name, arg] = h.replace(/^#\/?/, "").split("/");
  if (name === "trends") return { name, metric: TREND_METRICS.includes(arg as MetricKey) ? (arg as MetricKey) : undefined };
  if (["journal", "edge", "rules", "data"].includes(name)) return { name: name as Route["name"] };
  return { name: "today" };
}


const NAV: { name: Route["name"]; label: string; icon: IconName; hash: string }[] = [
  { name: "today", label: "Today", icon: "mood", hash: "#/today" },
  { name: "trends", label: "Trends", icon: "trend", hash: "#/trends" },
  { name: "journal", label: "Journal", icon: "book", hash: "#/journal" },
  { name: "edge", label: "Edge", icon: "predict", hash: "#/edge" },
  { name: "rules", label: "Rules", icon: "shield", hash: "#/rules" },
];

declare global {
  interface Window {
    moodixDesktop?: {
      platform: string;
      minimize(): void;
      toggleMaximize(): void;
      close(): void;
      getState(): Promise<{ maximized: boolean }>;
      onState(cb: (s: { maximized: boolean }) => void): () => void;
    };
  }
}

export function App() {
  const store = useStore();
  const a = useAnalytics();
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  const [sheet, setSheet] = useState<null | "checkin" | "trade">(null);
  const [csvQueue, setCsvQueue] = useState<PendingTradeCSV[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [converge, setConverge] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = () => { setRoute(parseHash(location.hash)); scrollRef.current?.scrollTo({ top: 0 }); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  // Theme + mood on <html>: the mood drives the orb and accent everywhere.
  const mood = a.todayReadiness?.mood;
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.mood = mood ? MOOD_META[mood].orb : "blue";
    const apply = () => {
      const t = store.settings.theme;
      const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
      root.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    const mq = matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [mood, store.settings.theme]);

  const handleFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const r = await importFiles(files);
    let msg = "";
    if (r.health.length) {
      const res = await store.addHealth(r.health);
      msg = `${res.added + res.updated} days of health data from ${r.kinds.join(", ")}.`;
      setConverge(`${r.health.length} days in. Your baseline is ready.`);
    }
    if (r.tradeFiles.length) setCsvQueue((q) => [...q, ...r.tradeFiles]);
    if (r.errors.length) msg += (msg ? " " : "") + r.errors.join(" · ");
    if (!r.health.length && !r.tradeFiles.length && !r.errors.length) msg = "No Garmin wellness data found in those files.";
    if (msg) setToast(msg);
  }, [store]);

  const actions: Actions = {
    checkIn: () => setSheet("checkin"),
    logTrade: () => setSheet("trade"),
    pickFiles: () => fileRef.current?.click(),
    handleFiles,
    toast: setToast,
  };

  // Drag & drop anywhere in the window.
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) { depth++; setDragging(true); e.preventDefault(); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => { e.preventDefault(); depth = 0; setDragging(false); handleFiles([...(e.dataTransfer?.files ?? [])]); };
    addEventListener("dragenter", enter); addEventListener("dragleave", leave); addEventListener("dragover", over); addEventListener("drop", drop);
    return () => { removeEventListener("dragenter", enter); removeEventListener("dragleave", leave); removeEventListener("dragover", over); removeEventListener("drop", drop); };
  }, [handleFiles]);

  // Keyboard shortcuts: Ctrl+1…5 switch screens, Ctrl+I import, Ctrl+K check in, Ctrl+N log trade.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= NAV.length) { e.preventDefault(); go(NAV[n - 1].hash); }
      else if (e.key === "i") { e.preventDefault(); fileRef.current?.click(); }
      else if (e.key === "k") { e.preventDefault(); setSheet("checkin"); }
      else if (e.key === "n") { e.preventDefault(); setSheet("trade"); }
      else if (e.key === ",") { e.preventDefault(); go("#/data"); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  const fileInput = (
    <input ref={fileRef} type="file" multiple accept=".zip,.json,.csv,.tsv,.txt" hidden
      onChange={(e) => { handleFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
  );

  if (!store.loaded) return <div className="mx-boot" />;

  if (!store.settings.onboarded && !store.health.length && !store.trades.length) {
    return (
      <ActionsCtx.Provider value={actions}>
        <div className="mx-window mx-window--onboarding">
          <WindowBar transparent />
          <Onboarding />
          {fileInput}
          {dragging && <DropOverlay />}
          <Toast message={toast} onDone={() => setToast(null)} />
        </div>
      </ActionsCtx.Provider>
    );
  }

  const title = { today: "Today", trends: "Trends", journal: "Journal", edge: "Edge", rules: "Rules", data: "Data & settings" }[route.name];

  return (
    <ActionsCtx.Provider value={actions}>
      <div className="mx-window">
        <Ambient />
        <Sidebar route={route} />
        <main className="mx-main">
          <div className="lg-edge lg-edge--top mx-edge" aria-hidden="true" />
          <header className="mx-toolbar">
            <div className="mx-toolbar__title">
              <h1>{title}</h1>
              {route.name === "today" && <span>{a.isToday ? longDate(a.asOf) : `Latest data: ${longDate(a.asOf)}`}</span>}
            </div>
            {store.isDemo && <button className="mx-demo-chip" onClick={() => go("#/data")} title="You're looking at generated demo data">Demo data</button>}
            <GlassGroup items={[
              { icon: "sparkles", label: "Check in (Ctrl+K)", onClick: () => setSheet("checkin") },
              { icon: "plus", label: "Log a trade (Ctrl+N)", onClick: () => setSheet("trade") },
              { icon: "upload", label: "Import files (Ctrl+I)", onClick: () => fileRef.current?.click() },
            ]} />
            <GlassButton icon="gear" label="Data & settings (Ctrl+,)" onClick={() => go("#/data")} />
            <WindowCaps />
          </header>
          <div className="mx-scroll" ref={scrollRef}>
            <div className="mx-content halo-blur-in" key={route.name + (route.metric ?? "")}>
              {route.name === "today" && <TodayScreen />}
              {route.name === "trends" && <TrendsScreen metric={route.metric ?? "hrv"} />}
              {route.name === "journal" && <JournalScreen />}
              {route.name === "edge" && <EdgeScreen />}
              {route.name === "rules" && <RulesScreen />}
              {route.name === "data" && <DataScreen />}
            </div>
          </div>
          {converge && <Converge key={converge} text={converge} onDone={() => setConverge(null)} />}
        </main>
        {fileInput}
        {dragging && <DropOverlay />}
        <CheckInSheet open={sheet === "checkin"} onClose={() => setSheet(null)} />
        <LogTradeSheet open={sheet === "trade"} onClose={() => setSheet(null)} />
        <TradeCsvSheet file={csvQueue[0]} onClose={() => setCsvQueue((q) => q.slice(1))} />
        <Toast message={toast} onDone={() => setToast(null)} />
      </div>
    </ActionsCtx.Provider>
  );
}

/* ---------- sidebar: inset glass panel, concentric corners ---------- */
function Sidebar({ route }: { route: Route }) {
  const ref = useGlass<HTMLElement>();
  const a = useAnalytics();
  const r = a.todayReadiness;
  return (
    <aside ref={ref} className="lg mx-sidebar" aria-label="Navigation">
      <div className="mx-sidebar__brand"><span className="halo-wordmark">moodix</span></div>
      <nav>
        {NAV.map((n, i) => (
          <a key={n.name} href={n.hash} aria-current={route.name === n.name ? "page" : undefined} title={`${n.label} (Ctrl+${i + 1})`}>
            <Icon name={n.icon} />{n.label}
          </a>
        ))}
        <div className="mx-sidebar__sec">Library</div>
        <a href="#/data" aria-current={route.name === "data" ? "page" : undefined}><Icon name="link" />Data & settings</a>
      </nav>
      <a className="mx-sidebar__now" href="#/today" aria-label={r ? `Right now: ${MOOD_META[r.mood].label}, ${Math.round(r.score)}` : "No readiness yet"}>
        <Orb mood={r?.mood} size={34} />
        <span>
          <small>{a.isToday ? "Right now" : "Latest"}</small>
          <b>{r ? MOOD_META[r.mood].label : "No data yet"}</b>
        </span>
        {r && <span className="mx-sidebar__score">{Math.round(r.score)}</span>}
      </a>
    </aside>
  );
}

/** Soft mood-colored light behind the glass sidebar, so the glass has something to bend. */
function Ambient() {
  return (
    <div className="mx-ambient" aria-hidden="true">
      <i /><i /><i />
    </div>
  );
}

/* ---------- window caption buttons (Electron only) ---------- */
function WindowCaps() {
  const d = window.moodixDesktop;
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!d) return;
    d.getState().then((s) => setMax(s.maximized));
    return d.onState((s) => setMax(s.maximized));
  }, [d]);
  if (!d) return null;
  return (
    <div className="mx-caps">
      <button aria-label="Minimize" onClick={d.minimize}><Icon name="min" size={14} /></button>
      <button aria-label={max ? "Restore" : "Maximize"} onClick={d.toggleMaximize}><Icon name={max ? "restore" : "max"} size={14} /></button>
      <button className="x" aria-label="Close" onClick={d.close}><Icon name="close" size={14} /></button>
    </div>
  );
}

function WindowBar({ transparent }: { transparent?: boolean }) {
  return <div className={`mx-windowbar ${transparent ? "is-transparent" : ""}`}><WindowCaps /></div>;
}

/* ---------- drop overlay ---------- */
function DropOverlay() {
  const ref = useGlass<HTMLDivElement>();
  return (
    <div className="mx-drop" aria-live="polite">
      <div ref={ref} className="lg mx-drop__card" style={{ "--r": "32px" } as CSSProperties}>
        <Icon name="download" size={30} />
        <b>Drop to import</b>
        <span>Garmin export ZIP or JSON, moodix-garmin.json, health or trade CSV</span>
      </div>
    </div>
  );
}

/* ---------- converge: many sources → one orb → one calm line ---------- */
const CONFETTI = ["#F07A4A", "#D4AA5A", "#C5D96A", "#7CC24A", "#B8B0F0", "#1A84D8", "#E0475A", "#222222", "#D8E4FF", "#F6C9C0"];
function Converge({ text, onDone }: { text: string; onDone: () => void }) {
  const [phase, setPhase] = useState(0);
  const [dots] = useState(() => Array.from({ length: 46 }, (_, i) => ({
    x: (Math.random() - 0.5) * 900, y: (Math.random() - 0.5) * 560, c: CONFETTI[i % CONFETTI.length], s: 8 + Math.random() * 14, d: Math.random() * 0.35,
  })));
  // The timeline runs once per mount; a ref keeps a fresh onDone without restarting it.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t1 = setTimeout(() => setPhase(1), 120), t2 = setTimeout(() => setPhase(2), 1500), t3 = setTimeout(() => setPhase(3), 3800), t4 = setTimeout(() => done.current(), 4500);
    return () => [t1, t2, t3, t4].forEach(clearTimeout);
  }, []);
  return (
    <div className={`mx-converge p${phase}`} onClick={onDone} role="status">
      <div className="mx-converge__stage">
        {dots.map((d, i) => (
          <i key={i} style={{ "--x": `${d.x}px`, "--y": `${d.y}px`, background: d.c, width: d.s, height: d.s, transitionDelay: `${d.d}s` } as CSSProperties} />
        ))}
        <div className="mx-converge__orb"><Orb size={150} mood={undefined} /></div>
      </div>
      <p className="halo-display mx-converge__text">{text}</p>
    </div>
  );
}
