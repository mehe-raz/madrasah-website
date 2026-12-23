// Two people taking the same attendance sheet. The client sends only the rows it
// changed, each with `base`: the status it had on screen before the change.
// A row whose saved status is no longer that base was changed by someone else
// meanwhile: it is NOT saved but returned, and a person picks the right one.
// Rows without `base` (older app versions, "keep mine") are saved as before.
const ABSENT = "অনুপস্থিত";

/**
 * currentById: Map(id -> { name, status, entryTime, enrolled }).
 * "enrolled" = has a fingerprint/card: an absence without a punch may come from
 * lib/autoAbsent.js, and a person's mark always beats that.
 */
function splitByBase(records, idKey, currentById) {
  const save = [];
  const conflicts = [];
  for (const record of records) {
    const row = currentById.get(record[idKey]);
    const current = row?.status || "";
    const automatic = row?.enrolled && record.base === "" && current === ABSENT && !row.entryTime;
    if (record.base === undefined || current === record.base || current === record.status || automatic) {
      save.push(record);
    } else {
      conflicts.push({ id: record[idKey], name: row?.name || "", current, yours: record.status });
    }
  }
  return { save, conflicts };
}

module.exports = { splitByBase };
