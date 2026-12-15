// public/sw.js-কে নকল Cache/fetch-এর ভেতরে সত্যি চালিয়ে দেখে: কী নামে, কী বাদ যায়, কী মোছে।
// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const SW_SOURCE = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "public", "sw.js"), "utf8");

type Listener = (event: Record<string, unknown>) => void;

function fakeResponse(body: string, type = "application/javascript", ok = true) {
  return { ok, status: ok ? 200 : 404, headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? type : null) }, body, json: async () => JSON.parse(body), clone() { return fakeResponse(body, type, ok); } };
}

const keyOf = (r: unknown) => (typeof r === "string" ? r : new URL((r as { url: string }).url, "https://x.test").pathname);

function fakeCaches() {
  const stores = new Map<string, Map<string, ReturnType<typeof fakeResponse>>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const s = stores.get(name)!;
    return {
      match: async (r: unknown) => s.get(keyOf(r)),
      put: async (r: unknown, res: ReturnType<typeof fakeResponse>) => void s.set(keyOf(r), res),
      delete: async (r: unknown) => s.delete(keyOf(r)),
      keys: async () => [...s.keys()].map((url) => ({ url: `https://x.test${url}` })),
    };
  };
  return { stores, api: { open, keys: async () => [...stores.keys()], delete: async (n: string) => stores.delete(n), match: async () => undefined } };
}

function boot(network: Record<string, ReturnType<typeof fakeResponse> | "fail">) {
  const listeners: Record<string, Listener> = {};
  const fetched: string[] = [];
  const { stores, api } = fakeCaches();
  const self = {
    location: { origin: "https://x.test" },
    addEventListener: (name: string, fn: Listener) => void (listeners[name] = fn),
    clients: { claim: () => {} },
    skipWaiting: () => {},
  };
  const fetchFn = async (input: unknown) => {
    const p = keyOf(input);
    fetched.push(p);
    const r = network[p];
    if (!r || r === "fail") throw new Error("network down");
    return r;
  };
  vm.runInNewContext(SW_SOURCE, { self, caches: api, fetch: fetchFn, URL, Promise, console, Response: class {}, Request: class {} });
  const send = async (data: unknown) => {
    const waits: Promise<unknown>[] = [];
    listeners.message({ data, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
    await Promise.all(waits);
  };
  return { stores, fetched, send, listeners };
}

const MANIFEST = {
  version: "v1",
  files: ["/assets/a.js", "/assets/b.js", "/assets/g.js", "/assets/s.css"],
  groups: { staff: ["/assets/a.js", "/assets/b.js", "/assets/s.css"], guardian: ["/assets/g.js", "/assets/s.css"] },
  bytes: { staff: 3000, guardian: 2000, all: 4000 },
};
const net = (extra: Record<string, ReturnType<typeof fakeResponse> | "fail"> = {}) => ({
  "/precache-manifest.json": fakeResponse(JSON.stringify(MANIFEST), "application/json"),
  "/assets/a.js": fakeResponse("a"),
  "/assets/b.js": fakeResponse("b"),
  "/assets/g.js": fakeResponse("g"),
  "/assets/s.css": fakeResponse("css", "text/css"),
  ...extra,
});

test("downloads exactly the audience's files into the protected precache", async () => {
  const sw = boot(net());
  await sw.send({ type: "PRECACHE", group: "staff" });
  const pre = sw.stores.get("madrasah-erp-precache-v1")!;
  assert.deepEqual([...pre.keys()].sort(), ["/assets/a.js", "/assets/b.js", "/assets/s.css"]);
  assert.ok(!sw.fetched.includes("/assets/g.js"), "guardian-only file must not be downloaded for staff");
});

test("a second run downloads nothing again (data saver)", async () => {
  const sw = boot(net());
  await sw.send({ type: "PRECACHE", group: "staff" });
  sw.fetched.length = 0;
  await sw.send({ type: "PRECACHE", group: "staff" });
  assert.deepEqual(sw.fetched, ["/precache-manifest.json"]);
});

test("a file already cached at runtime is reused, not downloaded again", async () => {
  const sw = boot(net());
  const runtime = new Map([["/assets/a.js", fakeResponse("old-a")]]);
  sw.stores.set("madrasah-erp-assets-v2", runtime);
  await sw.send({ type: "PRECACHE", group: "staff" });
  assert.ok(!sw.fetched.includes("/assets/a.js"));
  assert.equal(sw.stores.get("madrasah-erp-precache-v1")!.get("/assets/a.js")!.body, "old-a");
});

test("after a COMPLETE download, files of an older deploy are removed but the other audience's are kept", async () => {
  const sw = boot(net());
  sw.stores.set("madrasah-erp-precache-v1", new Map([["/assets/old-gone.js", fakeResponse("x")], ["/assets/g.js", fakeResponse("g")]]));
  await sw.send({ type: "PRECACHE", group: "staff" });
  const keys = [...sw.stores.get("madrasah-erp-precache-v1")!.keys()];
  assert.ok(!keys.includes("/assets/old-gone.js"));
  assert.ok(keys.includes("/assets/g.js"), "guardian file is still in the build's list, so it stays");
});

test("a failed download keeps what it has and does NOT delete anything", async () => {
  const sw = boot(net({ "/assets/b.js": "fail" }));
  sw.stores.set("madrasah-erp-precache-v1", new Map([["/assets/old-gone.js", fakeResponse("x")]]));
  await sw.send({ type: "PRECACHE", group: "staff" });
  const keys = [...sw.stores.get("madrasah-erp-precache-v1")!.keys()];
  assert.ok(keys.includes("/assets/a.js"));
  assert.ok(!keys.includes("/assets/b.js"));
  assert.ok(keys.includes("/assets/old-gone.js"), "pruning waits for a complete download");
});

test("an HTML error page is never stored as a script", async () => {
  const sw = boot(net({ "/assets/a.js": fakeResponse("<html>", "text/html") }));
  await sw.send({ type: "PRECACHE", group: "staff" });
  assert.ok(!sw.stores.get("madrasah-erp-precache-v1")!.has("/assets/a.js"));
});

test("a group over the size limit is skipped entirely", async () => {
  const big = { ...MANIFEST, bytes: { staff: 30 * 1024 * 1024, guardian: 1, all: 1 } };
  const sw = boot(net({ "/precache-manifest.json": fakeResponse(JSON.stringify(big), "application/json") }));
  await sw.send({ type: "PRECACHE", group: "staff" });
  assert.deepEqual(sw.fetched, ["/precache-manifest.json"]);
});

test("offline or missing manifest does nothing and does not throw", async () => {
  await boot({ "/precache-manifest.json": "fail" }).send({ type: "PRECACHE", group: "staff" });
  await boot({ "/precache-manifest.json": fakeResponse("nf", "text/plain", false) }).send({ type: "PRECACHE", group: "staff" });
});

test("only the two known audiences are accepted; paths outside /assets/ are ignored", async () => {
  const sw = boot(net());
  await sw.send({ type: "PRECACHE", group: "everyone" });
  assert.deepEqual(sw.fetched, []);
  const evil = { ...MANIFEST, groups: { staff: ["/api/secret", "https://evil.test/x.js", "/assets/a.js"], guardian: [] } };
  const sw2 = boot(net({ "/precache-manifest.json": fakeResponse(JSON.stringify(evil), "application/json") }));
  await sw2.send({ type: "PRECACHE", group: "staff" });
  assert.deepEqual([...sw2.stores.get("madrasah-erp-precache-v1")!.keys()], ["/assets/a.js"]);
});

test("the activate step keeps the precache cache (and drops unknown old ones)", async () => {
  const sw = boot(net());
  for (const n of ["madrasah-erp-precache-v1", "madrasah-erp-shell-v2", "madrasah-erp-assets-v2", "madrasah-erp-assets-v1"]) sw.stores.set(n, new Map());
  const waits: Promise<unknown>[] = [];
  sw.listeners.activate({ waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual([...sw.stores.keys()].sort(), ["madrasah-erp-assets-v2", "madrasah-erp-precache-v1", "madrasah-erp-shell-v2"]);
});

async function requestAsset(sw: ReturnType<typeof boot>, pathname: string) {
  let answer: Promise<unknown> | undefined;
  const waits: Promise<unknown>[] = [];
  sw.listeners.fetch({
    request: { method: "GET", url: `https://x.test${pathname}`, mode: "no-cors", destination: "script" },
    respondWith: (p: Promise<unknown>) => void (answer = p),
    waitUntil: (p: Promise<unknown>) => void waits.push(p),
  });
  const res = (await answer) as ReturnType<typeof fakeResponse>;
  await Promise.all(waits);
  return res;
}

test("a precached page chunk is served with no network trip at all", async () => {
  const sw = boot(net());
  await sw.send({ type: "PRECACHE", group: "staff" });
  sw.fetched.length = 0;
  const res = await requestAsset(sw, "/assets/b.js");
  assert.equal(res.body, "b");
  assert.deepEqual(sw.fetched, [], "content-hashed files never need revalidation");
});

test("a chunk that was never stored is fetched from the network and then kept", async () => {
  const sw = boot(net());
  const res = await requestAsset(sw, "/assets/a.js");
  assert.equal(res.body, "a");
  assert.deepEqual(sw.fetched, ["/assets/a.js"]);
  assert.ok(sw.stores.get("madrasah-erp-assets-v2")!.has("/assets/a.js"));
});
