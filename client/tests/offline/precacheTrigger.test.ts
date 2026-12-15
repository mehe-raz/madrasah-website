// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import { canPrecacheNow, groupForOwner } from "../../src/lib/offlinePrecache.ts";
import { getStorageStatus, requestPersistentStorage } from "../../src/lib/storagePersistence.ts";

test("the audience follows the logged-in owner", () => {
  assert.equal(groupForOwner("staff:12"), "staff");
  assert.equal(groupForOwner("guardian:7"), "guardian");
  assert.equal(groupForOwner("someone-else"), null);
  assert.equal(groupForOwner(""), null);
});

test("pre-download only when online, off Data Saver and not on 2G", () => {
  assert.equal(canPrecacheNow({ online: true }), true);
  assert.equal(canPrecacheNow({ online: true, connection: { effectiveType: "4g" } }), true);
  assert.equal(canPrecacheNow({ online: false }), false);
  assert.equal(canPrecacheNow({ online: true, connection: { saveData: true } }), false);
  assert.equal(canPrecacheNow({ online: true, connection: { effectiveType: "2g" } }), false);
  assert.equal(canPrecacheNow({ online: true, connection: { effectiveType: "slow-2g" } }), false);
  assert.equal(canPrecacheNow({ online: true, connection: null }), true);
});

function fakeNavigator(storage: unknown) {
  Object.defineProperty(globalThis, "navigator", { value: { storage }, configurable: true });
}

test("storage status reports what the browser says, and survives a browser that says nothing", async () => {
  fakeNavigator({ persisted: async () => true, estimate: async () => ({ usage: 10, quota: 100 }) });
  assert.deepEqual(await getStorageStatus(), { persisted: true, usage: 10, quota: 100 });
  fakeNavigator(undefined);
  assert.deepEqual(await getStorageStatus(), { persisted: null, usage: null, quota: null });
  fakeNavigator({ persisted: async () => { throw new Error("x"); }, estimate: async () => { throw new Error("y"); } });
  assert.deepEqual(await getStorageStatus(), { persisted: null, usage: null, quota: null });
});

test("persistent storage is requested at most once per page load, and a refusal is harmless", async () => {
  let calls = 0;
  fakeNavigator({ persisted: async () => false, persist: async () => { calls += 1; return false; } });
  assert.equal(await requestPersistentStorage(), false);
  assert.equal(await requestPersistentStorage(), false);
  assert.equal(calls, 1);
});
