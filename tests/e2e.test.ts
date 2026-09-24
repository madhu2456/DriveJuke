/**
 * T11 e2e — REAL server spawned as a child process (B-03 mechanism, ONE pick). Unit seam = undici
 * MockAgent + setGlobalDispatcher() (the global-fetch patch; NO custom dispatcher exists) and it
 * CANNOT observe a child process's sockets — that cross-process gap IS the B-03 defect. e2e instead
 * steers the child at this in-process mock via GOOGLE_API_BASE (optional loadConfig key, `||`-guarded
 * NEW-4 default https://www.googleapis.com). CONFIG SHAPE: cfg.googleTokenUrl is DERIVED inside
 * loadConfig (`${base}/oauth2/token` when base is non-default) — there is NO separate token-URL env
 * key, so one child env key steers all four token/upstream call sites (T0 DoD C-06 list).
 *
 * §1.13 / C-01 / ADV-2 (binding): base URL is http://localhost:3100 — NEVER 127.0.0.1 (the cookie
 * matrix keys on host identity; host `localhost` ≡ child redirectUri host; PORT=3100 dodges a dev
 * server holding 3000). Child redirectUri = http://localhost:3100/api/auth/callback; the server still
 * binds 127.0.0.1 (M-03) — never "fixed". Unit m14 still pins PORT=3000.
 *
 * NEW-4 precedence (empirically verified): child-injected env WINS over `--env-file` values (Node
 * prefers pre-set process.env). DP_SESSION_KEY/DRIVEJUKE_TOKEN_KEY are REQUIRED by loadConfig —
 * test-only values injected into the CHILD ENV ONLY; this repo never writes .env. Child cwd is a
 * mkdtemp sandbox so the login's `.data/tokens.enc` lands outside the repo (A-7: no .gitignore —
 * discipline-based staging; a repo .data/ would pollute git status).
 *
 * N-C15 (fourth host): https://accounts.google.com authorize endpoint sits OUTSIDE the googleApiBase
 * seam ⇒ e2e does NOT follow the login 302 — it replays dp_state (+ dp_pkce, F-4) and calls
 * GET /api/auth/callback directly against the child. Consequence recorded: this is precisely why e2e
 * cannot catch host/cookie-jar defects of C-01's class — real-browser host fidelity is the
 * walkthrough's job (docs/setup.md §Verification item 1, pinned to localhost).
 *
 * n1 startup budget: poll GET /healthz every 50 ms inside STARTUP_BUDGET_MS = 10000.
 * Upstream-header scope: verbatim `Range` + identity-only `Accept-Encoding` are proxy(media)-route
 * properties (list.ts dispatches Authorization only) — asserted on /drive/v3/files/:id recordings
 * (every accept-encoding TOKEN must be `identity`; undici appends its own identity token on Range
 * requests, so the joined wire value can read `identity, identity`); Bearer-present + Cookie-absent
 * are asserted on EVERY upstream recording.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// Harness typing: scripts/mockGoogle.mjs is harness-class .mjs with no declaration file (allowJs off
// by repo policy) — the cast below supplies the handle types; @ts-ignore suppresses the resolution error.
// @ts-ignore — TS7016/TS2307 on the harness .mjs import (typed via MockHandle immediately after).
const { FIXTURE_LEN, HOSTILE_NAME, MEDIA_ID, fixtureSlice, startMockGoogle } = (await import("../scripts/mockGoogle.mjs")) as {
  FIXTURE_LEN: number;
  HOSTILE_NAME: string;
  MEDIA_ID: string;
  fixtureSlice(a: number, b: number): Buffer;
  startMockGoogle(): Promise<MockHandle>;
};
type Upstream = { method: string; path: string; headers: Record<string, string | string[] | undefined> };
type MockHandle = {
  port: number;
  baseUrl: string;
  tokenHits: Array<{ method: string; url: string; origin: string }>;
  upstreamRequests: Upstream[];
  close(): Promise<void>;
};

const ROOT = path.resolve(import.meta.dirname, "..");
const PORT = 3100; // ADV-2: fixed port — EADDRINUSE-proof against a dev server on 3000
const BASE = `http://localhost:${PORT}`; // §1.13/C-01: host `localhost`, NEVER 127.0.0.1 (cookie host identity)
const REDIRECT_URI = `http://localhost:${PORT}/api/auth/callback`;
const STARTUP_BUDGET_MS = 10000; // n1: bounded /healthz startup budget, documented in the header
const KEY = Buffer.alloc(32, 11).toString("base64"); // test-only 32-byte key → child env, never .env

let mock: MockHandle;
let child: ChildProcess | undefined;
let sandbox = "";
let childLog = "";
let session = ""; // dp_session pair from the login roundtrip (test 3), consumed by authenticated tests
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Manual-redirect fetch against the child — e2e never follows 3xx (N-C15: 4th host is outside the seam). */
const get = (p: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${BASE}${p}`, { headers, redirect: "manual" });
const cookieVal = (r: Response, n: string): string => {
  const c = r.headers.getSetCookie().find((s) => s.startsWith(`${n}=`));
  assert.ok(c, `response must set ${n}`);
  return c.slice(n.length + 1, c.indexOf(";"));
};
const authed = (p: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${BASE}${p}`, { headers: { ...headers, cookie: `dp_session=${session}` } });
const healthz = async (): Promise<number> => (await (await fetch(`${BASE}/healthz`)).json() as { proxiedBytes: number }).proxiedBytes;

// T5 fixture mutex (same /tmp/opencode/d5.lock shell.test.ts shares): cdnGate.test.ts renames public/index
// aside and writes remote-script fixtures during its windows (node --test runs files in parallel) — the root
// smoke must read the served shell ONLY under this lock, or a parallel window can serve the fixture document.
const LOCK = "/tmp/opencode/d5.lock";
function ownLock(): boolean {
  try { writeFileSync(LOCK, String(process.pid), { flag: "wx" }); return true; } catch { /* held */ }
  try { process.kill(Number(readFileSync(LOCK, "utf8")), 0); return false; } catch { rmSync(LOCK, { force: true }); return false; } // dead owner: steal
}
async function takeLock(): Promise<void> {
  mkdirSync("/tmp/opencode", { recursive: true });
  for (let i = 0; i < 1200; i++) { if (ownLock()) return; await delay(50); } // bounded wait, never a blind spin
  throw new Error("e2e shell-lock timeout after 60s");
}
function dropLock(): void { try { if (readFileSync(LOCK, "utf8") === String(process.pid)) rmSync(LOCK, { force: true }); } catch { /* gone */ } }

before(async () => {
  mock = await startMockGoogle();
  sandbox = await mkdtemp(path.join(tmpdir(), "drivejuke-e2e-"));
  // Mechanism: `node --env-file-if-exists=.env server/index.ts` — array spawn args (no shell ⇒ no quoting
  // hazards), absolute script path, cwd sandboxed so the .env lookup finds none (child env is the only
  // config source) and .data/ writes stay outside the repo. Child-injected env wins over .env (NEW-4).
  child = spawn(process.execPath, ["--env-file-if-exists=.env", path.join(ROOT, "server", "index.ts")], {
    cwd: sandbox,
    env: {
      ...process.env,
      PORT: String(PORT),
      GOOGLE_API_BASE: mock.baseUrl, // tests-only seam key: `||`-defaulted, feeds apiBase AND derived tokenUrl
      DP_SESSION_KEY: KEY, // loadConfig-required — test-only values into the CHILD ENV, never .env
      DRIVEJUKE_TOKEN_KEY: KEY,
      GOOGLE_CLIENT_ID: "e2e-client-id",
      GOOGLE_CLIENT_SECRET: "e2e-client-secret",
      // B.4 #7 (D3): matches scripts/mockGoogle.mjs id_token email ⇒ allowlist ACTIVE on e2e happy path
      OWNER_EMAIL: "e2e@localhost.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d: Buffer) => { childLog = (childLog + String(d)).slice(-4000); });
  child.stderr?.on("data", (d: Buffer) => { childLog = (childLog + String(d)).slice(-4000); });
  const t0 = Date.now(); // n1 bounded startup poll: 50 ms cadence inside the 10 s budget
  for (;;) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) { await r.json(); break; } } catch { /* not up yet */ }
    assert.ok(child.exitCode === null, `child exited early (code ${child.exitCode}):\n${childLog}`);
    assert.ok(Date.now() - t0 < STARTUP_BUDGET_MS, `child /healthz not ready within ${STARTUP_BUDGET_MS} ms:\n${childLog}`);
    await delay(50);
  }
});

after(async () => { // orphan cleanup: kill child + close mock ⇒ zero lingering ports
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = once(child, "exit");
    child.kill("SIGTERM");
    if (!await Promise.race([gone.then(() => true), delay(2000).then(() => false)])) { child.kill("SIGKILL"); await gone; }
  }
  await mock?.close();
  await rm(sandbox, { recursive: true, force: true });
});

test("unauth GET /api/files/x ⇒ 401 (C-08: requireAuth before id validation, zero upstream)", async () => {
  const r = await get("/api/files/x");
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: "AUTH_REQUIRED" });
});

test("unauth GET /api/files?pageSize=50 ⇒ 401 (C-02 list behind requireAuth)", async () => {
  const r = await get("/api/files?pageSize=50");
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: "AUTH_REQUIRED" });
});

test("login roundtrip: 302 → accounts.google.com + dp_state replay ⇒ dp_session (N-C15: 302 NOT followed)", async () => {
  const r = await get("/api/auth/login");
  assert.equal(r.status, 302, "B-02: login issues the authorize redirect");
  const u = new URL(String(r.headers.get("location")));
  assert.equal(u.host, "accounts.google.com", "authorize endpoint = FOURTH host, outside the googleApiBase seam");
  assert.equal(u.searchParams.get("redirect_uri"), REDIRECT_URI, "child redirectUri host-identical to browse host (§1.13)");
  const state = u.searchParams.get("state");
  assert.ok(state, "B-02 state oracle issued");
  // direct replay against the child (e2e never navigates to the 4th host): BOTH HttpOnly OAuth cookies
  // ride along — dp_state for the oracle, dp_pkce for F-4 (callback 400s without it). Consequence in header.
  const cb = await get(`/api/auth/callback?state=${encodeURIComponent(state)}&code=mock-code`, {
    cookie: `dp_state=${cookieVal(r, "dp_state")}; dp_pkce=${cookieVal(r, "dp_pkce")}`,
  });
  assert.equal(cb.status, 302, "mock token exchange succeeded ⇒ redirect to /");
  assert.equal(new URL(String(cb.headers.get("location")), BASE).pathname, "/", "N-03: fixed literal / redirect");
  session = cookieVal(cb, "dp_session");
  assert.ok(session, "dp_session set ⇒ authenticated session established");
});

test("authenticated root view: GET /api/files?pageSize=50 ⇒ 200 no-store + hostile name verbatim (C-02/H-02)", async () => {
  const r = await authed("/api/files?pageSize=50");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store", "R2/§1.15: API JSON never cacheable");
  const body = await r.json() as { files: Array<{ id: string; name: string; mimeType: string; size?: string }> };
  assert.ok(Array.isArray(body.files) && body.files.length >= 3, "mock fixture set listed through the real server");
  assert.ok(body.files.some((f) => f.name === HOSTILE_NAME), "hostile filename present VERBATIM (H-02 e2e-half source)");
});

test("folder list via mock: GET /api/folders/{id}/files ⇒ 200 single level + no-store", async () => {
  const r = await authed("/api/folders/fld-e2e001/files?pageSize=50");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json() as { files: Array<{ name: string }> };
  assert.ok(body.files.some((f) => f.name === "nested.mp4"), "mock served the folder fixture (parents-clause query)");
});

test("NEW-02 root smoke: GET / ⇒ 200 with <title>DriveJuke</title> (automated half of walkthrough item 1)", async () => {
  await takeLock(); // read public/index.html-equivalent ONLY under the shared T5 fixture mutex (see LOCK note)
  try {
    const r = await get("/");
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<title>DriveJuke<\/title>/, "exact title through the served shell");
  } finally { dropLock(); }
});

test("proxy Range: GET /api/files/{id} Range bytes=0-1023 ⇒ 206 exact bytes + R2 passthrough headers", async () => {
  const r = await authed(`/api/files/${MEDIA_ID}`, { range: "bytes=0-1023" });
  assert.equal(r.status, 206, "H-03: upstream 206 relayed verbatim");
  assert.equal(r.headers.get("cache-control"), "private, no-store", "R2/§1.15: authenticated bytes never cacheable");
  assert.equal(r.headers.get("accept-ranges"), "bytes", "upstream Accept-Ranges passthrough");
  assert.equal(r.headers.get("content-range"), `bytes 0-1023/${FIXTURE_LEN}`, "upstream Content-Range passthrough");
  assert.equal(r.headers.get("content-length"), "1024", "upstream Content-Length passthrough");
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.length, 1024, "exactly 1024 bytes");
  assert.deepEqual(bytes, fixtureSlice(0, 1024), "first 1024 fixture bytes served exactly");
});

test("n2: /healthz proxiedBytes increments across two range fetches (exact 2048 B delta)", async () => {
  const beforeBytes = await healthz();
  for (const range of ["bytes=0-1023", "bytes=1024-2047"]) {
    const r = await authed(`/api/files/${MEDIA_ID}`, { range });
    assert.equal(r.status, 206, `${range} ⇒ 206`);
    await r.arrayBuffer(); // fully consume so the shared counter settles before the delta read
  }
  const afterBytes = await healthz();
  assert.equal(afterBytes - beforeBytes, 2048, "shared proxiedBytes counter advanced by exactly two 1024-byte ranges");
});

test("C-06 seam: mock /oauth2/token hit log ≥1 and EVERY hit resolves to the mock origin", () => {
  assert.ok(mock.tokenHits.length >= 1, "the child's token exchange reached the mock");
  for (const h of mock.tokenHits) {
    assert.equal(h.origin, mock.baseUrl, `token endpoint must stay inside the googleApiBase seam: ${h.origin}`);
    assert.equal(h.method, "POST");
  }
});

test("upstream hygiene: Bearer present, Range verbatim, Cookie ABSENT, Accept-Encoding identity", () => {
  const media = mock.upstreamRequests.filter((u) => u.path.startsWith("/drive/v3/files/"));
  const lists = mock.upstreamRequests.filter((u) => u.path.startsWith("/drive/v3/files?"));
  assert.ok(lists.length >= 2, "root + folder listings reached the mock");
  for (const u of [...lists, ...media]) {
    assert.match(String(u.headers.authorization), /^Bearer /, `${u.path} carries Authorization: Bearer …`);
    assert.equal(u.headers.cookie, undefined, `${u.path} must NEVER receive the client Cookie (token must not leak upstream)`);
  }
  assert.ok(media.length >= 3, "range fetches reached the mock media endpoint");
  const ranges = media.map((u) => String(u.headers.range));
  for (const rg of ranges) assert.match(rg, /^bytes=\d+-\d+$/, "proxy forwards a byte range");
  assert.ok(ranges.includes("bytes=0-1023") && ranges.includes("bytes=1024-2047"), "Range forwarded VERBATIM (exact client strings)");
  for (const u of media) {
    const enc = u.headers["accept-encoding"];
    assert.ok(enc, `${u.path} carries accept-encoding`);
    // M-01 request hygiene: identity ONLY — undici appends its own `identity` token when Range is
    // present (wire value can be `identity, identity`), so every comma-separated token must be identity.
    for (const tok of String(enc).split(",")) assert.equal(tok.trim(), "identity", `${u.path} accept-encoding must be identity-only`);
  }
});
