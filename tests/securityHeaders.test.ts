import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import type { Request, Response } from "express";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { securityHeaders } from "../server/middleware/securityHeaders.ts";

// m6 [PICK]: the exact pinned CSP policy — zero inline style/script, no frames, self-only sources.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(closers.splice(0).map((c) => c())); });

async function start(): Promise<string> {
  const app = express();
  app.use(securityHeaders);
  app.get("/healthz", (_req: Request, res: Response) => { res.json({ ok: true }); });
  app.get("/api/ping", (_req: Request, res: Response) => { res.json({ ok: true }); });
  const s = app.listen(0, "127.0.0.1");
  closers.push(() => new Promise<void>((resolve) => { s.close(() => { resolve(); }); }));
  await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

test("m6: pinned CSP and X-Content-Type-Options: nosniff on every response", async () => {
  const base = await start();
  for (const p of ["/", "/api/ping", "/healthz"]) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.headers.get("content-security-policy"), CSP, `${p} must carry the pinned CSP policy`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${p} must set nosniff`);
  }
});

test("R2 cache policy: no-store on /api/* + /healthz, private,no-store on /api/files/{id}, none on static paths", async () => {
  const base = await start();
  for (const p of ["/api/ping", "/api/auth/me", "/healthz", "/api/does-not-exist"]) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.headers.get("cache-control"), "no-store", `${p} must be Cache-Control: no-store`);
  }
  const proxy = await fetch(`${base}/api/files/abcde12345`);
  assert.equal(proxy.headers.get("cache-control"), "private, no-store", "authenticated proxy bytes are never cacheable at any tier");
  for (const p of ["/api/files", "/api/files/"]) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.headers.get("cache-control"), "no-store", `${p} is JSON-list scope, not the proxy path`);
  }
  for (const p of ["/", "/app.css", "/driveplayer.js", "/plyr.svg"]) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.headers.get("cache-control"), null, `${p} must not receive a Cache-Control policy (express.static defaults)`);
  }
});

// --- T2 security-gate remediation (F-2: APPENDED; existing tests above untouched) ---
test("F-2: cache policy follows case-insensitive Express routing — case variants carry the same Cache-Control", async () => {
  const base = await start();
  const api = await fetch(`${base}/API/ping`);
  assert.equal(api.status, 200, "control: Express routes /API/ping case-insensitively");
  assert.equal(api.headers.get("cache-control"), "no-store", "case-variant API path must still carry no-store");
  const hz = await fetch(`${base}/HEALTHZ`);
  assert.equal(hz.headers.get("cache-control"), "no-store", "case-variant healthz must still carry no-store");
  const proxy = await fetch(`${base}/API/Files/abcde12345`);
  assert.equal(proxy.headers.get("cache-control"), "private, no-store", "case-variant proxy path must still carry private, no-store");
  const stat = await fetch(`${base}/APP.CSS`);
  assert.equal(stat.headers.get("cache-control"), null, "case-variant static path still gets no cache policy");
});
