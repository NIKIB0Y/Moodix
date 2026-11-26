import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ActionsCtx, go, type Actions } from "./ui/actions";
import { useStore } from "./store/store";
import { useAnalytics } from "./store/analytics";
import { bridge, errText, withKeys } from "./store/bridge";
import { useGlass } from "./design/glass";
import { Icon, type IconName } from "./ui/icons";
import { GlassButton, GlassGroup, Toast } from "./ui/controls";
import { Orb } from "./ui/kit";
import { MOOD_META, moodMix } from "./core/readiness";
import { longDate } from "./core/format";
import { importFiles } from "./importers";
import { TodayScreen } from "./ui/screens/Today";
import { TrendsScreen } from "./ui/screens/Trends";
import { PortfolioScreen } from "./ui/screens/Portfolio";
import { EdgeScreen } from "./ui/screens/Edge";
import { RulesScreen } from "./ui/screens/Rules";
import { ConnectionsScreen } from "./ui/screens/Connections";
import { SecurityScreen } from "./ui/screens/Security";
import { LockScreen, SetupScreen, Welcome } from "./ui/screens/Gate";
import { AddAccountSheet, ChangePasswordSheet, CheckInSheet, EraseSheet, GarminSheet, RestoreSheet } from "./ui/screens/Sheets";
import type { MetricKey } from "./core/types";
import { TREND_METRICS } from "./core/metrics";

/* ---------- routing ---------- */
type RouteName = "today" | "trends" | "portfolio" | "edge" | "rules" | "connections" | "security";
export type Route = { name: RouteName; metric?: MetricKey };

function parseHash(h: string): Route {
  const [name, arg] = h.replace(/^#\/?/, "").split("/");
  if (name === "trends") return { name, metric: TREND_METRICS.includes(arg as MetricKey) ? (arg as MetricKey) : undefined };
  if (["portfolio", "edge", "rules", "connections", "security"].includes(name)) return { name: name as RouteName };
  return { name: "today" };
}

const NAV: { name: RouteName; label: string; icon: IconName; hash: string }[] = [
  { name: "today", label: "Today", icon: "mood", hash: "#/today" },
  { name: "trends", label: "Trends", icon: "trend", hash: "#/trends" },
  { name: "portfolio", label: "Portfolio", icon: "bars", hash: "#/portfolio" },
  { name: "edge", label: "Edge", icon: "predict", hash: "#/edge" },
  { name: "rules", label: "Rules", icon: "shield", hash: "#/rules" },
];
const TITLES: Record<RouteName, string> = { today: "Today", trends: "Trends", portfolio: "Portfolio", edge: "Edge", rules: "Rules", connections: "Connections", security: "Security" };

type SheetName = null | "checkin" | "account" | "garmin" | "password" | "erase" | "restore";

export function App() {
  const store = useStore();
  const [toast, setToast] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [converge, setConverge] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  // Theme on <html>
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const t = store.settings.theme;
      const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
      root.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    const mq = matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [store.settings.theme]);

  // Activity keeps the vault open; auto-lock happens in the main process.
  useEffect(() => {
    if (store.phase !== "unlocked") return;
    let last = 0;
    const ping = () => { const n = Date.now(); if (n - last > 20_000) { last = n; void bridge.activity(); } };
    addEventListener("pointerdown", ping, { passive: true });
    addEventListener("keydown", ping);
    addEventListener("wheel", ping, { passive: true });
    return () => { removeEventListener("pointerdown", ping); removeEventListener("keydown", ping); removeEventListener("wheel", ping); };
  }, [store.phase]);

  // Garmin asks for an MFA code: make sure the Garmin sheet is open to show it.
  useEffect(() => { if (store.mfaPending) setSheet("garmin"); }, [store.mfaPending]);

  const handleFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    try {
      const r = await importFiles(files);
      let msg = "";
      if (r.health.length) {
        await store.addHealth(r.health);
        msg = `${r.health.length} days of health data from ${r.kinds.join(", ")}.`;
        setConverge(`${r.health.length} days in. Your baseline is ready.`);
      }
      if (r.errors.length) msg += (msg ? " " : "") + r.errors.join(" · ");
      if (!r.health.length && !r.errors.length) msg = "No Garmin wellness data found in those files.";
      if (msg) setToast(msg);
    } catch (e) { setToast(errText(e)); }
  }, [store]);

  const actions: Actions = {
    checkIn: () => setSheet("checkin"),
    logTrade: () => setSheet("account"),
    pickFiles: () => go("#/connections"),
    handleFiles,
    toast: setToast,
  };

  // Drag & drop Garmin export files (fallback import).
  useEffect(() => {
    if (store.phase !== "unlocked") return;
    let depth = 0;
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) { depth++; setDragging(true); e.preventDefault(); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => { e.preventDefault(); depth = 0; setDragging(false); handleFiles([...(e.dataTransfer?.files ?? [])]); };
    addEventListener("dragenter", enter); addEventListener("dragleave", leave); addEventListener("dragover", over); addEventListener("drop", drop);
    return () => { removeEventListener("dragenter", enter); removeEventListener("dragleave", leave); removeEventListener("dragover", over); removeEventListener("drop", drop); };
  }, [handleFiles, store.phase]);

  const sheets = (
    <>
      <CheckInSheet open={sheet === "checkin"} onClose={() => setSheet(null)} />
      <AddAccountSheet open={sheet === "account"} onClose={() => setSheet(null)} />
      <GarminSheet open={sheet === "garmin"} onClose={() => setSheet(null)} />
      <ChangePasswordSheet open={sheet === "password"} onClose={() => setSheet(null)} />
      <EraseSheet open={sheet === "erase"} onClose={() => setSheet(null)} />
      <RestoreSheet open={sheet === "restore"} onClose={() => setSheet(null)} />
      <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );

  if (store.phase === "loading") return <div className="mx-boot" />;
  if (store.phase === "setup" || store.phase === "locked") {
    return (
      <ActionsCtx.Provider value={actions}>
        <div className="mx-window mx-window--gate">
          <WindowBar />
          {store.phase === "setup" ? <SetupScreen /> : <LockScreen />}
        </div>
      </ActionsCtx.Provider>
    );
  }
  if (!store.settings.onboarded) {
    return (
      <ActionsCtx.Provider value={actions}>
        <div className="mx-window mx-window--gate">
          <WindowBar />
          <Welcome onGarmin={() => setSheet("garmin")} onAccount={() => setSheet("account")} />
          {sheets}
        </div>
      </ActionsCtx.Provider>
    );
  }
  return (
    <ActionsCtx.Provider value={actions}>
      <Main setSheet={setSheet} converge={converge} setConverge={setConverge} />
      {dragging && <DropOverlay />}
      {sheets}
    </ActionsCtx.Provider>
  );
}

function Main({ setSheet, converge, setConverge }: { setSheet(s: SheetName): void; converge: string | null; setConverge(s: string | null): void }) {
  const store = useStore();
  const a = useAnalytics();
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = () => { setRoute(parseHash(location.hash)); scrollRef.current?.scrollTo({ top: 0 }); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  // The mood drives the orb and accent everywhere.
  const mood = a.todayReadiness?.mood;
  useEffect(() => { document.documentElement.dataset.mood = mood ? MOOD_META[mood].orb : "blue"; }, [mood]);

  // Ctrl+1…5 screens, Ctrl+K check in, Ctrl+L lock, Ctrl+R sync, Ctrl+, security.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= NAV.length) { e.preventDefault(); go(NAV[n - 1].hash); }
      else if (e.key === "k") { e.preventDefault(); setSheet("checkin"); }
      else if (e.key === "l") { e.preventDefault(); void store.lock(); }
      else if (e.key === "r") { e.preventDefault(); void bridge.syncNow(); }
      else if (e.key === ",") { e.preventDefault(); go("#/security"); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [setSheet, store]);

  return (
    <div className="mx-window">
      <Ambient />
      <Sidebar route={route} />
      <main className="mx-main">
        <div className="lg-edge lg-edge--top mx-edge" aria-hidden="true" />
        <header className="mx-toolbar">
          <div className="mx-toolbar__title">
            <div className="mx-toolbar__text">
              <h1>{TITLES[route.name]}</h1>
              {route.name === "today" && <span>{a.isToday ? longDate(a.asOf) : `Latest data: ${longDate(a.asOf)}`}</span>}
            </div>
          </div>
          {store.isDemo && <button className="mx-demo-chip" onClick={() => go("#/connections")} title="You're looking at generated demo data">Demo data</button>}
          <NetChip />
          <GlassGroup items={[
            { icon: "sparkles", label: withKeys("Check in", "Ctrl+K"), onClick: () => setSheet("checkin") },
            { icon: "replay", label: store.sync.running ? `Syncing: ${store.sync.step ?? ""}` : withKeys("Sync now", "Ctrl+R"), onClick: () => bridge.syncNow(), active: store.sync.running },
            { icon: "lock", label: withKeys("Lock", "Ctrl+L"), onClick: () => store.lock() },
          ]} />
          <GlassButton icon="gear" label={withKeys("Security", "Ctrl+,")} onClick={() => go("#/security")} />
          <WindowCaps />
        </header>
        <div className="mx-scroll" ref={scrollRef}>
          <div className="mx-content halo-blur-in" key={route.name + (route.metric ?? "")}>
            {route.name === "today" && <TodayScreen />}
            {route.name === "trends" && <TrendsScreen metric={route.metric ?? "hrv"} />}
            {route.name === "portfolio" && <PortfolioScreen onAdd={() => setSheet("account")} />}
            {route.name === "edge" && <EdgeScreen />}
            {route.name === "rules" && <RulesScreen />}
            {route.name === "connections" && <ConnectionsScreen onGarmin={() => setSheet("garmin")} onAdd={() => setSheet("account")} />}
            {route.name === "security" && <SecurityScreen onChangePassword={() => setSheet("password")} onErase={() => setSheet("erase")} onRestore={() => setSheet("restore")} />}
          </div>
        </div>
        <div className="lg-edge lg-edge--bottom mx-edge-bottom" aria-hidden="true" />
        <TabBar route={route} />
        {store.sync.running && <div className="mx-syncbar" role="status"><span className="mx-spinner" />{store.sync.step ?? "Syncing"}</div>}
        {converge && <Converge key={converge} text={converge} onDone={() => setConverge(null)} />}
      </main>
    </div>
  );
}

/** Network state at a glance: Tor on/off and whether it's connected. */
function NetChip() {
  const { net } = useStore();
  const label = net.state === "ready" ? "Tor" : net.state === "direct" ? "Direct" : net.state === "starting" ? `Tor ${net.progress ?? 0}%` : net.state === "error" ? "Tor offline" : "Offline";
  const tone = net.state === "ready" ? "ok" : net.state === "direct" ? "plain" : net.state === "starting" ? "wait" : "bad";
  return (
    <button className={`mx-netchip mx-netchip--${tone}`} onClick={() => go("#/security")} title={net.message ?? label}>
      <Icon name={net.state === "direct" ? "link" : "shield"} size={13} />{label}
    </button>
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
        <div className="mx-sidebar__sec">Settings</div>
        <a href="#/connections" aria-current={route.name === "connections" ? "page" : undefined}><Icon name="link" />Connections</a>
        <a href="#/security" aria-current={route.name === "security" ? "page" : undefined}><Icon name="lock" />Security</a>
      </nav>
      <a className="mx-sidebar__now" href="#/today" aria-label={r ? `Right now: ${MOOD_META[r.mood].label}, ${Math.round(r.score)}` : "No readiness yet"}>
        <Orb mood={r?.mood} mix={r ? moodMix(r) : undefined} size={34} />
        <span>
          <small>{a.isToday ? "Right now" : "Latest"}</small>
          <b>{r ? MOOD_META[r.mood].label : "No data yet"}</b>
        </span>
        {r && <span className="mx-sidebar__score">{Math.round(r.score)}</span>}
      </a>
    </aside>
  );
}

/* ---------- tab bar: phones (the sidebar's job there) ---------- */
function TabBar({ route }: { route: Route }) {
  const bar = useGlass<HTMLDivElement>();
  const more = useGlass<HTMLButtonElement>({ press: true });
  const menu = useGlass<HTMLDivElement>();
  const [open, setOpen] = useState(false);
  const i = NAV.findIndex((n) => n.name === route.name);
  useEffect(() => { setOpen(false); }, [route.name]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); }; // also Android's Back
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [open]);
  return (
    <>
      {open && <div className="mx-tabscrim" onClick={() => setOpen(false)} />}
      <div ref={menu} className="lg mx-tabmenu" hidden={!open} id="mx-tabmenu">
        <a href="#/connections" aria-current={route.name === "connections" ? "page" : undefined}><Icon name="link" />Connections</a>
        <a href="#/security" aria-current={route.name === "security" ? "page" : undefined}><Icon name="lock" />Security</a>
      </div>
      <nav className="lg-tabs mx-tabs" aria-label="Navigation">
        <div ref={bar} className={`lg lg-tabbar ${i < 0 ? "is-none" : ""}`} role="tablist" style={{ "--i": Math.max(0, i) } as CSSProperties}>
          <span className="lg-tabbar__indicator" aria-hidden="true" />
          {NAV.map((n) => (
            <button key={n.name} role="tab" aria-selected={route.name === n.name} onClick={() => go(n.hash)}>
              <Icon name={n.icon} /><span>{n.label}</span>
            </button>
          ))}
        </div>
        <button ref={more} className="lg lg-tabs__search" aria-label="Settings" aria-expanded={open} aria-controls="mx-tabmenu" onClick={() => setOpen((o) => !o)}>
          <Icon name="gear" />
        </button>
      </nav>
    </>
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
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!bridge.desktop) return;
    bridge.win.state().then((s) => setMax(s.maximized)).catch(() => undefined);
    return bridge.on("window-state", (s) => setMax((s as { maximized: boolean }).maximized));
  }, []);
  if (!bridge.desktop) return null;
  return (
    <div className="mx-caps">
      <button aria-label="Minimize" onClick={() => bridge.win.minimize()}><Icon name="min" size={14} /></button>
      <button aria-label={max ? "Restore" : "Maximize"} onClick={() => bridge.win.toggleMaximize()}><Icon name={max ? "restore" : "max"} size={14} /></button>
      <button className="x" aria-label="Close" onClick={() => bridge.win.close()}><Icon name="close" size={14} /></button>
    </div>
  );
}

function WindowBar({ transparent }: { transparent?: boolean }) {
  return <div className={`mx-windowbar ${transparent ? "is-transparent" : ""}`}><div className="mx-windowbar__drag" /><WindowCaps /></div>;
}

/* ---------- drop overlay ---------- */
function DropOverlay() {
  const ref = useGlass<HTMLDivElement>();
  return (
    <div className="mx-drop" aria-live="polite">
      <div ref={ref} className="lg mx-drop__card" style={{ "--r": "32px" } as CSSProperties}>
        <Icon name="download" size={30} />
        <b>Drop to import</b>
        <span>A Garmin account export (ZIP or JSON) or a health CSV</span>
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
