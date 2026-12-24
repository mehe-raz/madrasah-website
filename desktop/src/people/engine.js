/** Starts the hidden window of engine.mjs and talks to it. */
const { BrowserWindow, ipcMain, session } = require("electron");
const fs = require("fs");
const path = require("path");
const { MODELS, readModel } = require("./models");

const SCHEME = "people";
const HOME = `${SCHEME}://engine/`;
const PHOTO_MS = 60_000;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm" };
// All the hidden window may load. "ort" is Microsoft's onnxruntime-web, which runs the models;
// "hevc" is hevc.js, which reads H.265 video. The Setup puts them in ./ort and ./hevc (package.json, "build").
const folderOf = (name, inPackages) => [path.join(__dirname, name), path.join(__dirname, "../../node_modules", inPackages)].find((folder) => fs.existsSync(folder)) ?? "";
const ORT = folderOf("ort", "onnxruntime-web/dist");
const HEVC = folderOf("hevc", "@hevcjs/core/dist");
// decoder-entry.js loads one file more, whose name changes with the version.
const hevcParts = HEVC ? fs.readdirSync(HEVC).filter((name) => /^(decoder-entry|chunk-\w+)\.js$/.test(name)) : [];
const FILES = {
  "/engine.html": path.join(__dirname, "engine.html"),
  "/engine.mjs": path.join(__dirname, "engine.mjs"),
  "/hevc.mjs": path.join(__dirname, "hevc.mjs"),
  "/vision.mjs": path.join(__dirname, "vision.mjs"),
  ...Object.fromEntries(hevcParts.map((name) => [`/hevc/${name}`, path.join(HEVC, name)])),
  "/hevc/hevc-decode.js": path.join(HEVC, "wasm/hevc-decode.js"),
  "/hevc/hevc-decode.wasm": path.join(HEVC, "wasm/hevc-decode.wasm"),
  "/ort/ort.wasm.min.mjs": path.join(ORT, "ort.wasm.min.mjs"),
  "/ort/ort-wasm-simd-threaded.mjs": path.join(ORT, "ort-wasm-simd-threaded.mjs"),
  "/ort/ort-wasm-simd-threaded.wasm": path.join(ORT, "ort-wasm-simd-threaded.wasm"),
};

/** Must be told to Electron before the program is ready. */
const SCHEME_RULES = { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } };

/** onSeen(cameraId, result), onState(cameraId or null, state) */
async function startEngine({ onSeen, onState }) {
  const own = session.fromPartition("people-engine"); // kept in memory only
  if (!own.protocol.isProtocolHandled(SCHEME)) {
    own.protocol.handle(SCHEME, async (request) => {
      const file = FILES[new URL(request.url).pathname];
      if (!file) return new Response("", { status: 404 });
      return new Response(await fs.promises.readFile(file), {
        headers: {
          "content-type": TYPES[path.extname(file)],
          // Lets the models use two processor cores.
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
          "content-security-policy": "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'",
        },
      });
    });
    // People's faces are in this window: nothing in it can reach the internet.
    own.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(people|blob|devtools):/.test(details.url) }));
    own.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  }

  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, "enginePreload.js"), session: own, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const page = win.webContents;
  const asked = new Map();
  let nextAsk = 0;
  const only = (work) => (event, ...args) => (event.sender === page ? work(...args) : null);
  const listeners = {
    "engine:seen": only(onSeen),
    "engine:report": only((id, state, detail) => {
      if (detail) console.error("[people]", detail);
      onState(id, state);
    }),
    "engine:answer": only((id, result) => {
      asked.get(id)?.(result);
      asked.delete(id);
    }),
  };
  for (const [name, listener] of Object.entries(listeners)) ipcMain.on(name, listener);
  ipcMain.handle("engine:model", (event, name) => (event.sender === page && Object.hasOwn(MODELS, name) ? readModel(name) : null));

  let over = false;
  const stop = () => {
    if (over) return;
    over = true;
    for (const [name, listener] of Object.entries(listeners)) ipcMain.off(name, listener);
    ipcMain.removeHandler("engine:model");
    for (const done of asked.values()) done({ error: "STOPPED" });
    if (!win.isDestroyed()) win.destroy();
  };
  const died = () => {
    if (over) return;
    stop();
    onState(null, "ENGINE_FAILED");
  };
  page.on("render-process-gone", died);
  win.on("closed", died);
  await win.loadURL(HOME + "engine.html");

  return {
    video: (id, message) => !over && page.send("engine:video", id, message),
    /** Who is in this photo (its bytes), or in what this camera (its id) shows now? */
    ask: (from) =>
      new Promise((resolve) => {
        if (over) return resolve({ error: "STOPPED" });
        const id = ++nextAsk;
        const timer = setTimeout(() => {
          asked.delete(id);
          resolve({ error: "NO_PICTURE" });
        }, PHOTO_MS);
        asked.set(id, (result) => {
          clearTimeout(timer);
          resolve(result);
        });
        page.send("engine:ask", id, from);
      }),
    stop,
  };
}

module.exports = { startEngine, SCHEME_RULES };
