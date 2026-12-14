import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import type { Request, Response as ExpressResponse } from "express";
import { Agent, MockAgent, setGlobalDispatcher } from "undici";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { clearJwksCache } from "../server/jwks.ts";
import { requireAuth } from "../server/middleware/requireAuth.ts";
import { clearOAuthCookies } from "../server/routes/auth.ts";
import { signSession } from "../server/session.ts";
import type { TokenStore } from "../server/tokenStore.ts";

const KEY = Buffer.alloc(32, 7);
const TOKEN_ORIGIN = "http://mock.oauth.test"; // non-default GOOGLE_API_BASE → cfg.googleTokenUrl = base/oauth2/token
const REDIRECT_URI = "http://localhost:3000/api/auth/callback"; // m14 (PORT=3000 pinned)
const EMAIL = "decoded.user@example.test"; // exists ONLY inside the mocked id_token payload (H-08 decode proof)
const SUB = "sub-123";
// C-06: id_token is now a REAL RS256 JWS signed by a locally-generated keypair; the mock JWKS is served
// at TOKEN_ORIGIN /oauth2/v3/certs (cfg.googleJwksUrl non-default seam) with cache-control: no-store.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS_KID = "test-key";
const JWKS = JSON.stringify({ keys: [{ kty: "RSA", kid: JWKS_KID, alg: "RS256", use: "sig", ...(publicKey.export({ format: "jwk" }) as { n: string; e: string }) }] });
const b64u = (s: string | Buffer): string => Buffer.from(s).toString("base64url");
const idToken = (sub: string, email: string): string => {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: JWKS_KID }));
  const body = b64u(JSON.stringify({ sub, email, iss: "https://accounts.google.com", aud: "cid", exp: Math.floor(Date.now() / 1000) + 600 }));
  return `${head}.${body}.${b64u(createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey))}`;
};
function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: process.env.HOME, DP_SESSION_KEY: KEY.toString("base64"), DRIVEJUKE_TOKEN_KEY: KEY.toString("base64"), PORT: "3000", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csec", GOOGLE_API_BASE: TOKEN_ORIGIN, ...overrides };
}
const goodBody = (): string => JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: idToken(SUB, EMAIL) });

// undici fetch: redirect:"manual" returns the real 3xx + headers, and an explicit Cookie header passes through (probed).
const get = (base: string, p = "", headers: Record<string, string> = {}): Promise<Response> => fetch(`${base}${p}`, { headers, redirect: "manual" });
const post = (base: string, p = "", headers: Record<string, string> = {}): Promise<Response> => fetch(`${base}${p}`, { method: "POST", headers, redirect: "manual" });
const setCookieOf = (r: Response, n: string): string | undefined => r.headers.getSetCookie().find((c) => c.startsWith(`${n}=`));
function cookiePair(r: Response, n: string): string { const c = setCookieOf(r, n); assert.ok(c, `response must set ${n}`); return c.slice(0, c.indexOf(";")); }
const cookieVal = (r: Response, n: string): string => cookiePair(r, n).slice(n.length + 1);
const attrsOf = (c: string): string[] => c.split(";").slice(1).map((t) => t.trim().split("=")[0].toLowerCase()); // Set-Cookie attribute names, lowercased

const saves: Array<{ sub: string }> = []; // NEW-03(a) save-spy call log
const saved: Array<{ sub: string; refresh_token: string }> = []; // F-1 save-payload spy (existing `saves` assertion untouched)
const hits: Array<{ body: string }> = []; // captured token-exchange POST bodies
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); clearJwksCache(); setGlobalDispatcher(new Agent()); });

async function startApp(reply: { status?: number; body?: string } = {}, opts: { storedRefresh?: string | null; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  saves.length = 0; hits.length = 0; saved.length = 0;
  const cfg = loadConfig(env(opts.env ?? {})); // T12-D2 seam: per-test env override (PUBLIC_ORIGIN)
  const tokenStore = {
    save: async (sub: string, t?: { refresh_token?: string }) => { saves.push({ sub }); saved.push({ sub, refresh_token: t?.refresh_token ?? "" }); },
    clear: async (): Promise<void> => {},
    getAccessToken: async (): Promise<string> => "unused",
    getRefreshToken: async (sub: string): Promise<string | null> => (sub === SUB && typeof opts.storedRefresh === "string" ? opts.storedRefresh : null), // F-1(b) seam
  } as unknown as TokenStore; // TokenStore is a boundary collaborator; the unit under test is the auth app
  const a = new MockAgent();
  a.enableNetConnect((h: string) => h.includes("127.0.0.1")); // test→server passes through; every other origin must be intercepted (M1 global fetch patch)
  setGlobalDispatcher(a);
  cleanups.push(() => a.close());
  a.get(TOKEN_ORIGIN).intercept({ path: "/oauth2/token", method: "POST" }).reply((o) => { hits.push({ body: String(o.body) }); return { statusCode: reply.status ?? 200, data: reply.body ?? goodBody() }; });
  a.get(TOKEN_ORIGIN).intercept({ path: "/oauth2/v3/certs", method: "GET" }).reply(200, JWKS, { headers: { "cache-control": "no-store" } }); // C-06 mock JWKS
  const app = createApp({ cfg, tokenStore });
  app.get("/api/_protected", requireAuth, (_req: Request, res: ExpressResponse) => { res.status(200).json({ ok: true }); });
  const s = app.listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.close(() => { r(); }); }));
  await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
async function login(base: string): Promise<{ r: Response; cookie: string; state: string; pkce: string }> {
  const r = await get(base, "/api/auth/login");
  assert.equal(r.status, 302, "login must 302 to the Google authorize URL");
  return { r, cookie: `${cookiePair(r, "dp_state")}; ${cookiePair(r, "dp_pkce")}`, state: cookieVal(r, "dp_state"), pkce: cookieVal(r, "dp_pkce") };
}
function assertCleared(r: Response, n: string): void { const c = setCookieOf(r, n); assert.ok(c, `${n} must appear in Set-Cookie`); assert.match(c, /(?:Max-Age=0\b|Expires=[^;]*1970)/i, `${n} must carry clearing attributes (C-12)`); }
function assertSessionFlags(r: Response): void {
  const c = setCookieOf(r, "dp_session");
  assert.ok(c, "success must set dp_session");
  assert.match(c, /httponly/i, "dp_session must be HttpOnly");
  assert.match(c, /samesite=lax/i, "dp_session must be SameSite=Lax");
  assert.match(c, /path=\//i, "dp_session must be Path=/");
  assert.match(c, /max-age=604800/i, "dp_session Max-Age must be 604800");
  const attrs = c.split(";").slice(1).map((t) => t.trim().split("=")[0].toLowerCase());
  assert.ok(!attrs.includes("domain"), "ADV-1: no Domain attribute");
  assert.ok(!attrs.includes("secure"), "ADV-1: Secure absent over http://localhost (n4 revisit trigger)");
}

test("B-02/m14 login: dp_state+dp_pkce flags; authorize URL scope, response_type=code, S256 challenge, state, redirectUri", async () => {
  const base = await startApp();
  const { r } = await login(base);
  for (const name of ["dp_state", "dp_pkce"] as const) {
    const c = setCookieOf(r, name);
    assert.ok(c, `login must set ${name}`);
    assert.match(c, /httponly/i, `${name} HttpOnly (M-03)`);
    assert.match(c, /samesite=lax/i, `${name} SameSite=Lax`);
    assert.match(c, /path=\//i, `${name} Path=/`);
    assert.match(c, /max-age=600/i, `${name} Max-Age=600`);
  }
  const loc = r.headers.get("location");
  assert.ok(loc, "login must set Location");
  const u = new URL(loc);
  assert.equal(u.hostname, "accounts.google.com", "authorize host hardcoded in server/ (N-C16)");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/drive.readonly", "H-08 scope = openid email drive.readonly");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("code_challenge"), createHash("sha256").update(cookieVal(r, "dp_pkce")).digest("base64url"), "S256 challenge must hash dp_pkce");
  assert.equal(u.searchParams.get("state"), cookieVal(r, "dp_state"), "state transported in authorize URL");
  assert.equal(u.searchParams.get("redirect_uri"), REDIRECT_URI, "m14: redirectUri under PORT=3000");
});

test("B-02/NEW-03(a)(iii)/C-12/N-03 callback success: save×1(sub) → dp_session flags → both OAuth cookies cleared → 302 / + PKCE roundtrip", async () => {
  const base = await startApp();
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=authcode-1`, { cookie: l.cookie });
  assert.equal(r.status, 302, "validated exchange must redirect");
  assert.equal(r.headers.get("location"), "/", "N-03: Location is the fixed literal /");
  assert.deepEqual(saves, [{ sub: SUB }], "NEW-03: exactly one save with the id_token sub");
  assertSessionFlags(r);
  assertCleared(r, "dp_state");
  assertCleared(r, "dp_pkce");
  assert.equal(hits.length, 1, "exactly one token exchange");
  const p = new URLSearchParams(hits[0].body);
  assert.equal(p.get("grant_type"), "authorization_code");
  assert.equal(p.get("code"), "authcode-1");
  assert.equal(p.get("code_verifier"), l.pkce, "PKCE: code_verifier must be the dp_pkce value");
  assert.equal(p.get("redirect_uri"), REDIRECT_URI, "exchange must echo the configured redirect_uri");
});

test("B-02/C-12 state oracle: tampered (same-length, longer) and absent state → STATE_MISMATCH, no dp_session, both cookies cleared", async () => {
  // login-CSRF via top-level GET callback: SameSite=Lax does NOT block top-level GET navigations.
  const base = await startApp();
  const l = await login(base);
  const flip = l.state.slice(0, -1) + (l.state.at(-1) === "a" ? "b" : "a");
  for (const qs of [`?state=${flip}&code=x`, `?state=${l.state}AAAA&code=x`, "?code=x"]) {
    const r = await get(base, `/api/auth/callback${qs}`, { cookie: l.cookie });
    assert.match(await r.text(), /STATE_MISMATCH/, `oracle must reject ${qs}`);
    assert.notEqual(r.status, 302, "mismatch must never establish a session redirect");
    assert.notEqual(r.status, 500, "length-checked comparison must not throw (M-04)");
    assert.equal(setCookieOf(r, "dp_session"), undefined, "NO dp_session on STATE_MISMATCH");
    assertCleared(r, "dp_state");
    assertCleared(r, "dp_pkce");
  }
  assert.equal(hits.length, 0, "no token exchange when the oracle rejects");
});

test("NEW-03(a)(i)/N-C14 token response without id_token → 401 non-302, 0 saves, no dp_session, /me graceful 401", async () => {
  const base = await startApp({ body: JSON.stringify({ access_token: "ya29.x", refresh_token: "rt", expires_in: 3600 }) });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, "N-C14: graceful 401 (non-302) when id_token is missing");
  assert.equal(saves.length, 0, "validate-before-save: zero saves without id_token");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session without id_token");
  assert.equal((await get(base, "/api/auth/me")).status, 401, "N-C14: /me without a session is a graceful 401, no crash");
});

test("NEW-03(a)(ii) token endpoint 500 → 0 saves, no dp_session, no 302", async () => {
  const base = await startApp({ status: 500, body: JSON.stringify({ error: "server_error" }) });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.ok(r.status >= 400, "upstream 5xx must surface as an error status");
  assert.notEqual(r.status, 302, "5xx abort on the login exchange must not redirect");
  assert.equal(saves.length, 0, "5xx abort: zero saves");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "5xx abort: no dp_session");
});

test("H-08: /api/auth/me returns the email decoded from id_token over the fresh session", async () => {
  const base = await startApp();
  const l = await login(base);
  const cb = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(cb.status, 302, "control: valid flow succeeds");
  const me = await get(base, "/api/auth/me", { cookie: cookiePair(cb, "dp_session") });
  assert.equal(me.status, 200, "session cookie authenticates /me");
  assert.equal((JSON.parse(await me.text()) as { email?: string }).email, EMAIL, "email must be the one embedded in id_token (no JWT library)");
});

test("N-03 open-redirect guard: callback with ?next=https://evil.example → 302 to / literal", async () => {
  const base = await startApp();
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x&next=${encodeURIComponent("https://evil.example")}`, { cookie: l.cookie });
  assert.equal(r.status, 302, "valid callback still redirects");
  assert.equal(r.headers.get("location"), "/", "?next is ignored: fixed literal / target");
  assert.ok(!String(r.headers.get("location")).includes("evil"), "evil.example must never appear in Location");
});

test("N-13/F5 carry-over: signed session with exp = now-1 → 401 AUTH_REQUIRED; valid → 200; missing → 401", async () => {
  const base = await startApp();
  const cfg = loadConfig(env());
  const now = Math.floor(Date.now() / 1000);
  const e = await get(base, "/api/_protected", { cookie: `dp_session=${signSession({ email: "e@x.test", exp: now - 1 }, cfg.sessionKey)}` });
  assert.equal(e.status, 401, "expired-but-signed session must be rejected (F5 exp enforcement carry-over)");
  assert.equal((JSON.parse(await e.text()) as { error?: string }).error, "AUTH_REQUIRED", "401 body must be AUTH_REQUIRED");
  const ok = await get(base, "/api/_protected", { cookie: `dp_session=${signSession({ email: "e@x.test", exp: now + 3600 }, cfg.sessionKey)}` });
  assert.equal(ok.status, 200, "control: valid unexpired session passes requireAuth");
  assert.equal((await get(base, "/api/_protected")).status, 401, "missing cookie → 401");
});

test("C-19 logout is POST-only: POST clears dp_state/dp_pkce/dp_session, GET returns 405 (Allow: POST)", async () => {
  const base = await startApp();
  const l = await login(base);
  const forbidden = await get(base, "/api/auth/logout", { cookie: l.cookie });
  assert.equal(forbidden.status, 405, "C-19: GET logout must not mutate state — 405");
  assert.equal(forbidden.headers.get("allow"), "POST", "405 advertises Allow: POST");
  assert.equal(setCookieOf(forbidden, "dp_session"), undefined, "GET logout must clear nothing");
  const r = await post(base, "/api/auth/logout", { cookie: l.cookie });
  assert.equal(r.status, 204, "POST logout succeeds with 204");
  assertCleared(r, "dp_state");
  assertCleared(r, "dp_pkce");
  assertCleared(r, "dp_session");
  const cleared: string[] = [];
  clearOAuthCookies({ clearCookie: (n: string) => { cleared.push(n); } } as unknown as ExpressResponse, { httpOnly: true, sameSite: "lax", path: "/", secure: false }); // B.4#6: flags arg pre-adapted (D3 F2-LOW tightens the param to required)
  assert.deepEqual(cleared.slice().sort(), ["dp_pkce", "dp_state"], "helper must clear BOTH OAuth cookies (dp_pkce was never cleared in v2)");
  assert.equal(cleared.length, 2, "helper touches no other cookies");
});

// --- C-06: id_token RS256 signature + iss/aud/exp verification (fail-closed) ---

function forgeIdToken(overrides: { header?: Record<string, unknown>; claims?: Record<string, unknown>; signKey?: typeof privateKey; rawSig?: string }): string {
  const head = b64u(JSON.stringify(overrides.header ?? { alg: "RS256", kid: JWKS_KID }));
  const body = b64u(JSON.stringify({ sub: SUB, email: EMAIL, iss: "https://accounts.google.com", aud: "cid", exp: Math.floor(Date.now() / 1000) + 600, ...overrides.claims }));
  const sig = overrides.rawSig ?? b64u(createSign("RSA-SHA256").update(`${head}.${body}`).sign(overrides.signKey ?? privateKey));
  return `${head}.${body}.${sig}`;
}

test("C-06: invalid RS256 signature → 401-class, 0 saves, no dp_session (fail-closed)", async () => {
  const bad = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ rawSig: b64u(Buffer.alloc(256, 1)) }) });
  const base = await startApp({ body: bad });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, "forged signature must fail closed with graceful 401");
  assert.equal(saves.length, 0, "no save without a verified id_token");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session on bad signature");
});

test("C-06: wrong iss, wrong aud, expired exp → all fail closed (401-class, 0 saves)", async () => {
  for (const claims of [{ iss: "https://evil.example" }, { aud: "other-client" }, { exp: Math.floor(Date.now() / 1000) - 10 }]) {
    const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ claims }) });
    const base = await startApp({ body });
    const l = await login(base);
    const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
    assert.equal(r.status, 401, `claims ${JSON.stringify(claims)} must fail closed`);
    assert.equal(saves.length, 0, "zero saves for rejected claims");
  }
});

test("C-06: wrong kid (unknown key) → fail closed 401", async () => {
  const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ header: { alg: "RS256", kid: "rotated-away" } }) });
  const base = await startApp({ body });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, "unknown kid must fail closed even after a forced refetch");
  assert.equal(saves.length, 0, "zero saves for unknown kid");
});

// --- M-03 listener bind policy: 127.0.0.1 loopback only, never 0.0.0.0/:: ---
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().once("error", reject).listen(0, "127.0.0.1", () => { const port = (s.address() as AddressInfo).port; s.close(() => resolve(port)); });
  });
}
async function poll(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
  const t0 = Date.now();
  for (;;) { if (await fn()) return true; if (Date.now() - t0 >= ms) return false; await new Promise((r) => setTimeout(r, 25)); } // condition polling, never a blind sleep
}
test("M-03: server binds 127.0.0.1 — loopback reachable, non-loopback refused (never 0.0.0.0)", async (t) => {
  const a = new MockAgent();
  a.enableNetConnect(() => true); // plain passthrough: no interception needed for the spawned child
  setGlobalDispatcher(a);
  cleanups.push(() => a.close());
  const port = await freePort();
  const child = spawn(process.execPath, ["server/index.ts"], { cwd: path.resolve(import.meta.dirname, ".."), env: env({ PORT: String(port) }), stdio: "ignore" });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const base = `http://127.0.0.1:${port}`;
  assert.equal(await poll(() => get(base, "/").then(() => true, () => false), 5000), true, "loopback must reach the server");
  assert.equal(child.exitCode, null, "server must stay up under the bind policy");
  for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) {
    if (i.family !== "IPv4" || i.internal) continue;
    assert.equal(await get(`http://${i.address}:${port}`).then(() => true, () => false), false, `${i.address} must refuse: 0.0.0.0 bind is forbidden (M-03)`);
  }
});

// --- T2 security-gate remediation (F-1..F-4: APPENDED; existing tests above untouched) ---

test("F-1(a): authorize URL carries access_type=offline so Google issues a refresh_token", async () => {
  const base = await startApp();
  const { r } = await login(base);
  const u = new URL(String(r.headers.get("location")));
  assert.equal(u.searchParams.get("access_type"), "offline", "F-1: offline access is required for refresh_token issuance");
});

test("F-1(b): repeat login without refresh_token in the exchange response reuses the stored grant for the sub", async () => {
  const refreshless = JSON.stringify({ access_token: "ya29.no-rt", expires_in: 3600, id_token: idToken(SUB, EMAIL) });
  const base = await startApp({ body: refreshless }, { storedRefresh: "rt-stored" });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 302, "valid-but-refreshless exchange must still establish a session");
  assert.equal(saves.length, 1, "exactly one save");
  assert.equal(saved[0]?.refresh_token, "rt-stored", "stored refresh grant must be reused when Google omits it");
});

test("F-1(c): no refresh token anywhere → graceful access-only save + exactly one structured login_no_refresh_token warn, never 500", async () => {
  const refreshless = JSON.stringify({ access_token: "ya29.no-rt", expires_in: 3600, id_token: idToken(SUB, EMAIL) });
  const base = await startApp({ body: refreshless }, { storedRefresh: null });
  const l = await login(base);
  const lines: string[] = [];
  const ow = process.stdout.write;
  // S1 generalization (proxyHeaders pattern): capture ONLY logger-shaped JSON lines
  // (server/logger.ts default sink writes one JSON object per call via process.stdout.write);
  // pass every other write (e.g. the runner's TAP verdict for a neighbouring test, flushed
  // during this fetch window) straight through to the original writer, so no TAP verdict can be swallowed.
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
  let r: Response;
  try { r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie }); }
  finally { process.stdout.write = ow; }
  assert.equal(r.status, 302, "valid-but-refreshless login must not 500 (graceful save)");
  assert.equal(saves.length, 1, "access-only pair is saved, never thrown");
  assert.equal(saved[0]?.refresh_token, "", "no refresh grant anywhere → persist access-only");
  assert.equal(setCookieOf(r, "dp_session") !== undefined, true, "graceful save still issues dp_session");
  const warn = lines.join("").split("\n").filter((line) => line.includes("login_no_refresh_token"));
  assert.equal(warn.length, 1, "exactly one structured login_no_refresh_token warn");
  assert.equal((JSON.parse(warn[0] ?? "{}") as { level?: string }).level, "warn", "security/DPDP event emits at warn");
});

test("F-3: numeric id_token → graceful 4xx (401-class), 0 saves, no dp_session, no 500 crash", async () => {
  const base = await startApp({ body: JSON.stringify({ access_token: "ya29.x", refresh_token: "rt", expires_in: 3600, id_token: 1234567890 }) });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.notEqual(r.status, 500, "non-string id_token must not crash the callback");
  assert.ok(r.status >= 400 && r.status < 500, "graceful 4xx (401-class) response");
  assert.equal(saves.length, 0, "zero saves for an invalid response");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session on an invalid response");
});

test("F-4: dp_state present but dp_pkce missing/empty → 400 before the exchange (zero token-endpoint hits)", async () => {
  const base = await startApp();
  const l = await login(base);
  const stateOnly = `dp_state=${l.state}`;
  for (const cookie of [stateOnly, `${stateOnly}; dp_pkce=`]) {
    const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie });
    assert.equal(r.status, 400, "missing/empty PKCE verifier must short-circuit with 400");
    assert.equal(setCookieOf(r, "dp_session"), undefined, "no session without a PKCE verifier");
  }
  assert.equal(hits.length, 0, "hits must stay 0: never POST an empty code_verifier (client_secret stays home)");
});

// --- T12-D2 RED: PUBLIC_ORIGIN redirectUri derivation + config-gated Secure cookies ---
test("T12-D2: PUBLIC_ORIGIN https ⇒ authorize redirect_uri derives from origin (not hardcoded localhost)", async () => {
  const base = await startApp({}, { env: { PUBLIC_ORIGIN: "https://drivejuke.test", OWNER_EMAIL: "owner@example.test" } });
  const { r } = await login(base);
  const u = new URL(String(r.headers.get("location")));
  assert.equal(u.searchParams.get("redirect_uri"), "https://drivejuke.test/api/auth/callback", "R1: redirect_uri must derive from PUBLIC_ORIGIN");
  assert.notEqual(u.searchParams.get("redirect_uri"), REDIRECT_URI, "R1: must not remain the hardcoded localhost default");
});

test("T12-D2: PUBLIC_ORIGIN https ⇒ dp_state/dp_pkce login cookies carry Secure", async () => {
  const base = await startApp({}, { env: { PUBLIC_ORIGIN: "https://drivejuke.test", OWNER_EMAIL: "owner@example.test" } });
  const { r } = await login(base);
  for (const name of ["dp_state", "dp_pkce"] as const) {
    const c = setCookieOf(r, name);
    assert.ok(c, `prod env must set ${name}`);
    assert.ok(attrsOf(c).includes("secure"), `R2: ${name} Set-Cookie must carry Secure when PUBLIC_ORIGIN is set`);
  }
});

test("T12-D2: PUBLIC_ORIGIN https ⇒ dp_session on callback success carries Secure", async () => {
  const base = await startApp({}, { env: { PUBLIC_ORIGIN: "https://drivejuke.test", OWNER_EMAIL: "decoded.user@example.test" } });
  const l = await login(base);
  const cb = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(cb.status, 302, "prod-env callback must still establish the session");
  const sc = setCookieOf(cb, "dp_session");
  assert.ok(sc, "callback success must set dp_session");
  assert.ok(attrsOf(sc).includes("secure"), "R2: dp_session Set-Cookie must carry Secure when PUBLIC_ORIGIN is set");
});

test("T12-D2 guard: PUBLIC_ORIGIN unset ⇒ localhost redirectUri and non-Secure dp_session unchanged", async () => {
  const base = await startApp();
  const l = await login(base);
  const u = new URL(String(l.r.headers.get("location")));
  assert.equal(u.searchParams.get("redirect_uri"), REDIRECT_URI, "R4 guard: dev redirectUri stays http://localhost:3000/api/auth/callback");
  const cb = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  const sc = setCookieOf(cb, "dp_session");
  assert.ok(sc, "dev profile still issues dp_session");
  assert.ok(!attrsOf(sc).includes("secure"), "R4 guard: dp_session stays non-Secure when PUBLIC_ORIGIN is unset");
});

test("T12-D3: non-owner completes OAuth ⇒ 302 to FIXED LITERAL /?auth_error=forbidden, ZERO token saves, no dp_session, OAuth cookies cleared", async () => {
  const base = await startApp({}, { env: { OWNER_EMAIL: "owner@example.test" } }); const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=c1`, { cookie: l.cookie });
  assert.equal(r.status, 302, "green-path invariant: non-owner still gets a 302 (RED drivers are Location + save-count)");
  assert.equal(r.headers.get("location"), "/?auth_error=forbidden", "R4/F1(i): FIXED LITERAL target — no interpolated origin, no tokens (today: /)");
  assert.deepEqual(saves, [], "R4/N6: non-owner tokens must never persist (today: 1 save)");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "R4: no dp_session issued to a non-owner");
  assertCleared(r, "dp_state"); assertCleared(r, "dp_pkce");
});

test("T12-D3: owner session ⇒ 200; non-owner valid session ⇒ 403 {error:FORBIDDEN} (stale-session defense, M-7(ii) verbatim-case)", async () => {
  const base = await startApp({}, { env: { OWNER_EMAIL: "owner@example.test" } }); const cfg = loadConfig(env({ OWNER_EMAIL: "owner@example.test" }));
  const now = Math.floor(Date.now() / 1000);
  const owner = signSession({ email: "owner@example.test", exp: now + 600 }, cfg.sessionKey);
  assert.equal((await get(base, "/api/_protected", { cookie: `dp_session=${owner}` })).status, 200, "green-guard control: owner session passes");
  const r = await get(base, "/api/_protected", { cookie: `dp_session=${signSession({ email: EMAIL, exp: now + 600 }, cfg.sessionKey)}` });
  assert.equal(r.status, 403, "R5: valid-HMAC non-owner session must 403 (today: 200 — allowlist absent)");
  assert.deepEqual(await r.json(), { error: "FORBIDDEN" }, "R5: 403 body is the FORBIDDEN envelope");
  const caseVariant = signSession({ email: "Owner@example.test", exp: now + 600 }, cfg.sessionKey);
  assert.equal((await get(base, "/api/_protected", { cookie: `dp_session=${caseVariant}` })).status, 403, "M-7(ii): match is verbatim-case — Owner@ ≠ owner@");
});

test("T12-D3 (F5 fail-closed): dropped app.set('ownerEmail') ⇒ 403-for-all, NEVER a next() bypass (no owner !== undefined loophole)", () => {
  const cfg = loadConfig(env());
  const cookie = `dp_session=${signSession({ email: "owner@example.test", exp: Math.floor(Date.now() / 1000) + 600 }, cfg.sessionKey)}`;
  const req = { app: { get: (k: string): unknown => (k === "sessionKey" ? cfg.sessionKey : undefined) }, headers: { cookie } } as unknown as Request;
  let nexted = false, code = 0, body: unknown = null;
  const res = { locals: {}, status(c: number) { code = c; return this; }, json(b: unknown) { body = b; return this; } } as unknown as ExpressResponse;
  requireAuth(req, res, (): void => { nexted = true; });
  assert.equal(nexted, false, "R6: a missing ownerEmail registry key must NOT fall through (today: silent bypass — the owner!==undefined loophole shape)");
  assert.equal(code, 403, "R6: fail-closed ⇒ 403 for EVERY session when the key is absent");
  assert.deepEqual(body, { error: "FORBIDDEN" }, "R6: 403 FORBIDDEN envelope");
});

// --- Step 6 (SEC-TIMEOUT-01) RED: stalled callback exchange (real loopback stall server; GOOGLE_API_BASE seam) ---
const AUTH_BOUND_MS = 10_000;
const AUTH_WATCHDOG_MS = AUTH_BOUND_MS + 3_000;
interface SwapServer { url: string; hits: number; setMode: (m: "headers-stall" | "body-stall" | "ok") => void; close: () => Promise<void> }
async function startSwapServer(): Promise<SwapServer> {
  let hits = 0;
  let mode: "headers-stall" | "body-stall" | "ok" = "headers-stall";
  const srv = createHttpServer((req, res) => {
    hits++;
    req.resume();
    if (mode === "headers-stall") return;
    if (mode === "body-stall") { res.writeHead(200, { "content-type": "application/json" }); res.write('{"access_token":"ya29.x"'); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(goodBody());
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, get hits() { return hits; }, setMode: (m) => { mode = m; }, close: async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); } };
}
async function startStallApp(swap: { url: string }): Promise<string> { // url-only seam: SwapServer and the JWKS-stall rig below both satisfy it
  saves.length = 0; hits.length = 0; saved.length = 0;
  const cfg = loadConfig(env({ GOOGLE_API_BASE: swap.url }));
  const tokenStore = {
    save: async (sub: string, t?: { refresh_token?: string }) => { saves.push({ sub }); saved.push({ sub, refresh_token: t?.refresh_token ?? "" }); },
    clear: async (): Promise<void> => {},
    getAccessToken: async (): Promise<string> => "unused",
    getRefreshToken: async (): Promise<string | null> => null,
  } as unknown as TokenStore;
  const a = new MockAgent();
  a.enableNetConnect((h: string) => h.includes("127.0.0.1")); // loopback passthrough (app + stall server); non-loopback hard-fails
  setGlobalDispatcher(a);
  cleanups.push(() => a.close());
  const app = createApp({ cfg, tokenStore });
  const s = app.listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }));
  await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
// Client fetch carries a test-side AbortController fired AT the watchdog so teardown can destroy the client
// socket after the red verdict. The server has no timeout pre-fix, so the verdict is still the watchdog.
async function callbackWithinBound(base: string, cookie: string, state: string, ms: number): Promise<{ status: number; body: string; elapsed: number; setCookies: string[] }> {
  const t0 = Date.now();
  const ac = new AbortController();
  const work = (async (): Promise<{ status: number; body: string; setCookies: string[] }> => { const r = await fetch(`${base}/api/auth/callback?state=${state}&code=x`, { headers: { cookie }, signal: ac.signal, redirect: "manual" }); return { status: r.status, body: await r.text(), setCookies: r.headers.getSetCookie() }; })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_res, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error("WATCHDOG_TIMEOUT")); }, ms); });
  try { const out = await Promise.race([work, watchdog]); return { ...out, elapsed: Date.now() - t0 }; }
  finally { if (timer) clearTimeout(timer); void work.catch(() => undefined); }
}
test("SEC-TIMEOUT-01 RED (callback, headers-stall): stalled exchange fails within 10s bound with 401 TOKEN_EXCHANGE_FAILED, zero saves, no dp_session", async () => {
  const swap = await startSwapServer();
  try {
    const base = await startStallApp(swap);
    const l = await login(base);
    let out: { status: number; body: string; elapsed: number; setCookies: string[] } | null = null;
    let wd = false;
    try { out = await callbackWithinBound(base, l.cookie, l.state, AUTH_WATCHDOG_MS); } catch (e) { wd = String(e).includes("WATCHDOG_TIMEOUT"); }
    assert.ok(!wd && out !== null, `stalled callback exchange must settle within the ${AUTH_WATCHDOG_MS}ms watchdog (hang proves no per-attempt timeout)`);
    assert.ok(out!.elapsed >= 9_000 && out!.elapsed < AUTH_WATCHDOG_MS, `abort at spec bound, not instantly (elapsed ${out!.elapsed}ms)`);
    assert.equal(out!.status, 401, "stall maps to the preserved 401 TOKEN_EXCHANGE_FAILED path");
    assert.deepEqual(JSON.parse(out!.body), { error: "TOKEN_EXCHANGE_FAILED" }, "401 body is exactly {error:TOKEN_EXCHANGE_FAILED}");
    assert.equal(out!.setCookies.some((c) => c.startsWith("dp_session=")), false, "no dp_session Set-Cookie on the stalled-exchange failure path (REV-TIMEOUT-01/C1)");
    assert.ok(out!.setCookies.some((c) => c.startsWith("dp_state=") && /(?:Max-Age=0\b|Expires=[^;]*1970)/i.test(c)), "failure path clears dp_state (clearOAuthCookies, auth.ts failure branch)");
    assert.ok(out!.setCookies.some((c) => c.startsWith("dp_pkce=") && /(?:Max-Age=0\b|Expires=[^;]*1970)/i.test(c)), "failure path clears dp_pkce");
    assert.equal(saves.length, 0, "zero token saves on stall (validate-before-save preserved)");
    assert.equal(swap.hits, 1, "exactly one exchange dispatch — NO retry (auth code is single-use)");
  } finally { await swap.close(); }
});
test("SEC-TIMEOUT-01 RED (callback, body-stall): headers then stalled body fails within bound with 401 TOKEN_EXCHANGE_FAILED, zero saves, no dp_session (fetch-signal body governance)", async () => {
  const swap = await startSwapServer();
  swap.setMode("body-stall");
  try {
    const base = await startStallApp(swap);
    const l = await login(base);
    let out: { status: number; body: string; elapsed: number; setCookies: string[] } | null = null;
    let wd = false;
    try { out = await callbackWithinBound(base, l.cookie, l.state, AUTH_WATCHDOG_MS); } catch (e) { wd = String(e).includes("WATCHDOG_TIMEOUT"); }
    assert.ok(!wd && out !== null, "body-stalled exchange must settle within watchdog (hang disproves governance — return to architect, no silent second timer)");
    assert.ok(out!.elapsed >= 9_000 && out!.elapsed < AUTH_WATCHDOG_MS, `body abort at spec bound (elapsed ${out!.elapsed}ms)`);
    assert.equal(out!.status, 401, "body stall maps to the preserved 401 path (upstream.json() abort => null => TOKEN_EXCHANGE_FAILED)");
    assert.deepEqual(JSON.parse(out!.body), { error: "TOKEN_EXCHANGE_FAILED" });
    assert.equal(out!.setCookies.some((c) => c.startsWith("dp_session=")), false, "no dp_session Set-Cookie on the body-stall failure path (REV-TIMEOUT-01/C1)");
    assert.equal(saves.length, 0, "zero saves on body stall");
    assert.equal(swap.hits, 1, "exactly one exchange dispatch — no retry");
  } finally { await swap.close(); }
});

// --- JWKS amendments RED (merged-tree remote-verbatim server/jwks.ts; developer amendments follow) ---
// (a) JWKS fetch stall, (b) email_verified gate. RED now against verbatim jwks.ts (fetch at :28 has
// NO signal; claims gates :51-56 never inspect email_verified); GREEN after developer adds the 10s
// signal at jwks.ts:28 and the explicit-false email_verified rejection beside :53-56. Stall legs
// reuse the Step 6 watchdog rig (callbackWithinBound, AUTH_BOUND_MS=10_000) with a 12s watchdog per
// assignment (green leg settles ~10s and takes ~10s wall-clock; red leg costs the full watchdog).
const JWKS_WATCHDOG_MS = 12_000;
interface JwksStallServer { url: string; certsHits: number; tokenHits: number; close: () => Promise<void> }
async function startJwksStallServer(mode: "headers-stall" | "body-stall"): Promise<JwksStallServer> {
  let certsHits = 0;
  let tokenHits = 0;
  const srv = createHttpServer((req, res) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname === "/oauth2/v3/certs") {
      certsHits++;
      if (mode === "headers-stall") return; // accept and never respond headers
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.write('{\"keys\":[{\"kty\":\"RSA\"'); // headers + partial JSON body, no terminating chunk
      return;
    }
    if (pathname === "/oauth2/token") {
      tokenHits++;
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(goodBody()); // valid RS256 id_token (known kid, correct iss/aud/exp/sub) so execution reaches fetchJwks
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, get certsHits() { return certsHits; }, get tokenHits() { return tokenHits; }, close: async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); } };
}
test("JWKS RED (certs headers-stall): stalled JWKS fetch settles 401 TOKEN_EXCHANGE_FAILED within bound, certs hits==1, zero saves, no dp_session", async () => {
  const stall = await startJwksStallServer("headers-stall");
  try {
    clearJwksCache();
    const base = await startStallApp(stall);
    const l = await login(base);
    let out: { status: number; body: string; elapsed: number; setCookies: string[] } | null = null;
    let wd = false;
    try { out = await callbackWithinBound(base, l.cookie, l.state, JWKS_WATCHDOG_MS); } catch (e) { wd = String(e).includes("WATCHDOG_TIMEOUT"); }
    assert.ok(!wd && out !== null, `JWKS headers-stall must settle within the ${JWKS_WATCHDOG_MS}ms watchdog (watchdog won => unbounded fetch in server/jwks.ts; certsHits=${stall.certsHits} tokenHits=${stall.tokenHits} saves=${saves.length})`);
    assert.ok(out!.elapsed >= 9_000 && out!.elapsed < JWKS_WATCHDOG_MS, `JWKS abort at the 10s spec bound, not instantly (elapsed ${out!.elapsed}ms)`);
    assert.equal(out!.status, 401, "JWKS stall maps to the preserved 401 TOKEN_EXCHANGE_FAILED path");
    assert.deepEqual(JSON.parse(out!.body), { error: "TOKEN_EXCHANGE_FAILED" }, "401 body is exactly {error:TOKEN_EXCHANGE_FAILED}");
    assert.equal(out!.setCookies.some((c) => c.startsWith("dp_session=")), false, "no dp_session Set-Cookie on the JWKS-stall failure path");
    assert.equal(saves.length, 0, "zero token saves on JWKS stall (validate-before-save preserved)");
    assert.equal(stall.certsHits, 1, "exactly one JWKS fetch — stall throws before any kid-miss refetch");
    assert.equal(stall.tokenHits, 1, "exactly one token exchange — no retry (auth code is single-use)");
  } finally { await stall.close(); }
});
test("JWKS RED (certs body-stall): headers then stalled JWKS body settles 401 within bound (fetch-signal governs res.json()), certs hits==1, zero saves", async () => {
  const stall = await startJwksStallServer("body-stall");
  try {
    clearJwksCache();
    const base = await startStallApp(stall);
    const l = await login(base);
    let out: { status: number; body: string; elapsed: number; setCookies: string[] } | null = null;
    let wd = false;
    try { out = await callbackWithinBound(base, l.cookie, l.state, JWKS_WATCHDOG_MS); } catch (e) { wd = String(e).includes("WATCHDOG_TIMEOUT"); }
    assert.ok(!wd && out !== null, `JWKS body-stall must settle within the ${JWKS_WATCHDOG_MS}ms watchdog (watchdog won => the fetch signal does not govern res.json() on this leg; certsHits=${stall.certsHits} tokenHits=${stall.tokenHits} saves=${saves.length})`);
    assert.ok(out!.elapsed >= 9_000 && out!.elapsed < JWKS_WATCHDOG_MS, `JWKS body abort at the 10s spec bound (elapsed ${out!.elapsed}ms)`);
    assert.equal(out!.status, 401, "JWKS body stall maps to the preserved 401 path (aborted res.json() => null => JWKS_MALFORMED/FETCH_FAILED => 401)");
    assert.deepEqual(JSON.parse(out!.body), { error: "TOKEN_EXCHANGE_FAILED" });
    assert.equal(out!.setCookies.some((c) => c.startsWith("dp_session=")), false, "no dp_session Set-Cookie on the JWKS body-stall failure path");
    assert.equal(saves.length, 0, "zero saves on JWKS body stall");
    assert.equal(stall.certsHits, 1, "exactly one JWKS fetch — no kid-miss refetch after a thrown stall");
    assert.equal(stall.tokenHits, 1, "exactly one token exchange — no retry");
  } finally { await stall.close(); }
});
test("JWKS RED (email_verified=false boolean): otherwise-valid RS256 token rejected 401, zero saves, no dp_session (SEC-EMAILVER-01)", async () => {
  const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ claims: { email_verified: false } }) });
  const base = await startApp({ body });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, `email_verified=false must fail closed 401 with zero saves (observed status=${r.status} saves=${saves.length} — verbatim code saves+302)`);
  assert.equal(saves.length, 0, "zero saves for an explicitly unverified email");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session for email_verified=false");
});
test("JWKS RED (email_verified=\"false\" string): otherwise-valid RS256 token rejected 401, zero saves, no dp_session (SEC-EMAILVER-01)", async () => {
  const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ claims: { email_verified: "false" } }) });
  const base = await startApp({ body });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, `email_verified="false" must fail closed 401 with zero saves (observed status=${r.status} saves=${saves.length} — verbatim code saves+302)`);
  assert.equal(saves.length, 0, "zero saves for string-\"false\" email_verified");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session for email_verified=\"false\"");
});
test("JWKS GUARD (alg=HS256): non-RS256 header alg with non-empty signature segment -> 401, zero saves, no dp_session", async () => {
  const tok = forgeIdToken({ header: { alg: "HS256", kid: JWKS_KID } });
  assert.ok((tok.split(".")[2] ?? "").length > 0, "guard token must carry a non-empty signature segment (alg-pin path, not empty-segment path)");
  const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: tok });
  const base = await startApp({ body });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, "non-RS256 alg must fail closed 401 (algorithm pinning at jwks.ts header gate)");
  assert.equal(saves.length, 0, "zero saves for non-RS256 alg");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session for HS256-headed token");
});
test("JWKS GUARD (array aud containing client id): -> 401 strict-equality rejection, zero saves, no dp_session", async () => {
  const body = JSON.stringify({ access_token: "ya29.t", refresh_token: "rt-t", expires_in: 3600, id_token: forgeIdToken({ claims: { aud: ["cid", "other-client"] } }) });
  const base = await startApp({ body });
  const l = await login(base);
  const r = await get(base, `/api/auth/callback?state=${l.state}&code=x`, { cookie: l.cookie });
  assert.equal(r.status, 401, "array aud must fail closed 401 even when it contains the client id (strict string equality)");
  assert.equal(saves.length, 0, "zero saves for array aud");
  assert.equal(setCookieOf(r, "dp_session"), undefined, "no dp_session for array-aud token");
});
