// Machines that reached /iclock but were not let in: not registered, switched off
// or a wrong key. The devices page shows them to an Admin on the same network, so
// that nobody has to copy a serial number from a small screen
// (docs/MACHINE_SHOP_TEST.md). In memory only: useful for minutes, not for ever.
const KEEP_MS = 15 * 60 * 1000;
const MOST = 200;
const SERIAL = /^[A-Za-z0-9_-]{4,32}$/;

const refused = new Map(); // serial -> { network, at, why }

function noteRefused(serial, network, why, now = Date.now()) {
  if (!SERIAL.test(serial)) return;
  refused.delete(serial); // so that the oldest stays first
  refused.set(serial, { network, at: now, why });
  if (refused.size > MOST) refused.delete(refused.keys().next().value);
}

const noteAccepted = (serial) => refused.delete(serial);

/** Only those with the asker's own internet address: another institution's are not shown. */
function nearby(network, now = Date.now()) {
  return [...refused]
    .filter(([, r]) => r.network === network && now - r.at < KEEP_MS)
    .map(([serial, r]) => ({ serial, why: r.why, at: new Date(r.at).toISOString() }))
    .reverse();
}

module.exports = { noteRefused, noteAccepted, nearby, _refused: refused };
