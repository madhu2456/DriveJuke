import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { Response as ExpressResponse } from "express";
import type { AppConfig } from "../config.ts";
import { createLogger } from "../logger.ts";
import { verifyIdToken } from "../jwks.ts";
import { readCookie, requireAuth } from "../middleware/requireAuth.ts";
import { signSession } from "../session.ts";
import type { TokenPair, TokenStore } from "../tokenStore.ts";

// M-03/ADV-1: no Domain; Secure config-gated by PUBLIC_ORIGIN (T12-D2; n4 revisit trigger: docs/setup.md)
export interface CookieFlags { httpOnly: true; sameSite: "lax"; path: "/"; secure: boolean }
export function cookieFlags(cfg: AppConfig): CookieFlags {
  return { httpOnly: true, sameSite: "lax", path: "/", secure: cfg.secureCookies };
}
const log = createLogger(); // single M-06 logger — F-1(c) degraded-path warn (login_no_refresh_token)

/** C-12: ONE helper clears BOTH OAuth cookies; success, mismatch, error, and logout all route through it. */
export function clearOAuthCookies(res: ExpressResponse, flags: CookieFlags): void { // F2-LOW: flags REQUIRED — a missing `{secure}` would silently downgrade clearCookie attrs below prod Secure
  res.clearCookie("dp_state", flags);
  res.clearCookie("dp_pkce", flags);
}

/** C-06 remediation (replaces the old N-C14 "signature skipped deliberately" skip): the id_token RS256
 * JWS is now verified against Google's JWKS (TLS from the default Google endpoint, C-06 seam in
 * config.ts) with iss/aud/exp enforced — see server/jwks.ts for the documented trust decision.
 * Verification is fail-closed: ANY mismatch (signature, iss, aud, exp, JWKS fetch failure) → null → 401-class. */

export function createAuthRouter(deps: { cfg: AppConfig; tokenStore: TokenStore }): Router {
  const { cfg, tokenStore } = deps;
  const router = Router();
  const FLAGS = cookieFlags(cfg); // T12-D2: per-config flags — Secure iff PUBLIC_ORIGIN set; consumed by all 3 set-sites + every clear below

  // B-02: random state + PKCE verifier issued as HttpOnly/SameSite=Lax cookies (M-03), then 302 to the authorize URL.
  router.get("/api/auth/login", (_req, res) => {
    const state = randomBytes(32).toString("base64url");
    const pkce = randomBytes(32).toString("base64url");
    res.cookie("dp_state", state, { ...FLAGS, maxAge: 600 * 1000 });
    res.cookie("dp_pkce", pkce, { ...FLAGS, maxAge: 600 * 1000 });
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth"); // authorize host hardcoded in server/ (N-C16)
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", cfg.redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("access_type", "offline"); // F-1(a): without offline Google never issues a refresh_token → every login would lose the refresh grant
    u.searchParams.set("scope", "openid email https://www.googleapis.com/auth/drive.readonly"); // H-08
    u.searchParams.set("state", state);
    u.searchParams.set("code_challenge", createHash("sha256").update(pkce).digest("base64url"));
    u.searchParams.set("code_challenge_method", "S256");
    res.redirect(302, u.toString());
  });

  // B-02 rationale: login-CSRF via top-level GET callback — SameSite=Lax does NOT block top-level GET navigations, so state must be compared fail-closed (M-04 length guard).
  router.get("/api/auth/callback", async (req, res) => {
    const given = Buffer.from(typeof req.query.state === "string" ? req.query.state : "");
    const expected = Buffer.from(readCookie(req.headers.cookie, "dp_state"));
    if (given.length === 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) { clearOAuthCookies(res, FLAGS); res.status(400).send("STATE_MISMATCH"); return; }
    // Call site #2 of four (B-03): direct cfg.googleTokenUrl — server/googleUrls.ts does not exist before T3.
    // F-4: dp_state present but dp_pkce absent/empty → short-circuit 400 BEFORE the exchange (never POST an empty code_verifier; never leak client_secret needlessly).
    const verifier = readCookie(req.headers.cookie, "dp_pkce");
    if (!verifier) { clearOAuthCookies(res, FLAGS); res.status(400).json({ error: "PKCE_REQUIRED" }); return; }
    const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: "authorization_code", code: typeof req.query.code === "string" ? req.query.code : "", code_verifier: verifier, redirect_uri: cfg.redirectUri });
    const upstream = await fetch(cfg.googleTokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const parsed = upstream ? ((await upstream.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string } | null) : null;
    const claims = parsed?.id_token ? await verifyIdToken(parsed.id_token, cfg) : null;
    // NEW-03(a) validate-before-save: ok status AND id_token AND VERIFIED sub precede save (C-06: sub is trusted only after RS256+iss+aud+exp verification). non-2xx/5xx/missing id_token ⇒ graceful 401-class abort: ZERO saves, no dp_session, no 302, no crash.
    if (!upstream?.ok || !parsed?.access_token || !claims?.sub) { clearOAuthCookies(res, FLAGS); res.status(401).json({ error: "TOKEN_EXCHANGE_FAILED" }); return; }
    // T12-D3 F16 insertion: allowlist choke BEFORE reuse-read/warn/save — non-owner gets ZERO side effects (no reuse-read, no warn, no save, no dp_session)
    if (cfg.ownerEmail !== "" && (claims.email ?? "") !== cfg.ownerEmail) {
      clearOAuthCookies(res, FLAGS);
      res.redirect(302, "/?auth_error=forbidden"); // FIXED LITERAL target — no free-form/user-controlled redirect (closes the open-redirect / N-03 class by construction)
      return;
    }
    const expires_in = parsed.expires_in ?? 3600;
    // F-1(b): Google omits refresh_token on repeat logins — reuse the stored grant for this sub before falling back.
    let refresh_token = parsed.refresh_token ?? "";
    if (!refresh_token) refresh_token = (await tokenStore.getRefreshToken(claims.sub)) ?? "";
    // F-1(c): no refresh grant anywhere → degrade gracefully (structured warn + access-only save, never a 500); the refresh path then fails closed AUTH_REQUIRED → re-login.
    if (!refresh_token) log.warn("login_no_refresh_token", { sub: claims.sub });
    const pair: TokenPair = { access_token: parsed.access_token, refresh_token, expires_in, expires_at: Math.floor(Date.now() / 1000) + expires_in };
    await tokenStore.save(claims.sub, pair);
    res.cookie("dp_session", signSession({ email: claims.email ?? "", exp: Math.floor(Date.now() / 1000) + 604800 }, cfg.sessionKey), { ...FLAGS, maxAge: 604800 * 1000 }); // TTL = Max-Age = Testing-mode refresh cadence
    clearOAuthCookies(res, FLAGS);
    res.redirect(302, "/"); // N-03: fixed literal "/" — ?next ignored (open-redirect guard)
  });

  router.get("/api/auth/me", requireAuth, (_req, res) => { res.json({ email: (res.locals.session as { email: string }).email }); });

  // C-19: logout mutates state (clears session + OAuth cookies) ⇒ POST only; GET returns 405 (Allow: POST).
  router.post("/api/auth/logout", (_req, res) => { res.clearCookie("dp_session", FLAGS); clearOAuthCookies(res, FLAGS); res.status(204).end(); });
  router.get("/api/auth/logout", (_req, res) => { res.setHeader("Allow", "POST"); res.status(405).json({ error: "METHOD_NOT_ALLOWED" }); });

  return router;
}
