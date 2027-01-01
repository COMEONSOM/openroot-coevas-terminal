import { contextBridge, ipcRenderer } from "electron";

console.log("✅ Preload script loaded");

contextBridge.exposeInMainWorld("electron", {
  openFolderDialog: async () => {
    return await ipcRenderer.invoke("open-folder-dialog");
  },
  selectAndValidateCookie: async (platform) => {
    return await ipcRenderer.invoke("select-and-validate-cookie", platform);
  },
  commitCookieImport: async (token, expectedPlatform) => {
    return await ipcRenderer.invoke("commit-cookie-import", token, expectedPlatform);
  },
  windowAction: async (action) => {
    return await ipcRenderer.invoke("window-action", action);
  },
  getUpdateState: async () => {
    return await ipcRenderer.invoke("updater:get-state");
  },
  checkForUpdates: async () => {
    return await ipcRenderer.invoke("updater:check");
  },
  downloadUpdate: async () => {
    return await ipcRenderer.invoke("updater:download");
  },
  installUpdate: async () => {
    return await ipcRenderer.invoke("updater:install");
  },
  dismissUpdateNotification: async () => {
    return await ipcRenderer.invoke("updater:dismiss");
  },
  openReleaseNotes: async (url) => {
    return await ipcRenderer.invoke("updater:open-release-notes", url);
  },
  onUpdateStatus: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("updater:status", listener);
    return () => ipcRenderer.removeListener("updater:status", listener);
  },
  onUpdateProgress: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("updater:progress", listener);
    return () => ipcRenderer.removeListener("updater:progress", listener);
  },
});
