/** Plays an alarm in a hidden window, so that it sounds whatever page is open. */
const { BrowserWindow, powerSaveBlocker, session } = require("electron");

const PAGE = "data:text/html,<title>alarm</title>";
let win = null;
let blocker = null;

function stopPlaying() {
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

/** Again and again for so many seconds; the last time to its end, so that nobody is cut off in mid-sentence. */
async function play(bytes, seconds) {
  stopPlaying();
  const own = new BrowserWindow({
    show: false,
    webPreferences: { session: session.fromPartition("alarm"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" },
  });
  win = own;
  try {
    await own.loadURL(PAGE);
    await own.webContents.executeJavaScript(`(async () => {
      const sound = new Audio("data:audio/wav;base64,${Buffer.from(bytes).toString("base64")}");
      const until = Date.now() + ${Number(seconds)} * 1000;
      do {
        await sound.play();
        await new Promise((done, fail) => { sound.onended = done; sound.onerror = () => fail(new Error("sound")); });
      } while (Date.now() + sound.duration * 500 < until);
    })()`);
  } catch (err) {
    if (win === own) console.error("[alarm]", err.message);
  }
  if (win === own) stopPlaying();
}

/** A sleeping computer does not ring. */
function stayAwake(on) {
  if (on && blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
  else if (!on && blocker !== null) {
    powerSaveBlocker.stop(blocker);
    blocker = null;
  }
}

module.exports = { play, stopPlaying, stayAwake };
