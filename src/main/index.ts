/*
 * Moodix desktop host (Electron). The backend (backend.ts) does the work; this file gives it a
 * window, IPC, file dialogs and power events, and keeps Chromium offline.
 *
 *  · Chromium (the UI) never touches the network: no DNS (host-resolver-rules), a dead proxy,
 *    and every non-local request is cancelled. The UI's storage is in-memory only, so no
 *    plaintext lands in Chromium's profile.
 *  · All networking happens in the backend; see backend.ts for the security model.
 */
import { app, BrowserWindow, ipcMain, nativeTheme, powerMonitor, session, shell, dialog } from "electron";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createBackend, type Backend } from "./backend";
import { findBundledTor } from "./tor";

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const SHOT = process.env.MOODIX_SCREENSHOT;
const ROUTE = process.env.MOODIX_ROUTE || "";

/* ------------------------------------------------------------ Chromium: offline, always */
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1");
app.commandLine.appendSwitch("proxy-server", "socks5://127.0.0.1:9"); // nothing listens there: any stray request dies
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch("dns-prefetch-disable");
app.commandLine.appendSwitch("no-pings");
app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
app.commandLine.appendSwitch("disable-features", "NetworkTimeServiceQuerying,AutofillServerCommunication,MediaRouter,OptimizationHints,Translate,SpareRendererForSitePerProcess");
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.setName("Moodix");
if (process.env.MOODIX_PROFILE) app.setPath("userData", process.env.MOODIX_PROFILE);

const hasLock = SHOT ? true : app.requestSingleInstanceLock();
if (!hasLock) app.quit();

let win: BrowserWindow | null = null;
let backend: Backend;

function send(channel: string, payload?: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(`moodix:${channel}`, payload);
}

/* ------------------------------------------------------------ IPC */
const windowCalls: Record<string, () => unknown> = {
  "window:minimize": () => win?.minimize(),
  "window:toggle-maximize": () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()),
  "window:close": () => win?.close(),
  "window:state": () => ({ maximized: !!win?.isMaximized() }),
};

function registerIpc() {
  for (const ch of backend.channels) {
    ipcMain.handle(`moodix:${ch}`, async (e, ...args) => {
      if (e.sender !== win?.webContents) throw new Error("Unknown sender");
      return backend.invoke(ch, args);
    });
  }
  for (const [ch, fn] of Object.entries(windowCalls)) {
    ipcMain.handle(`moodix:${ch}`, async (e) => {
      if (e.sender !== win?.webContents) throw new Error("Unknown sender");
      return fn();
    });
  }
}

/* ------------------------------------------------------------ window */
function createWindow() {
  const ui = session.fromPartition("moodix-ui"); // no "persist:" prefix → in memory only
  const allowed = (url: string) =>
    url.startsWith("file://") || url.startsWith("devtools://") || url.startsWith("data:") || url.startsWith("blob:") ||
    (!!DEV_URL && (url.startsWith(DEV_URL) || url.startsWith(DEV_URL.replace(/^http/, "ws"))));
  ui.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !allowed(d.url) }));
  ui.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ui.setSpellCheckerEnabled(false);

  win = new BrowserWindow({
    width: Number(process.env.MOODIX_WIDTH) || 1320,
    height: Number(process.env.MOODIX_HEIGHT) || 860,
    minWidth: 980, minHeight: 640, show: false, frame: false, title: "Moodix",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#ffffff",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      session: ui,
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
      webviewTag: false, navigateOnDragDrop: false,
      backgroundThrottling: !SHOT,
    },
  });
  const w = win;
  const state = () => send("window-state", { maximized: w.isMaximized() });
  w.on("maximize", state);
  w.on("unmaximize", state);
  w.once("ready-to-show", () => { if (!SHOT) w.show(); });
  w.on("closed", () => { win = null; });

  // Links don't open anything from inside the app. (Opening the system browser
  // would send traffic outside Tor, so it's only allowed when Tor is off.)
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url) && backend.torOff()) void shell.openExternal(url);
    return { action: "deny" };
  });
  const appUrl = DEV_URL || pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;
  w.webContents.on("will-navigate", (e, url) => { if (url.split("#")[0] !== appUrl.split("#")[0]) e.preventDefault(); });

  if (DEV_URL) void w.loadURL(DEV_URL + (ROUTE ? `#${ROUTE}` : ""));
  else void w.loadFile(path.join(__dirname, "..", "dist", "index.html"), ROUTE ? { hash: ROUTE } : undefined);

  // Test hook: run a setup script in a normal, visible window (used for real-input UI tests).
  if (process.env.MOODIX_RUN_JS && !SHOT) {
    w.webContents.once("did-finish-load", () => { void w.webContents.executeJavaScript(process.env.MOODIX_RUN_JS!).catch((e) => console.error("RUN_JS:", e)); });
  }

  if (SHOT) {
    // Capture runs use a hidden window, where CSS animations that start after load never advance.
    w.webContents.on("did-finish-load", () => void w.webContents.insertCSS("*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important; }"));
    w.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        let result: unknown;
        if (process.env.MOODIX_SHOT_JS) {
          result = await w.webContents.executeJavaScript(process.env.MOODIX_SHOT_JS).catch((e) => `SHOT_JS error: ${e}`);
          await new Promise((r) => setTimeout(r, Number(process.env.MOODIX_SHOT_SETTLE) || 3000));
        }
        const img = await w.webContents.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(SHOT, img.toPNG());
        if (process.env.MOODIX_SHOT_DUMP) {
          fs.writeFileSync(process.env.MOODIX_SHOT_DUMP, JSON.stringify({ result, ...(backend.debugDump() as object) }, null, 1));
        }
        app.quit();
      }, Number(process.env.MOODIX_SHOT_DELAY) || 3500);
    });
  }
}

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

if (hasLock) app.whenReady().then(async () => {
  backend = createBackend({
    userData: app.getPath("userData"),
    send,
    reloadUI: () => { if (win && !win.isDestroyed()) win.webContents.reload(); },
    findTor: () => findBundledTor(process.resourcesPath, path.join(__dirname, "..")),
    async saveBackup(file, suggestedName) {
      const r = await dialog.showSaveDialog(win!, { title: "Save encrypted backup", defaultPath: suggestedName, filters: [{ name: "Moodix vault", extensions: ["mdxvault"] }] });
      if (r.canceled || !r.filePath) return false;
      fs.copyFileSync(file, r.filePath);
      fs.chmodSync(r.filePath, 0o600);
      return true;
    },
    async pickBackup() {
      const r = await dialog.showOpenDialog(win!, { title: "Restore encrypted backup", properties: ["openFile"], filters: [{ name: "Moodix vault", extensions: ["mdxvault"] }] });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
  });
  registerIpc();
  // Older versions kept data in Chromium storage (plaintext). Wipe it.
  await session.defaultSession.clearStorageData().catch(() => undefined);
  session.defaultSession.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
  powerMonitor.on("lock-screen", () => backend.screenLocked("Locked with the screen"));
  powerMonitor.on("suspend", () => backend.screenLocked("Locked when the computer slept"));
  createWindow();
});

let quitting = false;
app.on("before-quit", (e) => {
  if (quitting || !backend) return;
  e.preventDefault();
  quitting = true;
  backend.shutdown().finally(() => app.quit());
});
app.on("window-all-closed", () => app.quit());
