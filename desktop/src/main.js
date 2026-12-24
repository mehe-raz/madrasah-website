/**
 * Madrasah ERP for Windows: the same website in its own window. The site's own
 * offline system (service worker + IndexedDB) does the offline work, so every
 * website update reaches this app by itself. See docs/WINDOWS_APP.md.
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, safeStorage, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { siteFrom, isSite, mayNavigate, popupAction, mayUse } = require("./rules");
const { saveCopy, readCopy } = require("./unsentCopy");
const { createLocalCameras, createStore } = require("./localCameras");
const { startEngine, SCHEME_RULES } = require("./people/engine");
const { createPeopleStore } = require("./people/store");
const { createClasses } = require("./people/classes");
const { createRecognition } = require("./people");
const { createDesk } = require("./people/desk");
const { createAlarms } = require("./alarms");
const alarmPlayer = require("./alarmPlayer");

protocol.registerSchemesAsPrivileged([SCHEME_RULES]);

const site = siteFrom(process.argv);
// Staff open this program; someone still logged in goes straight on to their work.
const startPage = site + "/login";
let win = null;
let alarms = null;
let cameras = null;

// A second start only brings the first window forward: two at once would share one storage.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(start);
}
app.on("window-all-closed", () => app.quit());

function start() {
  app.setAppUserModelId("com.madrasaherp.desktop");
  const s = session.defaultSession;
  s.setPermissionRequestHandler((_wc, permission, done, details) => done(mayUse(permission, details.requestingUrl, site, details.mediaTypes)));
  s.setPermissionCheckHandler((_wc, permission, origin, details) => mayUse(permission, origin, site, [details.mediaType]));

  const file = path.join(app.getPath("userData"), "unsent-copy.bin");
  const fromSite = (event) => event.senderFrame && isSite(event.senderFrame.url, site);
  ipcMain.handle("unsent:save", (event, json) => fromSite(event) && saveCopy(file, json, safeStorage));
  ipcMain.handle("unsent:read", (event) => (fromSite(event) ? readCopy(file, safeStorage) : null));

  allowLocalCameras(fromSite);
  allowRecognition(fromSite);
  allowAlarms(fromSite);

  Menu.setApplicationMenu(buildMenu());
  createWindow();
}

/** Cameras on this network, for the site's camera page only. */
function allowLocalCameras(fromSite) {
  cameras = createLocalCameras({ store: createStore(path.join(app.getPath("userData"), "camera-codes.bin"), safeStorage) });
  const watched = new WeakSet();
  const isId = (v) => typeof v === "string" && /^[\w-]{1,64}$/.test(v);
  const forSite = (name, work) => ipcMain.handle(name, (event, ...args) => (fromSite(event) ? work(event, ...args) : null));

  forSite("camera:find", (_e, deviceId) => (isId(deviceId) ? cameras.find(deviceId) : null));
  forSite("camera:code", (_e, deviceId, code) => isId(deviceId) && typeof code === "string" && code.length <= 64 && cameras.saveCode(deviceId, code));
  forSite("camera:retry", (_e, deviceId) => isId(deviceId) && cameras.retryCode(deviceId));
  forSite("camera:close", (_e, id) => cameras.close(id));
  forSite("camera:open", (event, { deviceId, channel, quality }) => {
    if (!isId(deviceId)) return null;
    const page = event.sender;
    if (!watched.has(page)) {
      // A page that is left or reloaded does not say goodbye.
      watched.add(page);
      page.on("did-start-navigation", (e) => e.isMainFrame && !e.isSameDocument && cameras.closeAll());
      page.once("destroyed", () => cameras.closeAll());
    }
    return cameras.open({ deviceId, channel: Number(channel) || 0, quality }, (id, message) => {
      if (!page.isDestroyed()) page.send("camera:data", id, message);
    });
  });
}

/** The site's alarms on this computer's loudspeaker and, through it, the cameras'. */
function allowAlarms(fromSite) {
  alarms = createAlarms({ folder: path.join(app.getPath("userData"), "alarms"), ...alarmPlayer, say: cameras.say, sayNothing: cameras.sayNothing });
  const forSite = (name, work) => ipcMain.handle(name, (event, ...args) => (fromSite(event) ? work(...args) : null));
  forSite("alarms:status", () => alarms.status());
  forSite("alarms:on", (on) => alarms.setOn(on));
  forSite("alarms:plan", (plan) => (Array.isArray(plan?.alarms) && Array.isArray(plan.holidays) ? alarms.setPlan(plan) : null));
  forSite("alarms:sound", (key, bytes) => typeof key === "string" && bytes instanceof Uint8Array && alarms.saveSound(key, bytes));
  forSite("alarms:stop", () => alarms.stop());
  forSite("alarms:say", (request) => (/^[\w-]{1,64}$/.test(request?.deviceId ?? "") && typeof request.sound === "string" ? alarms.say(request) : null));
  setInterval(() => {
    try {
      alarms.check();
    } catch (err) {
      console.error("[alarm]", err.message);
    }
  }, 1000);
}

/** Recognising people (a trial, docs/PEOPLE_RECOGNITION.md). */
function allowRecognition(fromSite) {
  const people = createPeopleStore(path.join(app.getPath("userData"), "people"), safeStorage);
  const classes = createClasses(path.join(app.getPath("userData"), "classes"), safeStorage, () => alarms?.lessons() ?? []);
  const cameraStore = createStore(path.join(app.getPath("userData"), "camera-codes.bin"), safeStorage);
  const recognition = createRecognition({ people, classes, cameraStore, startEngine });
  // The website itself says who is logged in, not the page.
  const askSite = () => session.defaultSession.fetch(site + "/api/auth/me", { credentials: "include" });
  const desk = createDesk({ people, classes, recognition, askSite });
  ipcMain.handle("people", (event, what, ...args) => (fromSite(event) ? desk(what, args) : null));
  // The login is the only cookie of the site that pages cannot read.
  session.defaultSession.cookies.on("changed", (_event, cookie) => cookie.httpOnly && desk.newLogin());
  app.on("before-quit", () => recognition.stop());
  const forgetOld = () => {
    try {
      people.forgetOld();
      classes.forgetOld();
    } catch (err) {
      console.error("[people]", err.message);
    }
  };
  forgetOld();
  setInterval(forgetOld, 60 * 60_000);
  const goOn = () => recognition.sync().catch((err) => console.error("[people]", err.message));
  void goOn();
  setInterval(goOn, 10_000); // lessons begin and end
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 380,
    minHeight: 500,
    show: false,
    backgroundColor: "#f8fafc",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }, // minimised it still serves the cameras
  });
  win.maximize();
  win.show();
  win.on("closed", () => {
    win = null;
    // Print windows have no use without the main one.
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
  win.webContents.on("did-fail-load", (_e, code, _text, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) showNoInternet(); // -3 = replaced by another navigation
  });
  void win.loadURL(startPage).catch(() => {});
}

function showNoInternet() {
  const html = fs.readFileSync(path.join(__dirname, "offline.html"), "utf8").replace("__SITE__", startPage);
  void win?.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {});
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.on("will-navigate", (e) => {
    if (mayNavigate(e.url, site)) return;
    e.preventDefault();
    if (popupAction(e.url, site) === "browser") void shell.openExternal(e.url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    const action = popupAction(url, site);
    if (action === "browser") void shell.openExternal(url);
    if (action !== "allow") return { action: "deny" };
    return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
  });
});

function buildMenu() {
  const contents = () => BrowserWindow.getFocusedWindow()?.webContents;
  return Menu.buildFromTemplate([
    {
      label: "ফাইল",
      submenu: [
        { label: "স্টাফ লগইন", click: () => void win?.loadURL(startPage).catch(() => {}) },
        { label: "অ্যালার্ম থামান", click: () => alarms?.stop() },
        { label: "প্রিন্ট", accelerator: "Ctrl+P", click: () => contents()?.print() },
        { type: "separator" },
        { label: "বন্ধ করুন", accelerator: "Alt+F4", click: () => app.quit() },
      ],
    },
    {
      label: "সম্পাদনা",
      submenu: [
        { role: "undo", label: "আগের অবস্থা" },
        { role: "redo", label: "আবার করুন" },
        { type: "separator" },
        { role: "cut", label: "কাট" },
        { role: "copy", label: "কপি" },
        { role: "paste", label: "পেস্ট" },
        { role: "selectAll", label: "সব বাছুন" },
      ],
    },
    {
      label: "দেখা",
      submenu: [
        { label: "পেছনে যান", accelerator: "Alt+Left", click: () => win?.webContents.navigationHistory.goBack() },
        { label: "আবার লোড করুন", accelerator: "F5", click: () => win?.webContents.reload() },
        { type: "separator" },
        { role: "zoomIn", label: "বড় করুন", accelerator: "Ctrl+=" },
        { role: "zoomOut", label: "ছোট করুন" },
        { role: "resetZoom", label: "স্বাভাবিক মাপ" },
        { role: "togglefullscreen", label: "পুরো পর্দা" },
      ],
    },
    {
      label: "সাহায্য",
      submenu: [
        {
          label: "এই সফটওয়্যার সম্পর্কে",
          click: () =>
            void dialog.showMessageBox(win, {
              type: "info",
              title: "Madrasah ERP",
              message: `Madrasah ERP, সংস্করণ ${app.getVersion()}`,
              detail: "ওয়েবসাইট হালনাগাদ হলে এই সফটওয়্যারেও নিজে থেকে চলে আসে।",
            }),
        },
      ],
    },
  ]);
}
