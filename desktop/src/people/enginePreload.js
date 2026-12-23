// The hidden window's only way in and out (engine.mjs).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("engine", {
  readModel: (name) => ipcRenderer.invoke("engine:model", name),
  onVideo: (listener) => ipcRenderer.on("engine:video", (_e, id, message) => listener(id, message)),
  onAsk: (listener) => ipcRenderer.on("engine:ask", (_e, id, from) => listener(id, from)),
  answer: (id, result) => ipcRenderer.send("engine:answer", id, result),
  seen: (id, result) => ipcRenderer.send("engine:seen", id, result),
  report: (id, state, detail) => ipcRenderer.send("engine:report", id, state, detail),
});
