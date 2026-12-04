/**
 * Bridge for the first-launch setup screen (desktop/setup.html) only.
 * Pages of the local server get nothing from here.
 */
const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("setup", {
    info: () => ipcRenderer.invoke("setup:info"),
    start: () => ipcRenderer.invoke("setup:start"),
    skip: () => ipcRenderer.invoke("setup:skip"),
    openFolder: () => ipcRenderer.invoke("setup:open-folder"),
    onProgress: callback => ipcRenderer.on("setup:progress", (_event, data) => callback(data)),
  });
}
