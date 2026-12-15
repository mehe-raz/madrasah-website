// Disk-backed queue for punches that still have to reach the main server.
const fs = require("fs");

function createPunchQueue(file, send) {
  let items = [];
  try {
    items = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      // Keep the unreadable file for inspection instead of overwriting it.
      console.error("[bridge] pending file unreadable:", err.message);
      fs.renameSync(file, `${file}.${Date.now()}.bad`);
    }
  }

  const save = () => {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(items));
    fs.renameSync(`${file}.tmp`, file);
  };

  let busy = false;
  return {
    add(punches) {
      items.push(...punches);
      save();
    },
    // Sends oldest first; stops at the first failure and retries later.
    async flush() {
      if (busy) return;
      busy = true;
      try {
        while (items.length && (await send(items[0]))) {
          items.shift();
          save();
        }
      } finally {
        busy = false;
      }
    },
    size: () => items.length,
  };
}

module.exports = { createPunchQueue };
