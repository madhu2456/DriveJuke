import { Buffer } from "node:buffer";

/** T0 config loader: empty-string env values are treated as unset (`||`, not `??`). */
export interface AppConfig {
  port: number;
  tokenKey: Buffer;
  sessionKey: Buffer;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  publicOrigin: string; // T12-D2: normalized PUBLIC_ORIGIN ("" = dev/unset)
  secureCookies: boolean; // T12-D2: true iff PUBLIC_ORIGIN set (https-only, fail-closed)
  ownerEmail: string; // T12-D3: trimmed OWNER_EMAIL ("" = allowlist inactive — dev/unset sentinel)
  googleApiBase: string;
  googleTokenUrl: string;
  googleJwksUrl: string;
  bundleGateBytes: number;
}

/** Both secret keys must be base64 that decodes to exactly 32 bytes. */
function decodeKey32(env: NodeJS.ProcessEnv, name: string): Buffer {
  const raw = env[name];
  if (!raw) {
    throw new Error(`${name} is required (base64 encoding of 32 bytes)`);
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(`${name} must base64-decode to exactly 32 bytes, got ${key.length}`);
  }
  return key;
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const sessionKey = decodeKey32(env, "DP_SESSION_KEY");
  const tokenKey = decodeKey32(env, "DRIVEJUKE_TOKEN_KEY");
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid PORT: ${String(env.PORT)}`);
  }
  const googleApiBase = env.GOOGLE_API_BASE || "https://www.googleapis.com";
  // C-06 seam: default base → oauth2.googleapis.com; non-default (tests only) → `${base}/oauth2/token`
  const googleTokenUrl = googleApiBase === "https://www.googleapis.com"
    ? "https://oauth2.googleapis.com/token"
    : `${googleApiBase}/oauth2/token`;
  // C-06 seam: JWKS for id_token RS256 verification — same default/non-default seam as the token URL.
  const googleJwksUrl = googleApiBase === "https://www.googleapis.com"
    ? "https://www.googleapis.com/oauth2/v3/certs"
    : `${googleApiBase}/oauth2/v3/certs`;
  const publicOrigin = (env.PUBLIC_ORIGIN || "").replace(/\/+$/, ""); // NEW-4 `||` empty-guard idiom; trailing slashes stripped before join
  if (publicOrigin !== "" && !publicOrigin.startsWith("https://")) {
    throw new Error("PUBLIC_ORIGIN must start with https:// (or be unset for localhost dev)");
  }
  if (publicOrigin !== "") { // T12-D3 F1-LOW: bare-origin hardening — genuine new URL() checks, fail-closed naming PUBLIC_ORIGIN
    let u: URL | null = null;
    try { u = new URL(publicOrigin); } catch { u = null; } // unparseable ⇒ null ⇒ same fail-closed throw (never silently accepted)
    if (u === null || u.username !== "" || u.password !== "" || u.pathname !== "/" || u.search !== "" || u.hash !== "" || u.origin !== publicOrigin) {
      throw new Error("PUBLIC_ORIGIN must be a bare https origin — no userinfo, path, query, or hash (canonical origin only)");
    }
  }
  const secureCookies = publicOrigin.startsWith("https://");
  const ownerEmail = (env.OWNER_EMAIL || "").trim(); // M-7(i): trim paste-whitespace from .env — downstream match stays verbatim-case (M-7(ii))
  if (publicOrigin !== "" && ownerEmail === "") {
    throw new Error("OWNER_EMAIL is required when PUBLIC_ORIGIN is set (fail-closed allowlist)");
  }
  return {
    port,
    tokenKey,
    sessionKey,
    clientId: env.GOOGLE_CLIENT_ID || "",
    clientSecret: env.GOOGLE_CLIENT_SECRET || "",
    publicOrigin,
    secureCookies,
    ownerEmail,
    redirectUri: publicOrigin ? `${publicOrigin}/api/auth/callback` : `http://localhost:${port}/api/auth/callback`, // default = byte-identical to old when unset
    googleApiBase,
    googleTokenUrl,
    googleJwksUrl,
    bundleGateBytes: Number(env.BUNDLE_GATE_BYTES || 153600),
  };
}
