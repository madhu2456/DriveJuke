import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { MockAgent, setGlobalDispatcher } from "undici";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { buildFileUrl } from "../server/googleUrls.ts";
import { signSession } from "../server/session.ts";
import type { TokenStore } from "../server/tokenStore.ts";

const KEY = Buffer.alloc(32, 7);
const ID = "vid-abc123";
const TOK = "ya29.PROXY-TOKEN-1";
type Up = (q: IncomingMessage, s: ServerResponse) => void;
const reqs: Array<{ m: string; u: string; h: IncomingHttpHeaders }> = [];
const failLoud: Up = (_q, s) => { s.statusCode = 500; s.end(); };
let up: Up = failLoud;
const fakeDrive = createServer((q, s) => { reqs.push({ m: q.method ?? "", u: q.url ?? "", h: q.headers }); up(q, s); });
let drive = "";
const cleanups: Array<() => Promise<void>> = [];
let mock: MockAgent;

before(async () => {
  fakeDrive.listen(0, "127.0.0.1");
  await once(fakeDrive, "listening");
  drive = `http://127.0.0.1:${(fakeDrive.address() as AddressInfo).port}`;
  mock = new MockAgent(); // M1 global-fetch patch: loopback passes, non-loopback egress hard-fails
  mock.enableNetConnect((h: string) => String(h).includes("127.0.0.1"));
  setGlobalDispatcher(mock);
});
after(async () => {
  await mock.close();
  fakeDrive.closeAllConnections();
  await new Promise<void>((r) => fakeDrive.close(() => r()));
});
afterEach(async () => { up = failLoud; reqs.length = 0; while (cleanups.length) await cleanups.pop()!(); });

async function startApp(): Promise<{ base: string; cookie: string }> {
  const cfg = loadConfig({ PATH: process.env.PATH, DP_SESSION_KEY: KEY.toString("base64"), DRIVEJUKE_TOKEN_KEY: KEY.toString("base64"), PORT: "3000", GOOGLE_API_BASE: drive });
  const deps = { cfg, tokenStore: {} as TokenStore, getAccessToken: async (): Promise<string> => TOK };
  const s = createApp(deps).listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }));
  await once(s, "listening");
  const cookie = `dp_session=${signSession({ email: "u@x.test", exp: Math.floor(Date.now() / 1000) + 3600 }, cfg.sessionKey)}`;
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, cookie };
}
// Upstream-request headers a compliant proxy MAY originate itself (stack/transport generated) — everything else must never appear.
const UPSTREAM_ALLOWED = new Set(["host", "connection", "accept", "range", "authorization", "accept-encoding", "accept-language", "sec-fetch-mode", "user-agent"]);

test("M-01 request hygiene: only Range/Accept/Authorization forwarded + Accept-Encoding identity; Cookie/client/hop-by-hop headers never upstream", async () => {
  up = (_q, s) => { s.statusCode = 200; s.end("OK"); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: {
    cookie, range: "bytes=0-4", accept: "video/mp4", authorization: "Bearer CLIENT-FAKE",
    te: "trailers", "x-hop": "hop-secret", "proxy-connection": "keep-alive",
    referer: "http://evil.test/", "x-client-secret": "leak-me", "if-none-match": "W/leak",
  } });
  assert.equal(r.status, 200, "control: proxy succeeded");
  const h = reqs[0].h;
  assert.equal(h.authorization, `Bearer ${TOK}`, "upstream Authorization is OUR bearer token, never the client's");
  assert.equal(h.range, "bytes=0-4", "Range forwarded verbatim");
  assert.equal(h.accept, "video/mp4", "Accept forwarded");
  assert.match(String(h["accept-encoding"]), /\bidentity\b/, "Accept-Encoding offers identity (M-01)");
  assert.doesNotMatch(String(h["accept-encoding"]), /gzip|deflate|\bbr\b/, "no compressive coding may be offered upstream");
  assert.ok(!("cookie" in h), "Cookie NEVER forwarded upstream");
  for (const k of Object.keys(h)) assert.ok(UPSTREAM_ALLOWED.has(k), `unexpected upstream request header forwarded: ${k}=${String(h[k])}`);
});

test("R2 proxy cache (§1.15): over-the-wire Cache-Control private,no-store; upstream Cache-Control never forwarded; Accept-Ranges/Length passthrough", async () => {
  up = (_q, s) => { s.statusCode = 200; s.setHeader("cache-control", "public, max-age=31536000"); s.setHeader("accept-ranges", "bytes"); s.setHeader("content-length", "2"); s.end("OK"); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie, range: "bytes=0-1" } });
  assert.equal(r.status, 200, "control: proxy succeeded");
  assert.equal(r.headers.get("cache-control"), "private, no-store", "authenticated proxy bytes are never cacheable at any tier (T2 path rule, asserted over the wire)");
  assert.notEqual(r.headers.get("cache-control"), "public, max-age=31536000", "upstream Cache-Control is not in the response allowlist and never reaches the client");
  assert.equal(r.headers.get("accept-ranges"), "bytes", "Accept-Ranges passthrough (H-03 allowlist)");
  assert.equal(r.headers.get("content-length"), "2", "Content-Length passthrough when present (H-03 allowlist)");
});

test("M-01 response hygiene: set-cookie/access-control-*/x-goog-*/Connection-listed hop-by-hop stripped; non-2xx status preserved with {error}, raw Google body never forwarded", async () => {
  const RAW = '{"error":{"code":403,"message":"GOOGLE_RAW_FORBIDDEN_MARKER"}}';
  up = (_q, s) => {
    s.statusCode = 403;
    s.setHeader("set-cookie", "GSP=ID=1:CF=4; Path=/");
    s.setHeader("access-control-allow-origin", "*");
    s.setHeader("x-goog-meta-secret", "goog-secret");
    s.setHeader("connection", "x-hop");
    s.setHeader("x-hop", "hop-value");
    s.setHeader("content-type", "application/json");
    s.end(RAW);
  };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 403, "non-2xx upstream status preserved");
  assert.equal(r.headers.get("set-cookie"), null, "set-cookie stripped");
  assert.equal(r.headers.get("access-control-allow-origin"), null, "access-control-allow-* stripped");
  assert.equal(r.headers.get("x-goog-meta-secret"), null, "x-goog-* stripped");
  assert.equal(r.headers.get("x-hop"), null, "header listed in upstream Connection stripped (hop-by-hop)");
  const text = await r.text();
  assert.ok(!text.includes("GOOGLE_RAW_FORBIDDEN_MARKER"), "raw Google error body never forwarded");
  assert.equal(typeof (JSON.parse(text) as { error?: unknown }).error, "string", "synthesized {error:\"<code>\"} JSON body");
});

test("M-01: unexpected upstream Content-Encoding ⇒ 502 {error:UPSTREAM_ERROR}, raw bytes never forwarded", async () => {
  up = (_q, s) => { s.statusCode = 200; s.setHeader("content-encoding", "gzip"); s.setHeader("content-type", "video/mp4"); s.end("PLAINTEXT-NOT-GZIP-MARKER"); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 502, "unexpected upstream encoding ⇒ 502");
  const text = await r.text();
  assert.ok(!text.includes("PLAINTEXT-NOT-GZIP-MARKER"), "raw upstream bytes never forwarded");
  assert.deepEqual(JSON.parse(text), { error: "UPSTREAM_ERROR" }, "502 body is exactly {error:UPSTREAM_ERROR}");
});

test("H-03 chunked upstream (no upstream Content-Length) ⇒ downstream carries NO Content-Length; bytes relayed intact", async () => {
  up = (_q, s) => { s.statusCode = 200; s.write("chunk-a-"); s.end("chunk-b"); }; // no content-length ⇒ Node chunks it
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(r.status, 200, "control: proxy succeeded");
  assert.equal(r.headers.get("content-length"), null, "Content-Length is NEVER set when upstream framing was chunked");
  assert.equal(await r.text(), "chunk-a-chunk-b", "streamed bytes relayed intact (stream.pipeline, zero buffering)");
});

test("H-03 upstream 416 ⇒ relay 416 + upstream Content-Range bytes */N + JSON error body; raw Google body never forwarded", async () => {
  up = (_q, s) => { s.statusCode = 416; s.setHeader("content-range", "bytes */1000"); s.setHeader("content-type", "application/json"); s.end('{"error":{"code":416,"message":"GOOGLE_RAW_416_MARKER"}}'); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie, range: "bytes=9999-" } });
  assert.equal(r.status, 416, "416 preserved");
  assert.equal(r.headers.get("content-range"), "bytes */1000", "upstream Content-Range relayed verbatim");
  const text = await r.text();
  assert.equal(typeof (JSON.parse(text) as { error?: unknown }).error, "string", "JSON body with a string error code");
  assert.ok(!text.includes("GOOGLE_RAW_416_MARKER"), "raw Google body never forwarded");
});

test("H-03 multi-range bytes=0-1,99-: Range forwarded verbatim; whatever upstream returns is passed through", async () => {
  const MP = "--b\r\ncontent-type: video/mp4\r\n\r\nAB\r\n--b--\r\n";
  up = (_q, s) => { s.statusCode = 206; s.setHeader("content-type", "multipart/byteranges; boundary=b"); s.end(MP); };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie, range: "bytes=0-1,99-" } });
  assert.equal(reqs[0].h.range, "bytes=0-1,99-", "multi-range Range forwarded verbatim");
  assert.equal(r.status, 206, "upstream multi-range status passed through (no re-interpretation)");
  assert.match(r.headers.get("content-type") ?? "", /multipart\/byteranges/, "upstream content-type passed through");
  assert.equal(await r.text(), MP, "multipart body passed through byte-for-byte");
});

test("M-06: upstream request is logged through the logger, yet the Authorization/token value never appears in captured output", async () => {
  up = (_q, s) => { s.statusCode = 200; s.end("OK"); };
  const { base, cookie } = await startApp();
  const lines: string[] = [];
  const ow = process.stdout.write;
  const ew = process.stderr.write;
  // S1 fix: capture ONLY logger-shaped JSON lines (server/logger.ts default sink writes
  // one JSON object per call via process.stdout.write); pass every other write (e.g. the
  // runner's TAP verdict for a neighbouring test, flushed during this fetch window)
  // straight through to the original writer, so no TAP verdict can be swallowed.
  const isLogLine = (c: unknown): boolean => {
    try {
      const o = JSON.parse(String(c).trim()) as Record<string, unknown>;
      return typeof o?.event === "string" && typeof o?.level === "string";
    } catch { return false; }
  };
  const wrap = (bound: typeof process.stdout.write): typeof process.stdout.write =>
    ((chunk: unknown, ...rest: unknown[]) => {
      if (isLogLine(chunk)) { lines.push(String(chunk)); return true; }
      return (bound as unknown as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as unknown as typeof process.stdout.write;
  process.stdout.write = wrap(ow.bind(process.stdout));
  process.stderr.write = wrap(ew.bind(process.stderr) as unknown as typeof process.stdout.write);
  let r: Response;
  try { r = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } }); }
  finally { process.stdout.write = ow; process.stderr.write = ew; }
  const all = lines.join("");
  assert.equal(r.status, 200, "control: proxied request succeeded while logs were captured");
  assert.ok(all.includes("proxy_upstream"), "M-06: upstream request was logged (captured logger line present)");
  assert.ok(!all.includes(TOK), "M-06: the access-token value must never reach the log");
  assert.ok(!all.includes(`Bearer ${TOK}`), "M-06: the Authorization header value must never reach the log");
});

test("H-04/B-03: buildFileUrl = new URL() + searchParams.set — id lands in the pathname, alt=media is the sole query", () => {
  const u = buildFileUrl("https://www.googleapis.com", "abc_123-XYZ");
  assert.equal(u.href, "https://www.googleapis.com/drive/v3/files/abc_123-XYZ?alt=media", "exact upstream URL shape");
  assert.equal(u.pathname, "/drive/v3/files/abc_123-XYZ", "the id can never inject into query or fragment");
  assert.deepEqual([...u.searchParams.keys()], ["alt"], "searchParams.set leaves exactly one param: alt");
});
