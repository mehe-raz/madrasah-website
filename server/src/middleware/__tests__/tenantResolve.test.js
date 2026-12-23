import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const registryDb = require("../../registryDb");
const pool = require("../../dbFailover").activePool();
const tenantResolve = require("../tenantResolve");

const institution = { id: 1, code: "abc", schema_name: "tenant_abc", status: "active", custom_domain: "school.example" };

function call(host) {
  return new Promise((resolve) => {
    const req = { path: "/api/x", hostname: host, get: (h) => (h === "host" ? host : undefined) };
    const res = { on() {}, status: (s) => ({ json: () => resolve({ status: s }) }) };
    tenantResolve(req, res, (err) => resolve({ err, tenant: req.tenant }));
  });
}

describe("remembering the institution", () => {
  let query;
  let status;
  beforeEach(() => {
    process.env.MULTI_TENANT_MODE = "true";
    status = "active";
    query = vi.spyOn(pool, "query").mockImplementation(async (sql, params) => {
      if (/^\s*UPDATE/.test(sql)) { status = params[0]; return { rows: [{}] }; }
      return { rows: params[0] === "school.example" ? [{ ...institution, status }] : [] };
    });
    vi.spyOn(pool, "connect").mockResolvedValue({ query: async () => ({ rows: [] }), release() {} });
  });

  it("asks once, never mixes hosts, and blocks a suspended institution at once", async () => {
    expect((await call("school.example")).tenant?.id).toBe(1);
    const asked = query.mock.calls.length;
    expect((await call("school.example")).tenant?.id).toBe(1);
    expect(query.mock.calls.length).toBe(asked);
    expect((await call("other.example")).status).toBe(404);
    await registryDb.updateStatus(1, "suspended");
    expect((await call("school.example")).status).toBe(403);
  });
});
