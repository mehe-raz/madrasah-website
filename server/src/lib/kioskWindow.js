// Whether the kiosk may show scans now. Times are "HH:MM" in Bangladesh;
// from > to means the window crosses midnight.
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const isClockTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

function isKioskOpen(from, to, now = new Date()) {
  if (!from || !to) return true;
  const time = clock.format(now);
  return from <= to ? time >= from && time <= to : time >= from || time <= to;
}

module.exports = { isKioskOpen, isClockTime };
