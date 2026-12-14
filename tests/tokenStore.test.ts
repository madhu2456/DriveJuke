import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { MockAgent, setGlobalDispatcher } from "undici";
import { TokenStore } from "../server/tokenStore.ts";

type Pair = Parameters<TokenStore["save"]>[1];

const KEY = Buffer.alloc(32, 7);
const WRONG_KEY = Buffer.alloc(32, 9);
const BASE = "http://mock.oauth.test"; // C-06 non-default token seam
const TOKEN_URL = `${BASE}/oauth2/token`; // exact refresh URL contract
const TP = { path: "/oauth2/token", method: "POST" };
const OAUTH = { clientId: "cid", clientSecret: "csec" };
const SUB_A = "sub-alpha";
const SUB_B = "sub-beta";
const NEW_ACCESS = "ya29.NEW";

// TokenPair shape assumption: Google wire fields (access_token/refresh_token/expires_in) ± expires_at epoch-seconds.
const fresh = (at: string, rt: string): Pair => ({ access_token: at, refresh_token: rt, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 } as Pair);
const expired = (): Pair => ({ access_token: "ya29.OLD", refresh_token: "rt-old", expires_in: -60, expires_at: Math.floor(Date.now() / 1000) - 60 } as Pair);
const okBody = () => JSON.stringify({ access_token: NEW_ACCESS, refresh_token: "rt-new", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 });

let agent: MockAgent | undefined;
const dirs: string[] = [];
afterEach(async () => {
  if (agent) { await agent.close(); agent = undefined; }
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
// m12: every fixture lives in an ephemeral mkdtemp dir — production .data/ is never touched.
async function tmpDir(): Promise<string> { const d = await mkdtemp(path.join(tmpdir(), "dp-t1-")); dirs.push(d); return d; }
// M1 global fetch patch: net disabled → any unmocked request (incl. oauth2.googleapis.com) fails hard.
function mock(): MockAgent { agent = new MockAgent(); agent.disableNetConnect(); setGlobalDispatcher(agent); return agent; }

async function captureLog<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const ow = process.stdout.write;
  const ew = process.stderr.write;
  // S1 generalization (proxyHeaders pattern): capture ONLY logger-shaped JSON lines
  // (server/logger.ts default sink writes one JSON object per call via process.stdout.write);
  // pass every other write (e.g. the runner's TAP verdict for a neighbouring test, flushed
  // during this window) straight through to the original writer, so no TAP verdict can be swallowed.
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
  try { return { value: await fn(), lines }; }
  finally { process.stdout.write = ow; process.stderr.write = ew; }
}

function assertDecryptWarn(lines: string[], extraSecrets: string[]): void {
  const all = lines.join("");
  const warns = all.split("\n").filter((l) => l.includes("token_store_decrypt_failed"));
  assert.equal(warns.length, 1, "exactly one structured token_store_decrypt_failed warn");
  const obj = JSON.parse(warns[0]) as { level?: unknown; reason?: unknown };
  assert.equal(obj.level, "warn", "decrypt failure is a security event → warn");
  assert.ok(typeof obj.reason === "string" && obj.reason.length > 0, "warn must carry a non-empty reason");
  for (const s of [KEY.toString("hex"), KEY.toString("base64"), ...extraSecrets]) assert.ok(!all.includes(s), "log must not contain key or ciphertext material");
}

test("M3+C-06: refresh POST body carries oauth fields; URL is exactly base/oauth2/token", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  const hits: { origin: string; path: string; body: string }[] = [];
  a.get(BASE).intercept(TP).reply((opts) => { hits.push({ origin: String(opts.origin), path: opts.path, body: String(opts.body) }); return { statusCode: 200, data: okBody() }; });
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  await store.save(SUB_A, expired());
  assert.equal(await store.getAccessToken(), NEW_ACCESS, "refresh must yield the new access token");
  assert.equal(hits.length, 1, "exactly one refresh request");
  assert.equal(hits[0].origin, BASE, "C-06: refresh origin must be the configured non-default base");
  assert.equal(hits[0].path, "/oauth2/token", "C-06: refresh path must be /oauth2/token");
  assert.ok(!hits[0].origin.includes("oauth2.googleapis.com"), "refresh must never use oauth2.googleapis.com");
  const p = new URLSearchParams(hits[0].body);
  assert.equal(p.get("client_id"), OAUTH.clientId, "M3: body must carry client_id");
  assert.equal(p.get("client_secret"), OAUTH.clientSecret, "M3: body must carry client_secret");
  assert.equal(p.get("grant_type"), "refresh_token", "M3: body must carry grant_type=refresh_token");
  assert.equal(p.get("refresh_token"), "rt-old", "body must carry the stored refresh_token");
});

test("H-01 single-flight: N=10 concurrent getAccessToken behind barrier → upstream counter === 1", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  let counter = 0;
  a.get(BASE).intercept(TP).reply(() => { counter++; return { statusCode: 200, data: okBody() }; }); // default times:1 → 2nd call fails outright
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  await store.save(SUB_A, expired());
  // Barrier: all 10 calls issued in one synchronous tick before any reply can resolve.
  const results: string[] = await Promise.all(Array.from({ length: 10 }, () => store.getAccessToken()));
  assert.equal(counter, 1, "N concurrent callers must share one in-flight refresh");
  assert.ok(results.every((t) => t === NEW_ACCESS), "every caller must receive the same refreshed token");
});

test("H-05 atomic write: 20 parallel saves for 2 subs → both present, 0700/0600, no stray tmp", async () => {
  const dataDir = path.join(await tmpDir(), "data"); // store must create its .data equivalent itself
  const file = path.join(dataDir, "tokens.enc");
  mock(); // no interceptors + net disabled → ANY upstream call fails the test
  const store = new TokenStore(file, KEY, OAUTH);
  const pairA = fresh("ya29.ALPHA", "rt-alpha");
  const pairB = fresh("ya29.BETA", "rt-beta");
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.save(i % 2 ? SUB_B : SUB_A, i % 2 ? pairB : pairA)));
  assert.equal((await stat(dataDir)).mode & 0o777, 0o700, ".data equivalent dir must be 0700");
  assert.equal((await stat(file)).mode & 0o777, 0o600, "tokens file must be 0600");
  assert.deepEqual((await readdir(dataDir)).sort(), ["tokens.enc"], "no stray tmp files after saves");
  const store2 = new TokenStore(file, KEY, OAUTH);
  const t1 = await store2.getAccessToken();
  assert.ok(t1 === "ya29.ALPHA" || t1 === "ya29.BETA", "file must decrypt to one of the two stored pairs, no network");
  const activeWasA = t1 === "ya29.ALPHA";
  await store2.clear(activeWasA ? SUB_A : SUB_B);
  const t2 = await store2.getAccessToken();
  assert.equal(t2, activeWasA ? "ya29.BETA" : "ya29.ALPHA", "second sub must survive: both present after parallel saves");
});

test("H-06 invalid_grant → AUTH_REQUIRED + clear(sub); retry never reaches upstream", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  let igHits = 0;
  let okHits = 0;
  a.get(BASE).intercept(TP).reply(() => { igHits++; return { statusCode: 400, data: JSON.stringify({ error: "invalid_grant" }) }; }).times(1);
  a.get(BASE).intercept(TP).reply(() => { okHits++; return { statusCode: 200, data: okBody() }; }).times(1);
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  await store.save(SUB_A, expired());
  await assert.rejects(() => store.getAccessToken(), /AUTH_REQUIRED/, "invalid_grant must surface AUTH_REQUIRED");
  assert.equal(igHits, 1, "refresh attempted exactly once");
  await assert.rejects(() => store.getAccessToken(), /AUTH_REQUIRED/, "after clear(sub) the store must have no tokens");
  assert.equal(okHits, 0, "clear(sub) proven: retry must not refresh (tokens were cleared)");
});

test("H-06 transient 5xx → UPSTREAM_ERROR-class failure with tokens KEPT (retry succeeds)", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  let errHits = 0;
  let okHits = 0;
  a.get(BASE).intercept(TP).reply(() => { errHits++; return { statusCode: 500, data: JSON.stringify({ error: "server_error" }) }; }).times(1);
  a.get(BASE).intercept(TP).reply(() => { okHits++; return { statusCode: 200, data: okBody() }; }).times(1);
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  await store.save(SUB_A, expired());
  await assert.rejects(() => store.getAccessToken(), /UPSTREAM_ERROR/, "transient 5xx must fail UPSTREAM_ERROR-class, not AUTH_REQUIRED");
  assert.equal(errHits, 1, "one failed refresh attempt");
  assert.equal(await store.getAccessToken(), NEW_ACCESS, "tokens KEPT: refresh_token survived to power the retry");
  assert.equal(okHits, 1, "exactly one successful retry");
});

test("F1(b): invalid_grant never clears a refresh_token rotated by a concurrent refresh", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  let signal!: () => void;
  const dispatched = new Promise<void>((r) => { signal = r; });
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  a.get(BASE).intercept(TP).reply(() => { signal(); return { statusCode: 400, data: JSON.stringify({ error: "invalid_grant" }) }; }).delay(150).times(1);
  await store.save(SUB_A, expired());
  const p = store.getAccessToken();
  await Promise.race([dispatched, p.then(() => null, () => null)]); // refresh reached the endpoint (or p already failed hard)
  await store.save(SUB_A, fresh("ya29.ROT", "rt-rotated")); // concurrent refresh rotates the store before invalid_grant is handled
  await assert.rejects(p, /rotated concurrently/, "stale invalid_grant must be retryable, never a store wipe");
  assert.equal(await store.getAccessToken(), "ya29.ROT", "rotated refresh_token must survive invalid_grant handling");
});

test("m13 wrong key + GCM bit-flip: both swallow → one structured warn each, no secrets, AUTH_REQUIRED", async () => {
  mock(); // no interceptors → any upstream attempt fails instead of hitting the real network
  const f1 = path.join(await tmpDir(), "tokens.enc");
  await new TokenStore(f1, KEY, OAUTH).save(SUB_A, fresh("ya29.X", "rt-x"));
  const c1 = await readFile(f1);
  const r1 = await captureLog(() => new TokenStore(f1, WRONG_KEY, OAUTH).getAccessToken().then(() => null, (e: unknown) => e));
  assertDecryptWarn(r1.lines, [WRONG_KEY.toString("hex"), WRONG_KEY.toString("base64"), c1.toString("hex"), c1.toString("base64")]);
  assert.match(String(r1.value), /AUTH_REQUIRED/, "undecryptable store must signal re-login, not crash");
  const f2 = path.join(await tmpDir(), "tokens.enc");
  await new TokenStore(f2, KEY, OAUTH).save(SUB_A, fresh("ya29.Y", "rt-y"));
  const c2 = await readFile(f2);
  assert.ok(c2.length > 8, "ciphertext fixture must be non-trivial");
  c2[Math.floor(c2.length / 2)] ^= 0x01;
  await writeFile(f2, c2);
  const r2 = await captureLog(() => new TokenStore(f2, KEY, OAUTH).getAccessToken().then(() => null, (e: unknown) => e));
  assertDecryptWarn(r2.lines, [c2.toString("hex"), c2.toString("base64")]);
  assert.match(String(r2.value), /AUTH_REQUIRED/, "corrupt store must signal re-login, not crash");
});

// --- T2 security-gate remediation (F-1(b)/(c): APPENDED; existing tests above untouched) ---
test("F-1(b): getRefreshToken returns the stored grant for a sub; null when absent (fresh store / unknown sub)", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  mock(); // read-only path: any upstream attempt fails hard
  const store = new TokenStore(file, KEY, OAUTH);
  assert.equal(await store.getRefreshToken(SUB_A), null, "fresh store has no grant");
  await store.save(SUB_A, fresh("ya29.1", "rt-one"));
  assert.equal(await store.getRefreshToken(SUB_A), "rt-one", "stored grant must be readable");
  assert.equal(await store.getRefreshToken(SUB_B), null, "unknown sub → null");
});

test("F-1(c): save accepts a refreshless pair — keeps any stored grant, persists access-only when none exists", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  mock(); // net disabled: an access-only getAccessToken must not attempt upstream
  const store = new TokenStore(file, KEY, OAUTH);
  await store.save(SUB_A, fresh("ya29.KEEP", "rt-keep"));
  await store.save(SUB_A, fresh("ya29.NEW1", "")); // repeat login where Google omitted the grant
  assert.equal(await store.getRefreshToken(SUB_A), "rt-keep", "existing grant must survive a refreshless save");
  await store.save(SUB_B, fresh("ya29.NEW2", "")); // first login ever without offline → access-only
  assert.equal(await store.getRefreshToken(SUB_B), null, "no grant anywhere → access-only pair persisted, never thrown");
  const back = new TokenStore(file, KEY, OAUTH);
  assert.equal(await back.getAccessToken(), "ya29.NEW1", "fresh access-only token served with zero upstream calls (net disabled)");
});

test("F-1(c): stale access-only pair rejects AUTH_REQUIRED cleanly with ZERO upstream calls (never POST an empty refresh_token)", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const a = mock();
  let hits = 0;
  a.get(BASE).intercept(TP).reply(() => { hits++; return { statusCode: 200, data: okBody() }; }); // any dispatch would increment this counter
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: TOKEN_URL });
  await store.save(SUB_A, { access_token: "ya29.STALE", refresh_token: "", expires_in: -60, expires_at: Math.floor(Date.now() / 1000) - 60 } as Pair);
  await assert.rejects(() => store.getAccessToken(), /AUTH_REQUIRED/, "no refresh grant → fail closed as AUTH_REQUIRED, no crash");
  assert.equal(hits, 0, "zero upstream calls: the refresh path must fail before dispatch");
});

// --- Step 6 (SEC-TIMEOUT-01) RED: bounded stalled-refresh failure, preflight-hang + body-stall ---
// Literal-sourcing (REV-01): expected messages are read from server/tokenStore.ts:164,166 at authoring time.
const LIT_A_UNREACHABLE = "UPSTREAM_ERROR: token endpoint unreachable";
const LIT_B_UNREADABLE = "UPSTREAM_ERROR: token response unreadable";
const TIMEOUT_BOUND_MS = 10_000;
const WATCHDOG_MS = TIMEOUT_BOUND_MS + 3_000; // 13s: spec 10s bound + 3s scheduler slack
// Mechanism (probed this run, Node v22.23.2, undici 7.29.1): node:test mock.timers does NOT drive
// AbortSignal.timeout (internal timer), and undici MockAgent reply data mangles Node streams. Therefore the
// stall is a real loopback HTTP server (same seam family as tests/list.test.ts) whose response NEVER arrives
// (pre-headers) or whose body NEVER completes (headers-then-stall). Pre-fix code has no signal => the operation
// genuinely hangs; a test-side watchdog races it and fails the test fast (no indefinite suite hang), then tears
// down the stall so the fetch dies and the process exits cleanly. Post-fix, AbortSignal.timeout(10_000) aborts
// at ~10s, well inside the watchdog. Suite stays <120s; no real-network access (127.0.0.1 only).
interface StallServer { url: string; hits: number; setMode: (m: "headers-stall" | "body-stall" | "ok") => void; close: () => Promise<void> }
async function startStallServer(): Promise<StallServer> {
  let hits = 0;
  let mode: "headers-stall" | "body-stall" | "ok" = "headers-stall";
  const srv = createServer((req, res) => {
    hits++;
    req.resume();
    if (mode === "headers-stall") return; // never writeHead, never end — pre-headers stall forever
    if (mode === "body-stall") { res.writeHead(200, { "content-type": "application/json" }); res.write('{"access_token":"ya29.STALLED"'); return; } // headers + partial body, then never end
    res.writeHead(200, { "content-type": "application/json" });
    res.end(okBody());
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/oauth2/token`, get hits() { return hits; }, setMode: (m) => { mode = m; }, close: async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); } };
}
function withWatchdog<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WATCHDOG_TIMEOUT: operation still pending after ${ms}ms (spec bound ${TIMEOUT_BOUND_MS}ms) — presumed indefinite hang`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
const expectRejectWithinBound = async (p: Promise<unknown>, expected: string): Promise<number> => {
  const t0 = Date.now();
  let err: unknown = null;
  try { await withWatchdog(p, WATCHDOG_MS); } catch (e) { err = e; }
  const elapsed = Date.now() - t0;
  assert.ok(err !== null, `operation must reject within bound (elapsed ${elapsed}ms)`);
  assert.ok(!String(err).includes("WATCHDOG_TIMEOUT"), `operation must settle before the ${WATCHDOG_MS}ms watchdog (still pending at ${elapsed}ms => no per-attempt timeout)`);
  assert.ok(elapsed < WATCHDOG_MS, `operation must settle within bound (elapsed ${elapsed}ms)`);
  assert.equal(String(err instanceof Error ? err.message : err), expected, "timeout failure must surface the exact preserved UPSTREAM_ERROR literal (tokens kept)");
  return elapsed;
};

test("SEC-TIMEOUT-01 RED: stalled refresh (never headers) rejects within 10s bound with exact literal; inflight clears; later caller recovers WITHOUT restart", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const upstream = await startStallServer(); // starts in headers-stall mode
  mock(); // net disabled for non-loopback; loopback stall traffic uses real fetch? No — MockAgent intercepts ALL. Use real dispatcher for loopback via enableNetConnect.
  // mock() above installed a disableNetConnect agent; re-point it to passthrough loopback so the SAME store instance can reach the stall server. (File seam already proven by existing tests; this test needs a real hanging socket.)
  agent?.enableNetConnect((h: string) => h.includes("127.0.0.1"));
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: upstream.url });
  await store.save(SUB_A, expired());
  try {
    const elapsed = await expectRejectWithinBound(store.getAccessToken(), LIT_A_UNREACHABLE);
    assert.ok(elapsed >= 9_000 && elapsed < WATCHDOG_MS, `abort must fire at the spec bound, not instantly (elapsed ${elapsed}ms)`);
    assert.equal(upstream.hits, 1, "exactly one stalled upstream attempt dispatched");
    // Recovery WITHOUT restart: flip the SAME upstream to healthy; the SAME store instance must succeed (inflight cleared, tokens kept).
    upstream.setMode("ok");
    assert.equal(await store.getAccessToken(), NEW_ACCESS, "after timeout, inflight clears and a later caller succeeds on the same instance (no restart)");
    assert.equal(upstream.hits, 2, "exactly one recovery refresh after recovery (stalled attempt + healthy retry)");
  } finally { await upstream.close(); }
});

test("SEC-TIMEOUT-01 RED: concurrent callers share ONE stalled attempt; ALL reject within bound with exact literal", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const stall = await startStallServer();
  mock();
  agent?.enableNetConnect((h: string) => h.includes("127.0.0.1"));
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: stall.url });
  await store.save(SUB_A, expired());
  const t0 = Date.now();
  const settled = await withWatchdog(Promise.allSettled(Array.from({ length: 5 }, () => store.getAccessToken())), WATCHDOG_MS).catch((e: unknown) => e);
  const elapsed = Date.now() - t0;
  await stall.close();
  assert.ok(Array.isArray(settled), `all concurrent callers must settle within bound (still pending at ${elapsed}ms => hang)`);
  assert.ok(elapsed < WATCHDOG_MS, `concurrent callers settled in ${elapsed}ms (< ${WATCHDOG_MS}ms watchdog)`);
  const results = settled as PromiseSettledResult<string>[];
  assert.equal(results.length, 5, "all five concurrent callers settled");
  for (const r of results) {
    assert.equal(r.status, "rejected", "every concurrent caller must reject on stall (single-flight blast radius bounded)");
    if (r.status === "rejected") assert.equal(String(r.reason instanceof Error ? r.reason.message : r.reason), LIT_A_UNREACHABLE, "timeout failure literal preserved for every waiter");
  }
  assert.equal(stall.hits, 1, "single-flight: exactly ONE upstream attempt for 5 concurrent callers");
});

test("SEC-TIMEOUT-01 RED (body): headers then stalled body rejects within bound with unreadable literal (fetch-signal body governance)", async () => {
  const file = path.join(await tmpDir(), "tokens.enc");
  const stall = await startStallServer();
  stall.setMode("body-stall");
  mock();
  agent?.enableNetConnect((h: string) => h.includes("127.0.0.1"));
  const store = new TokenStore(file, KEY, { ...OAUTH, tokenUrl: stall.url });
  await store.save(SUB_A, expired());
  try {
    const elapsed = await expectRejectWithinBound(store.getAccessToken(), LIT_B_UNREADABLE);
    assert.ok(elapsed >= 9_000 && elapsed < WATCHDOG_MS, `body-stall abort must fire at the spec bound (elapsed ${elapsed}ms)`);
    assert.equal(stall.hits, 1, "exactly one body-stall attempt dispatched");
  } finally { await stall.close(); }
});
