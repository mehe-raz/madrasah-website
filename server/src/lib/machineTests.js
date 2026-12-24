// Machines tried in the shop with the Android app (docs/MACHINE_SHOP_TEST.md):
// how well each one suits us, and the text that is handed on for advice.
const db = require("../db");

/**
 * BEST   sends by itself over HTTPS: nothing else needed, no cost
 * HTTP   sends by itself, but only plain HTTP: needs something in between
 * DIRECT only answers when asked: a phone or computer must stay beside it
 * CHECK  not tried to the end, or the internet was away: try again
 * NONE   the phone could not talk to it at all
 */
const GRADES = ["BEST", "HTTP", "DIRECT", "CHECK", "NONE"];

function gradeOf(facts = {}) {
  const { internet, ip, url } = facts;
  if (internet === "yes") return "BEST";
  if (ip === "yes" || url === "yes") return "HTTP";
  if (!facts.connected) return "NONE";
  // A machine that does not even call the phone beside it cannot call the internet.
  if (ip === "no" || url === "no") return "DIRECT";
  if (facts.noServerSetting) return "DIRECT";
  return "CHECK";
}

/** Best first; among equals the one that does more, then the cheaper one. */
function ranked(rows) {
  const does = ({ facts }) => (facts.finger === "yes") + (facts.door === "yes") + (facts.live === true);
  const price = (r) => r.price ?? Infinity;
  return rows
    .map((r) => ({ ...r, grade: gradeOf(r.facts) }))
    .sort((a, b) => GRADES.indexOf(a.grade) - GRADES.indexOf(b.grade) || does(b) - does(a) || (price(a) < price(b) ? -1 : price(a) > price(b) ? 1 : b.id - a.id));
}

/** What the app sent, again and again while a test goes on: the newest wins, but what a person typed on the site stays. */
function save(test) {
  return db.run(
    `INSERT INTO machine_tests ("testId", serial, model, shop, price, note, facts, report)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT ("testId") DO UPDATE SET serial = $2, model = $3,
       shop = COALESCE(NULLIF($4, ''), machine_tests.shop), price = COALESCE($5, machine_tests.price),
       note = COALESCE(NULLIF($6, ''), machine_tests.note), facts = $7, report = $8, "updatedAt" = now()`,
    [test.testId, test.serial, test.model, test.shop, test.price ?? null, test.note, JSON.stringify(test.facts), test.report]
  );
}

const list = async (columns = "") =>
  ranked(await db.all(`SELECT id, serial, model, shop, price, note, facts, "createdAt"${columns} FROM machine_tests ORDER BY id DESC LIMIT 100`));

// A machine proves who it is with its serial number, so it is not handed on whole.
const hide = (serial) => (serial.length > 8 ? `${serial.slice(0, 3)}…${serial.slice(-4)}` : "…");

/** For whoever gives advice: everything, readable, without whole serial numbers. */
function exportText(rows) {
  const parts = rows.map((r, i) => {
    const facts = Object.entries(r.facts).map(([k, v]) => `${k}: ${v !== null && typeof v === "object" ? JSON.stringify(v) : v}`);
    const text = [
      `=== ${i + 1}. ${r.model || "?"} | ${r.grade} | serial ${r.serial || "?"} | ${new Date(r.createdAt).toISOString()}`,
      `shop: ${r.shop || "-"} | price: ${r.price ?? "-"} | note: ${r.note || "-"}`,
      ...facts,
      "--- report",
      r.report.trim(),
    ].join("\n");
    return r.serial ? text.replaceAll(r.serial, hide(r.serial)) : text;
  });
  return `Madrasah ERP machine tests: ${rows.length}\n\n${parts.join("\n\n")}\n`;
}

module.exports = { GRADES, gradeOf, ranked, save, list, exportText };
