import express from "express";
import { describe, expect, it } from "vitest";
import { clientLimiter, edgeLimiter } from "../clientIp";

async function withServer(limiter, run) {
  const app = express();
  app.set("trust proxy", 1);
  app.get("/", limiter, (_req, res) => res.json({}));
  const server = await new Promise((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
  const hit = async (headers) => (await fetch(`http://127.0.0.1:${server.address().port}/`, { headers })).status;
  try { await run(hit); } finally { server.close(); }
}

describe("rate limit keys", () => {
  it("counts each visitor separately behind the same proxy", () =>
    withServer(clientLimiter({ windowMs: 60000, max: 1 }), async (hit) => {
      const via = (ip) => ({ "x-forwarded-for": `${ip}, 76.76.21.9, 172.70.1.1`, "cf-connecting-ip": "76.76.21.9" });
      expect(await hit(via("103.1.1.1"))).toBe(200);
      expect(await hit(via("103.1.1.1"))).toBe(429);
      expect(await hit(via("103.1.1.2"))).toBe(200);
    }));
  it("still stops a caller that fakes a new address every time", () =>
    withServer(edgeLimiter({ windowMs: 60000, max: 2 }), async (hit) => {
      const fake = (n) => ({ "x-forwarded-for": `10.0.0.${n}, 45.1.1.1`, "cf-connecting-ip": "45.1.1.1" });
      expect(await hit(fake(1))).toBe(200);
      expect(await hit(fake(2))).toBe(200);
      expect(await hit(fake(3))).toBe(429);
    }));
});
