/* Exposes a tiny, explicit API to the renderer. Nothing else crosses the bridge. */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("moodixDesktop", {
  platform: process.platform,
  minimize: () => ipcRenderer.send("window:minimize"),
  toggleMaximize: () => ipcRenderer.send("window:toggle-maximize"),
  close: () => ipcRenderer.send("window:close"),
  getState: () => ipcRenderer.invoke("window:state"),
  onState: (cb) => {
    const fn = (_e, s) => cb(s);
    ipcRenderer.on("window:state", fn);
    return () => ipcRenderer.removeListener("window:state", fn);
  },
});
