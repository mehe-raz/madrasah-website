// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import {
  bodyToSend, classifyResponse, dataAge, diffForEdit, isEditConflict, isEditRequest, isSuperseded, mergeEditBodies,
  needsNewRequestId, oldestOf, skippedCount, sortOldestFirst,
  describeMismatch, forcedBody, mergeQueued, mismatchesIn, onlyRows,
} from "../../src/lib/syncPolicy.ts";

test("temporary trouble is kept, a real refusal is failed", () => {
  assert.equal(classifyResponse(201), "synced");
  assert.equal(classifyResponse(500), "retry");
  assert.equal(classifyResponse(503), "retry");
  assert.equal(classifyResponse(401), "stop");
  assert.equal(classifyResponse(429), "stop");
  assert.equal(classifyResponse(403, "CSRF token missing or invalid"), "stop");
  assert.equal(classifyResponse(403, "forbidden"), "failed");
  assert.equal(classifyResponse(409), "failed");
});

test("a new request id only after a definitive 4xx", () => {
  assert.equal(needsNewRequestId(409), true);
  assert.equal(needsNewRequestId(500), false);
  assert.equal(needsNewRequestId(401), false);
  assert.equal(needsNewRequestId(undefined), false);
});

test("entries are sent oldest first", () => {
  const out = sortOldestFirst([{ createdAt: "2026-12-02" }, { createdAt: "2026-12-01" }]);
  assert.equal(out[0].createdAt, "2026-12-01");
});

test("a newer sheet replaces an older one only when it covers all of it", () => {
  const sheet = (ids: number[], date = "2026-12-14") => ({ date, records: ids.map((studentId) => ({ studentId })) });
  assert.equal(isSuperseded("/attendance", sheet([1]), sheet([1, 2])), true);
  assert.equal(isSuperseded("/attendance", sheet([1, 3]), sheet([1, 2])), false);
  assert.equal(isSuperseded("/attendance", sheet([1], "2026-12-13"), sheet([1])), false);
  assert.equal(isSuperseded("/payments", sheet([1]), sheet([1])), false);
  const timed = { date: "2026-12-14", records: [{ studentId: 1, entryTime: "08:00" }] };
  assert.equal(isSuperseded("/attendance", timed, sheet([1])), false);
});

test("a queued fee carries the Bangladesh day it was collected", () => {
  // 19:00 UTC on 30 Nov is already 1 December in Dhaka
  assert.deepEqual(bodyToSend("/payments", { amount: 5 }, "2026-11-30T19:00:00.000Z"), { amount: 5, date: "2026-12-01" });
  assert.deepEqual(bodyToSend("/attendance", { a: 1 }, "2026-11-30T19:00:00.000Z"), { a: 1 });
});

test("newer marks or para replace the older queued ones", () => {
  const marks = (ids: number[], subjectName = "Math") => ({
    class: "one", examName: "final", year: "2026", subjectName, entries: ids.map((studentId) => ({ studentId })),
  });
  assert.equal(isSuperseded("/results/subject-batch", marks([1]), marks([1, 2], " math ")), true);
  assert.equal(isSuperseded("/results/subject-batch", marks([1, 3]), marks([1])), false);
  assert.equal(isSuperseded("/results/subject-batch", marks([1]), marks([1], "Bangla")), false);
  assert.equal(isSuperseded("/hifz/7/para", { para: 3 }, { para: 4 }), true);
  assert.equal(isSuperseded("/hifz/7/sabaq", { sabaq: "a" }, { sabaq: "b" }), false);
});

test("students left out of an accepted batch are counted", () => {
  assert.equal(skippedCount({ updated: [], skipped: [4, 5] }), 2);
  assert.equal(skippedCount({ ok: true }), 0);
  assert.equal(skippedCount(null), 0);
});

test("an offline edit carries only the changed fields and their old values", () => {
  const original = { name: "Karim", phone: "0171", fee: 500, documents: undefined };
  const shown = { name: "Karim", phone: "0171", fee: "500", documents: {} };
  const next = { name: "Karim", phone: "0188", fee: 500, documents: {}, studentPhoto: "" };
  const { changes, base } = diffForEdit(shown, next, original);
  assert.deepEqual(changes, { phone: "0188" });
  assert.deepEqual(base, { phone: "0171" });
});

test("photos are sent only when the record was loaded with them", () => {
  const withDocs = diffForEdit({ documents: { a: 1 } }, { documents: { a: 2 } }, { documents: { a: 1 } });
  assert.deepEqual(withDocs.changes, { documents: { a: 2 } });
  const without = diffForEdit({ documents: {} }, { documents: { a: 2 } }, {});
  assert.deepEqual(without.changes, {});
});

test("two offline edits of one record join; the oldest base is kept", () => {
  const merged = mergeEditBodies(
    { phone: "0188", _base: { phone: "0171" } },
    { phone: "0199", name: "Rahim", _base: { phone: "0188", name: "Karim" } }
  );
  assert.deepEqual(merged, { phone: "0199", name: "Rahim", _base: { phone: "0171", name: "Karim" } });
});

test("edit requests and conflicts are recognised", () => {
  assert.equal(isEditRequest("/students/7", "PATCH"), true);
  assert.equal(isEditRequest("/staff/3", "patch"), true);
  assert.equal(isEditRequest("/students/7/documents", "PATCH"), false);
  assert.equal(isEditRequest("/students", "POST"), false);
  const entry = { path: "/students/7", method: "PATCH", lastStatus: 409, body: { phone: "1", _base: { phone: "0" } } };
  assert.equal(isEditConflict(entry), true);
  assert.equal(isEditConflict({ ...entry, lastStatus: 400 }), false);
  assert.equal(isEditConflict({ ...entry, body: { phone: "1" } }), false);
  assert.deepEqual(forcedBody("/students/1", "PATCH", entry.body), { phone: "1" });
});

test("data age is shown in the largest sensible unit", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.deepEqual(dataAge("2026-12-14T11:30:00Z", now), { unit: "minute", count: 30 });
  assert.deepEqual(dataAge("2026-12-14T09:00:00Z", now), { unit: "hour", count: 3 });
  assert.deepEqual(dataAge("2026-12-11T12:00:00Z", now), { unit: "day", count: 3 });
  assert.deepEqual(dataAge("2026-12-14T13:00:00Z", now), { unit: "minute", count: 0 });
  assert.equal(oldestOf(["2026-12-14T10:00:00Z", "2026-12-12T10:00:00Z"]), "2026-12-12T10:00:00Z");
  assert.equal(oldestOf([]), null);
});

test("mine is right: each kind of entry drops only its own check", () => {
  assert.deepEqual(forcedBody("/attendance", "POST", { date: "d", records: [{ studentId: 1, status: "a", base: "" }] }), {
    date: "d", records: [{ studentId: 1, status: "a" }],
  });
  assert.deepEqual(forcedBody("/results/subject-batch", "POST", { entries: [], checkExisting: true }), { entries: [], checkExisting: false });
  assert.deepEqual(forcedBody("/students", "POST", { name: "R" }), { name: "R", confirmDuplicate: true });
  assert.deepEqual(forcedBody("/hifz/7/para", "PATCH", { para: 4, _base: { para: 3 } }), { para: 4 });
});

test("two offline saves of one sheet become one, keeping what was first on screen", () => {
  const a = { date: "d", records: [{ studentId: 1, status: "present", base: "" }, { studentId: 2, status: "late", base: "" }] };
  const b = { date: "d", records: [{ studentId: 1, status: "absent", base: "present" }, { studentId: 3, status: "late", base: "" }] };
  assert.deepEqual(mergeQueued("/attendance", "POST", a, b), {
    date: "d",
    records: [
      { studentId: 1, status: "absent", base: "" }, { studentId: 2, status: "late", base: "" }, { studentId: 3, status: "late", base: "" },
    ],
  });
  assert.equal(mergeQueued("/attendance", "POST", a, { ...b, date: "e" }), null);
  assert.deepEqual(mergeQueued("/hifz/7/para", "PATCH", { para: 4, _base: { para: 3 } }, { para: 5, _base: { para: 4 } }), { para: 5, _base: { para: 3 } });
});

test("two fees or two admissions are never joined", () => {
  assert.equal(mergeQueued("/payments", "POST", { studentId: 1, amount: 5 }, { studentId: 1, amount: 5 }), null);
  assert.equal(mergeQueued("/students", "POST", { name: "R" }, { name: "R" }), null);
});

test("marks of another subject stay separate", () => {
  const m = (subjectName: string, marks: number) => ({ class: "c", examName: "e", year: "y", subjectName, entries: [{ studentId: 1, marks }] });
  assert.equal(mergeQueued("/results/subject-batch", "POST", m("Math", 1), m("Bangla", 2)), null);
  assert.deepEqual((mergeQueued("/results/subject-batch", "POST", m("Math", 1), m("math ", 2)) as { entries: unknown }).entries, [{ studentId: 1, marks: 2 }]);
});

test("only the people who differ stay in the outbox", () => {
  const list = mismatchesIn({ ok: true, conflicts: [{ id: 2, name: "K", current: "absent", yours: "present" }] });
  assert.equal(list.length, 1);
  assert.deepEqual(mismatchesIn({ ok: true }), []);
  assert.deepEqual(onlyRows({ date: "d", records: [{ studentId: 1 }, { studentId: 2 }] }, [2]), { date: "d", records: [{ studentId: 2 }] });
  assert.equal(describeMismatch({ name: "K", current: "", yours: "x" }, { theirs: "T", yours: "Y" }), "K: T —, Y x");
});
