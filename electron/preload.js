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
  }
});