import { verify as cryptoVerify } from "node:crypto";
import type { AppConfig } from "./config.ts";

/** C-06: dependency-free RS256 id_token verification against Google's JWKS.
 * Trust decision (replaces the old "signature skipped deliberately" posture): the JWKS is fetched
 * over TLS from the default Google endpoint (same posture as the token exchange, C-06 seam in
 * config.ts), the RS256 JWS signature is verified with node:crypto against the matched `kid`,
 * and iss/aud/exp are enforced — ANY mismatch (including a failed JWKS fetch) fails closed. */

interface Jwk { kid?: string; kty?: string; alg?: string; use?: string; n?: string; e?: string }

const cache = new Map<string, { keys: Jwk[]; expiresAt: number }>();
/** Test seam: reset the in-memory JWKS cache (per-suite dispatcher swaps make cached keys stale). */
export function clearJwksCache(): void { cache.clear(); }

function maxAgeSeconds(headers: Headers): number {
  const cc = headers.get("cache-control");
  if (!cc) return 300; // conservative default when Google sends no directive
  if (/no-store|no-cache/i.test(cc)) return 0;
  const m = cc.match(/max-age=(\d+)/i);
  return m ? Number(m[1]) : 300;
}

async function fetchJwks(url: string, force = false): Promise<Jwk[]> {
  const now = Date.now();
  const hit = cache.get(url);
  if (!force && hit && hit.expiresAt > now) return hit.keys;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) throw new Error("JWKS_FETCH_FAILED");
  const parsed = (await res.json().catch(() => null)) as { keys?: Jwk[] } | null;
  if (!parsed || !Array.isArray(parsed.keys)) throw new Error("JWKS_MALFORMED");
  cache.set(url, { keys: parsed.keys, expiresAt: Date.now() + maxAgeSeconds(res.headers) * 1000 });
  return parsed.keys;
}

function b64uJson(seg: string): Record<string, unknown> | null {
  try { return JSON.parse(Buffer.from(seg, "base64url").toString("utf8")) as Record<string, unknown>; }
  catch { return null; }
}

/** Verifies the RS256 JWS + iss/aud/exp of a Google id_token; returns the trusted claims or null (fail-closed). */
export async function verifyIdToken(idToken: string, cfg: AppConfig, now = Math.floor(Date.now() / 1000)): Promise<{ sub: string; email: string } | null> {
  try {
    // F-3 guard kept: a non-string id_token (wire-level type confusion) degrades to null → graceful 401-class, never a throw.
    if (typeof idToken !== "string") return null;
    const seg = idToken.split(".");
    if (seg.length !== 3 || !seg[0] || !seg[1] || !seg[2]) return null;
    const header = b64uJson(seg[0]!);
    const claims = b64uJson(seg[1]!);
    if (!header || !claims) return null;
    if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
    // iss/aud/exp BEFORE any trust is granted; aud is Google's rule "must equal this app's client_id".
    if (claims.iss !== "https://accounts.google.com") return null;
    if (claims.aud !== cfg.clientId) return null;
    if (typeof claims.sub !== "string" || claims.sub.length === 0) return null;
    if (typeof claims.exp !== "number" || claims.exp <= now) return null;
    if (claims.email_verified === false || claims.email_verified === "false") return null;
    let keys = await fetchJwks(cfg.googleJwksUrl);
    let jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA" && k.n && k.e && (!k.use || k.use === "sig") && (!k.alg || k.alg === "RS256"));
    if (!jwk) { // kid miss ⇒ key may have rotated while cached: force one bypassing-cache refetch, then fail closed.
      keys = await fetchJwks(cfg.googleJwksUrl, true);
      jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA" && k.n && k.e && (!k.use || k.use === "sig") && (!k.alg || k.alg === "RS256"));
    }
    if (!jwk) return null;
    const ok = cryptoVerify("RSA-SHA256", Buffer.from(`${seg[0]}.${seg[1]}`, "utf8"), { key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" }, Buffer.from(seg[2], "base64url"));
    if (!ok) return null;
    return { sub: claims.sub, email: typeof claims.email === "string" ? claims.email : "" };
  } catch { return null; } // fetch/network/malformed ⇒ fail closed
}
