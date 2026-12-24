// Is anybody using the site right now?
//
// Render's free server sleeps after 15 quiet minutes, so the camera alarms need
// it kept awake with /api/health (docs/CAMERA_GUIDE.md). But then the periodic
// jobs would also query the database all night, and Neon's free plan counts the
// hours the database is awake. So on Render, while nobody uses the site, each
// job runs only every 6 hours (before, the server slept and none ran at all).
const QUIET_AFTER_MS = 15 * 60 * 1000;
const QUIET_EVERY_MS = 6 * 60 * 60 * 1000;

let lastUse = Date.now();

function noteUse(req, _res, next) {
  // A device that serves the cameras asks all day whether anybody wants to watch.
  if (req.path !== "/api/health" && !req.path.startsWith("/api/camera-host/")) lastUse = Date.now();
  next();
}

const mustRun = (now, used, lastRun) => now - used < QUIET_AFTER_MS || now - lastRun >= QUIET_EVERY_MS;

/** Wraps the function given to setInterval. */
function sparingly(run) {
  if (!process.env.RENDER) return run;
  let lastRun = Date.now();
  return () => {
    if (!mustRun(Date.now(), lastUse, lastRun)) return undefined;
    lastRun = Date.now();
    return run();
  };
}

module.exports = { noteUse, sparingly, mustRun };
