/*
 * The only bridge between the UI and the main process. The UI can call a fixed
 * list of channels and listen to a fixed list of events. Every input is
 * validated again in the main process.
 */
const { contextBridge, ipcRenderer } = require("electron");

const CALLS = new Set([
  "vault:status", "vault:create", "vault:unlock", "vault:lock", "vault:change-password", "vault:erase", "vault:export", "vault:restore",
  "data:get", "data:settings", "data:checkin", "data:add-health", "data:demo", "data:onboarded",
  "accounts:add", "accounts:update", "accounts:remove",
  "garmin:connect", "garmin:mfa", "garmin:cancel-mfa", "garmin:disconnect",
  "sync:now", "net:retry", "net:test", "net:new-identity", "net:violations", "activity",
  "window:minimize", "window:toggle-maximize", "window:close", "window:state",
]);
const EVENTS = new Set(["snapshot", "net", "sync", "garmin-mfa", "violation", "error", "window-state"]);

contextBridge.exposeInMainWorld("moodix", {
  platform: process.platform,
  call: (channel, ...args) => {
    if (!CALLS.has(channel)) return Promise.reject(new Error(`Unknown call ${channel}`));
    return ipcRenderer.invoke(`moodix:${channel}`, ...args);
  },
  on: (event, cb) => {
    if (!EVENTS.has(event)) throw new Error(`Unknown event ${event}`);
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(`moodix:${event}`, fn);
    return () => ipcRenderer.removeListener(`moodix:${event}`, fn);
  },
});
