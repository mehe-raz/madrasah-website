// The only bridge between the website and this computer. See client/src/lib/desktopCopy.ts.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("madrasahDesktop", {
  saveUnsent: (json) => ipcRenderer.invoke("unsent:save", json),
  readUnsent: () => ipcRenderer.invoke("unsent:read"),
});
