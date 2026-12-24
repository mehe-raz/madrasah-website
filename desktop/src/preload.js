// The only bridge between the website and this computer. See client/src/lib/desktopCopy.ts
// and client/src/lib/localCamera.ts.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("madrasahDesktop", {
  saveUnsent: (json) => ipcRenderer.invoke("unsent:save", json),
  readUnsent: () => ipcRenderer.invoke("unsent:read"),
  camera: {
    find: (deviceId) => ipcRenderer.invoke("camera:find", deviceId),
    saveCode: (deviceId, code) => ipcRenderer.invoke("camera:code", deviceId, code),
    retryCode: (deviceId) => ipcRenderer.invoke("camera:retry", deviceId),
    open: (request) => ipcRenderer.invoke("camera:open", request),
    close: (id) => ipcRenderer.invoke("camera:close", id),
    onData: (listener) => {
      const forward = (_event, id, message) => listener(id, message);
      ipcRenderer.on("camera:data", forward);
      return () => ipcRenderer.removeListener("camera:data", forward);
    },
  },
  // client/src/lib/alarmSounds.ts
  alarms: {
    status: () => ipcRenderer.invoke("alarms:status"),
    setOn: (on) => ipcRenderer.invoke("alarms:on", on),
    setPlan: (plan) => ipcRenderer.invoke("alarms:plan", plan),
    saveSound: (key, bytes) => ipcRenderer.invoke("alarms:sound", key, bytes),
    stop: () => ipcRenderer.invoke("alarms:stop"),
    say: (request) => ipcRenderer.invoke("alarms:say", request),
  },
  // client/src/lib/peopleRecognition.ts
  people: (what, ...args) => ipcRenderer.invoke("people", what, ...args),
});
