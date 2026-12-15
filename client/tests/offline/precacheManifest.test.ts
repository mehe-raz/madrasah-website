// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import { buildPrecacheManifest, listVersion, type BundleItem } from "../../build-tools/precacheManifest.ts";

const RULES = {
  staff: { match: /[\\/]src[\\/](modules[\\/]|pages[\\/](Login|ResetPassword)\.tsx$)/ },
  guardian: { match: /[\\/]src[\\/]pages[\\/]guardian[\\/]/ },
};

const chunk = (fileName: string, extra: Partial<BundleItem> = {}): BundleItem => ({ type: "chunk", fileName, size: 1000, ...extra });
const asset = (fileName: string, size = 100): BundleItem => ({ type: "asset", fileName, size });

// A small bundle shaped like the real one: an entry that lazily imports every page,
// two vendor chunks, staff pages, guardian pages, a public page, a shared chunk.
function bundle(): BundleItem[] {
  return [
    chunk("assets/index-AAA.js", {
      isEntry: true,
      imports: ["assets/react-vendor-BBB.js"],
      dynamicImports: ["assets/Students-C1.js", "assets/Reports-C2.js", "assets/GuardianHome-G1.js", "assets/About-P1.js", "assets/Login-L1.js"],
    }),
    chunk("assets/react-vendor-BBB.js", { imports: [] }),
    chunk("assets/charts-DDD.js", { imports: ["assets/react-vendor-BBB.js"] }),
    chunk("assets/shared-S1.js", { imports: ["assets/react-vendor-BBB.js"] }),
    chunk("assets/Students-C1.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/modules/Students.tsx", imports: ["assets/index-AAA.js", "assets/shared-S1.js"] }),
    chunk("assets/Reports-C2.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/modules/Reports.tsx", imports: ["assets/index-AAA.js", "assets/charts-DDD.js"] }),
    chunk("assets/Login-L1.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/pages/Login.tsx", imports: ["assets/index-AAA.js"] }),
    chunk("assets/GuardianHome-G1.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/pages/guardian/GuardianDashboard.tsx", imports: ["assets/index-AAA.js", "assets/shared-S1.js"] }),
    chunk("assets/About-P1.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/pages/About.tsx", imports: ["assets/index-AAA.js"] }),
    asset("assets/index-XYZ.css", 500),
    asset("assets/font-Q.woff2", 200),
    asset("assets/photo-W.jpg", 99999),
  ];
}

test("each audience gets its own pages plus what they import", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  assert.ok(m.groups.staff.includes("/assets/Students-C1.js"));
  assert.ok(m.groups.staff.includes("/assets/Reports-C2.js"));
  assert.ok(m.groups.staff.includes("/assets/Login-L1.js"));
  assert.ok(m.groups.staff.includes("/assets/charts-DDD.js"), "a page's own imports come along");
  assert.ok(m.groups.staff.includes("/assets/shared-S1.js"));
  assert.ok(m.groups.guardian.includes("/assets/GuardianHome-G1.js"));
  assert.ok(m.groups.guardian.includes("/assets/shared-S1.js"));
});

test("a guardian phone does not download staff pages, and vice versa", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  assert.ok(!m.groups.guardian.includes("/assets/Students-C1.js"));
  assert.ok(!m.groups.guardian.includes("/assets/Reports-C2.js"));
  assert.ok(!m.groups.guardian.includes("/assets/charts-DDD.js"));
  assert.ok(!m.groups.staff.includes("/assets/GuardianHome-G1.js"));
});

test("public marketing pages are not precached, and the entry chunk is left to the shell cache", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  assert.ok(!m.files.includes("/assets/About-P1.js"));
  assert.ok(!m.files.includes("/assets/index-AAA.js"), "entry chunks are cached with index.html");
});

test("css and fonts go to every group; images do not", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  for (const g of ["staff", "guardian"]) {
    assert.ok(m.groups[g].includes("/assets/index-XYZ.css"));
    assert.ok(m.groups[g].includes("/assets/font-Q.woff2"));
    assert.ok(!m.groups[g].includes("/assets/photo-W.jpg"));
  }
});

test("the entry's dynamic imports do not pull every page into every group", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  assert.ok(!m.groups.guardian.includes("/assets/About-P1.js"));
});

test("a group whose pages cannot be recognised falls back to everything (never to nothing)", () => {
  const items = bundle().map((it) => (it.fileName.includes("GuardianHome") ? { ...it, facadeModuleId: null } : it));
  const m = buildPrecacheManifest(items, RULES);
  assert.deepEqual(m.fallback, ["guardian"]);
  assert.ok(m.groups.guardian.includes("/assets/GuardianHome-G1.js"));
  assert.ok(m.groups.guardian.includes("/assets/Students-C1.js"));
  assert.ok(m.groups.guardian.length >= m.groups.staff.length - 1);
});

test("byte totals, sorted unique files and a version that tracks the file list", () => {
  const m = buildPrecacheManifest(bundle(), RULES);
  assert.equal(m.bytes.all, m.files.reduce((sum, f) => sum + (bundle().find((b) => `/${b.fileName}` === f)?.size ?? 0), 0));
  assert.deepEqual(m.files, [...new Set(m.files)].sort());
  assert.equal(m.version, listVersion(m.files));
  const changed = bundle().concat(chunk("assets/New-Z9.js", { isDynamicEntry: true, facadeModuleId: "/app/client/src/modules/New.tsx", imports: [] }));
  assert.notEqual(buildPrecacheManifest(changed, RULES).version, m.version);
  assert.equal(listVersion(["/a", "/b"]), listVersion(["/b", "/a"]), "order does not matter");
});
