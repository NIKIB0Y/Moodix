/* Moodix — Electron main process (Linux desktop shell). */
const { app, BrowserWindow, ipcMain, nativeTheme, shell, session } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const SHOT = process.env.MOODIX_SCREENSHOT; // verification: capture a PNG of the window, then quit
const ROUTE = process.env.MOODIX_ROUTE || "";

// Native Wayland when available, X11 otherwise.
app.commandLine.appendSwitch("ozone-platform-hint", "auto");
app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
app.setName("Moodix");
// Verification/dev: run against a separate profile so the real one is untouched.
if (process.env.MOODIX_PROFILE) app.setPath("userData", process.env.MOODIX_PROFILE);

const hasLock = SHOT ? true : app.requestSingleInstanceLock();
if (!hasLock) app.quit();

let win;

function createWindow() {
  win = new BrowserWindow({
    width: Number(process.env.MOODIX_WIDTH) || 1320,
    height: Number(process.env.MOODIX_HEIGHT) || 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    frame: false,
    title: "Moodix",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#ffffff",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // Capture runs use a hidden window; keep its animations running so the shot is final.
      backgroundThrottling: !SHOT,
    },
  });

  const send = () => win && !win.isDestroyed() && win.webContents.send("window:state", { maximized: win.isMaximized() });
  win.on("maximize", send);
  win.on("unmaximize", send);
  win.once("ready-to-show", () => { if (!SHOT) win.show(); });

  // Never navigate the app window away; open https links in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // Only the app's own page may load (hash changes don't trigger this).
  const appUrl = DEV_URL || pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;
  win.webContents.on("will-navigate", (e, url) => {
    if (url.split("#")[0] !== appUrl.split("#")[0]) e.preventDefault();
  });

  if (DEV_URL) win.loadURL(DEV_URL + (ROUTE ? `#${ROUTE}` : ""));
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"), ROUTE ? { hash: ROUTE } : undefined);

  if (SHOT) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        // Optional: a script to run first (e.g. click "Explore with demo data"), then let it settle.
        if (process.env.MOODIX_SHOT_JS) {
          await win.webContents.executeJavaScript(process.env.MOODIX_SHOT_JS).catch((e) => console.error(e));
          await new Promise((r) => setTimeout(r, Number(process.env.MOODIX_SHOT_SETTLE) || 3000));
        }
        const img = await win.webContents.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(SHOT, img.toPNG());
        app.quit();
      }, Number(process.env.MOODIX_SHOT_DELAY) || 3500);
    });
  }
}

ipcMain.on("window:minimize", () => win?.minimize());
ipcMain.on("window:toggle-maximize", () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()));
ipcMain.on("window:close", () => win?.close());
ipcMain.handle("window:state", () => ({ maximized: !!win?.isMaximized() }));

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

if (hasLock) app.whenReady().then(() => {
  // No permissions are needed: deny camera, mic, geolocation, notifications etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => app.quit());
