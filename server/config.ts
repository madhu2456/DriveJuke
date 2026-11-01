import { Buffer } from "node:buffer";

/** T0 config loader: empty-string env values are treated as unset (`||`, not `??`). */
export interface AppConfig {
  port: number;
  tokenKey: Buffer;
  sessionKey: Buffer;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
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
  const tokenKey = decodeKey32(env, "DRIVEPLAYER_TOKEN_KEY");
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
  return {
    port,
    tokenKey,
    sessionKey,
    clientId: env.GOOGLE_CLIENT_ID || "",
    clientSecret: env.GOOGLE_CLIENT_SECRET || "",
    redirectUri: `http://localhost:${port}/api/auth/callback`,
    googleApiBase,
    googleTokenUrl,
    googleJwksUrl,
    bundleGateBytes: Number(env.BUNDLE_GATE_BYTES || 153600),
  };
}
