import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { MockAgent, setGlobalDispatcher } from "undici";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { proxiedBytes } from "../server/proxyRange.ts";
import { validateFileId } from "../server/routes/files.ts";
import { createHealthzRouter } from "../server/routes/healthz.ts"; // n2 module pin (RED TS2307); /healthz behavior asserted through createApp below
import { signSession } from "../server/session.ts";
import type { TokenStore } from "../server/tokenStore.ts";

const KEY = Buffer.alloc(32, 7);
const ID = "vid-abc123"; // must match ^[A-Za-z0-9_-]{5,}$
const TOK = "ya29.PROXY-TOKEN-1";
type GetToken = (opts?: { forceRefresh?: boolean }) => Promise<string>;
type Up = (q: IncomingMessage, s: ServerResponse) => void;
const reqs: Array<{ m: string; u: string; h: IncomingHttpHeaders }> = []; // upstream call counter (fetch counter, socket level)
const failLoud: Up = (_q, s) => { s.statusCode = 500; s.end(); }; // any unexpected upstream dispatch fails loudly
let up: Up = failLoud;
const fakeDrive = createServer((q, s) => { reqs.push({ m: q.method ?? "", u: q.url ?? "", h: q.headers }); up(q, s); });
let drive = ""; // GOOGLE_API_BASE: the app's ONLY upstream (loopback fake Drive)
const cleanups: Array<() => Promise<void>> = [];
let mock: MockAgent;

before(async () => {
  fakeDrive.listen(0, "127.0.0.1");
  await once(fakeDrive, "listening");
  drive = `http://127.0.0.1:${(fakeDrive.address() as AddressInfo).port}`;
  // M1 global-fetch patch: loopback test traffic passes through; ANY non-loopback egress hard-fails (never real Google).
  mock = new MockAgent();
  mock.enableNetConnect((h: string) => String(h).includes("127.0.0.1"));
  setGlobalDispatcher(mock);
});
after(async () => {
  await mock.close();
  fakeDrive.closeAllConnections(); // verified: closeAllConnections+close = 0ms (plain close waits on pooled sockets)
  await new Promise<void>((r) => fakeDrive.close(() => r()));
});
afterEach(async () => {
  up = failLoud;
  reqs.length = 0;
  while (cleanups.length) await cleanups.pop()!();
});

async function startApp(getAccessToken: GetToken = async () => TOK): Promise<{ base: string; cookie: string }> {
  const cfg = loadConfig({ PATH: process.env.PATH, DP_SESSION_KEY: KEY.toString("base64"), DRIVEPLAYER_TOKEN_KEY: KEY.toString("base64"), PORT: "3000", GOOGLE_API_BASE: drive });
  const deps = { cfg, tokenStore: {} as TokenStore, getAccessToken }; // C-07 seam: getAccessToken injected into createApp deps
  const s = createApp(deps).listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }));
  await once(s, "listening");
  const cookie = `dp_session=${signSession({ email: "u@x.test", exp: Math.floor(Date.now() / 1000) + 3600 }, cfg.sessionKey)}`;
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, cookie };
}
async function poll(fn: () => boolean, ms: number): Promise<boolean> {
  const t0 = Date.now();
  for (;;) { if (fn()) return true; if (Date.now() - t0 >= ms) return false; await new Promise((r) => setTimeout(r, 25)); } // condition polling, never a blind sleep
}
/** Direct unit seam for H-04: drive validateFileId with a permissive fake res (records status/body). */
function vfid(fileId: string): { status: number | "next" | "pending"; body: unknown } {
  const out: { status: number | "next" | "pending"; body: unknown } = { status: "pending", body: undefined };
  const res = { status(c: number) { out.status = c; return res; }, json(b: unknown) { out.body = b; return res; }, send(b: unknown) { out.body = b; return res; }, end() { return res; } };
  validateFileId({ params: { fileId } } as never, res as never, () => { out.status = "next"; });
  return out;
}

test("C-08 auth-before-validation: unauth ⇒ 401 (not 400, zero upstream); auth+1-char id ⇒ 400 bad_request; auth+valid id ⇒ proxy proceeds", async () => {
  up = (_q, s) => { s.statusCode = 200; s.end("DATA"); };
  const { base, cookie } = await startApp();
  assert.equal((await fetch(`${base}/api/files/${ID}`)).status, 401, "requireAuth runs BEFORE fileId validation: 401, never 400");
  assert.equal(reqs.length, 0, "unauthenticated request dispatches ZERO upstream calls");
  const bad = await fetch(`${base}/api/files/x`, { headers: { cookie } }); // 1 char ⇒ fails ^[A-Za-z0-9_-]{5,}$
  assert.equal(bad.status, 400, "authenticated invalid id ⇒ 400");
  assert.deepEqual(await bad.json(), { error: "bad_request" }, "400 body is exactly {error:bad_request}");
  assert.equal(reqs.length, 0, "validation failure dispatches ZERO upstream calls");
  const ok = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(ok.status, 200, "authenticated valid id ⇒ proxy proceeds");
  assert.equal(await ok.text(), "DATA", "upstream bytes delivered verbatim");
  assert.equal(reqs[0].u, `/drive/v3/files/${ID}?alt=media`, "H-04: upstream URL built via new URL()+searchParams.set(alt=media)");
});

test("H-04: id must match ^[A-Za-z0-9_-]{5,}$ — %2F, ..%2F, ?alt=, quote/newline smuggles ⇒ 400 with zero upstream; 5-char boundary proxies", async () => {
  up = (_q, s) => { s.statusCode = 200; s.end("DATA"); };
  const { base, cookie } = await startApp();
  for (const bad of ["abcd", "a%2Fb-cd", "..%2Fabcdef", "abc%3Falt%3Devil", "abc%22%0Ax-end"]) {
    const r = await fetch(`${base}/api/files/${bad}`, { headers: { cookie } });
    assert.equal(r.status, 400, `payload ${JSON.stringify(bad)} must be rejected with 400`);
  }
  assert.equal(reqs.length, 0, "zero upstream calls for every rejected id");
  const five = await fetch(`${base}/api/files/abcde`, { headers: { cookie } });
  assert.equal(five.status, 200, "5-char boundary id passes validation and proxies");
  assert.equal(reqs.length, 1, "exactly one upstream dispatch for the valid boundary id");
});

test("H-04 unit: validateFileId enforces the regex (4/5-char boundary, charset violations → 400 bad_request)", () => {
  assert.equal(vfid("abcde").status, "next", "5 chars pass validation (handler proceeds)");
  assert.equal(vfid("abcd").status, 400, "4 chars rejected 400 (lower boundary)");
  assert.deepEqual(vfid("abcd").body, { error: "bad_request" }, "400 body is exactly {error:bad_request}");
  assert.equal(vfid("ab/cd").status, 400, "slash rejected");
  assert.equal(vfid("abc.de").status, 400, "dot (path-traversal seed) rejected");
  assert.equal(vfid("ab cd!").status, 400, "space/punctuation outside the charset rejected");
});

test("H-03 verbatim status: upstream 206 copied verbatim (never synthesized), upstream 200 stays 200, Content-Range/Length passthrough", async () => {
  const { base, cookie } = await startApp();
  up = (_q, s) => { s.statusCode = 206; s.setHeader("content-range", "bytes 0-3/100"); s.setHeader("content-length", "4"); s.end("ABCD"); };
  const r206 = await fetch(`${base}/api/files/${ID}`, { headers: { cookie, range: "bytes=0-3" } });
  assert.equal(r206.status, 206, "206 relayed verbatim");
  assert.equal(r206.headers.get("content-range"), "bytes 0-3/100", "Content-Range passthrough (R2/H-03 allowlist)");
  assert.equal(r206.headers.get("content-length"), "4", "Content-Length passthrough when upstream sends it");
  assert.equal(await r206.text(), "ABCD", "206 body bytes intact");
  up = (_q, s) => { s.statusCode = 200; s.end("WHOLE"); };
  const r200 = await fetch(`${base}/api/files/${ID}`, { headers: { cookie, range: "bytes=0-3" } });
  assert.equal(r200.status, 200, "never synthesize 206 from an upstream 200");
  assert.equal(reqs[1].h.range, "bytes=0-3", "client Range forwarded upstream on both requests");
});

test("H-03 HEAD: client HEAD forwarded upstream as HEAD; status + Content-Length relayed; empty body", async () => {
  up = (_q, s) => { s.statusCode = 200; s.setHeader("content-length", "1000"); s.end(); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { method: "HEAD", headers: { cookie } });
  assert.equal(reqs[0].m, "HEAD", "HEAD forwarded upstream as HEAD");
  assert.equal(r.status, 200, "HEAD status relayed");
  assert.equal(r.headers.get("content-length"), "1000", "HEAD Content-Length relayed");
  assert.equal(await r.text(), "", "HEAD response body is empty");
});

test("M4: upstream 401 ⇒ exactly ONE silent refresh retry with a new token ⇒ success data; token calls counted", async () => {
  let calls = 0;
  const getAccessToken: GetToken = async () => (calls++ === 0 ? "tok-OLD" : "tok-NEW");
  up = (q, s) => { if (q.headers.authorization === "Bearer tok-OLD") { s.statusCode = 401; s.end("{}"); } else { s.statusCode = 200; s.end("FRESH"); } };
  const { base, cookie } = await startApp(getAccessToken);
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 200, "401 then refreshed retry succeeds transparently");
  assert.equal(await r.text(), "FRESH", "client receives the retried upstream bytes");
  assert.equal(calls, 2, "exactly two token calls: initial + exactly one silent refresh");
  assert.equal(reqs.length, 2, "exactly one upstream retry (never a loop)");
  assert.equal(reqs[1].h.authorization, "Bearer tok-NEW", "retry carries the refreshed token");
});

test("M4: refresh failure ⇒ 401 {error:AUTH_REQUIRED} after exactly one refresh attempt; no upstream dispatch without a usable token", async () => {
  let calls = 0;
  const getAccessToken: GetToken = async () => { calls++; if (calls === 1) return "tok-OLD"; throw new Error("AUTH_REQUIRED: refresh token rejected"); };
  up = (_q, s) => { s.statusCode = 401; s.end("{}"); };
  const { base, cookie } = await startApp(getAccessToken);
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 401, "failed refresh ⇒ 401");
  assert.deepEqual(await r.json(), { error: "AUTH_REQUIRED" }, "401 body is exactly {error:AUTH_REQUIRED}");
  assert.equal(calls, 2, "exactly one refresh attempt before failing closed");
  assert.equal(reqs.length, 1, "no upstream retry is dispatched without a usable token");
});

test("H-07(a): normal completion delivers the LAST byte — no premature upstream abort", async () => {
  const N = 256 * 1024;
  const payload = Buffer.alloc(N, 65);
  let writableFinished: boolean | null = null;
  up = (_q, s) => { s.on("close", () => { writableFinished = s.writableFinished; }); s.statusCode = 200; s.setHeader("content-length", String(N)); s.end(payload); };
  const { base, cookie } = await startApp();
  const got = Buffer.from(await (await fetch(`${base}/api/files/${ID}`, { headers: { cookie } })).arrayBuffer());
  assert.equal(got.length, N, "every byte delivered");
  assert.equal(got[N - 1], 65, "the LAST byte arrived intact");
  assert.equal(await poll(() => writableFinished !== null, 1000), true, "upstream response close observed within 1s");
  assert.equal(writableFinished, true, "upstream never aborted mid-flight (writableFinished)");
});

test("H-07(b): client disconnect ⇒ upstream abort observed within 500ms", async () => {
  let abortedAt = 0;
  up = (_q, s) => {
    s.statusCode = 200;
    s.write(Buffer.alloc(1024, 66));
    const iv = setInterval(() => { try { s.write(Buffer.alloc(1024, 66)); } catch { /* proxy aborted the fetch */ } }, 20); // endless drip producer
    s.on("close", () => { clearInterval(iv); if (!s.writableFinished) abortedAt = Date.now(); });
  };
  const { base, cookie } = await startApp();
  const ac = new AbortController();
  const res = await fetch(`${base}/api/files/${ID}`, { headers: { cookie }, signal: ac.signal });
  await res.body?.getReader().read(); // first chunk arrived ⇒ disconnect mid-stream
  const tAbort = Date.now();
  ac.abort();
  assert.equal(await poll(() => abortedAt > 0, 1000), true, "upstream observes the disconnect");
  assert.ok(abortedAt - tAbort < 500, `upstream abort <500ms after client disconnect (took ${abortedAt - tAbort}ms)`);
});

test("M-02: mid-stream upstream failure closes the response; process survives and keeps serving", async () => {
  up = (_q, s) => { s.statusCode = 200; s.write("first-half-", () => { setTimeout(() => s.destroy(), 25); }); }; // flush partial body, then die
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 200, "headers were streamed before the upstream died (zero buffering)");
  await assert.rejects(() => r.text(), /terminated|ECONNRESET/i, "truncated stream surfaces as a body error (res closed)");
  const hz = await fetch(`${base}/healthz`);
  assert.equal((await hz.json() as { ok?: boolean }).ok, true, "server process survives the stream error and keeps serving");
});

test("n2: proxied bytes surface at GET /healthz {ok:true, proxiedBytes:n>0} on the createApp app", async () => {
  const body = Buffer.alloc(777, 67);
  up = (_q, s) => { s.statusCode = 200; s.setHeader("content-length", String(body.length)); s.end(body); };
  const mark = proxiedBytes.n;
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal((await r.arrayBuffer()).byteLength, 777, "control: 777 bytes proxied");
  const j = await (await fetch(`${base}/healthz`)).json() as { ok?: boolean; proxiedBytes?: number };
  assert.equal(j.ok, true, "healthz reports ok");
  assert.equal(j.proxiedBytes, proxiedBytes.n, "healthz surfaces the shared proxiedBytes counter (same module instance)");
  assert.ok((j.proxiedBytes ?? 0) >= mark + 777, "counter grew by the proxied bytes (n > 0)");
});

test("route-coexistence: T4 mounted the GET /api/files collection route — unauth flips to 401 (was 404 at T3), ZERO upstream", async () => {
  const { base } = await startApp();
  const r = await fetch(`${base}/api/files?pageSize=50`);
  assert.equal(r.status, 401, "the collection route now exists at T4: requireAuth short-circuits unauthenticated requests with 401 (the T3 404 pin flips per the T4 plan)");
  assert.equal(reqs.length, 0, "unauthenticated collection request never reaches upstream");
});
