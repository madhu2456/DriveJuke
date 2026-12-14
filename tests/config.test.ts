import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../server/config.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DP_SESSION_KEY: KEY,
    DRIVEJUKE_TOKEN_KEY: KEY,
    PORT: "3000",
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    ...overrides,
  };
}

test("missing DP_SESSION_KEY throws", () => {
  assert.throws(() => loadConfig({ DRIVEJUKE_TOKEN_KEY: KEY }), /DP_SESSION_KEY/);
});

test("bad DP_SESSION_KEY (16 decoded bytes) throws", () => {
  const bad = Buffer.alloc(16, 7).toString("base64");
  assert.throws(() => loadConfig(env({ DP_SESSION_KEY: bad })), /DP_SESSION_KEY/);
});

test("empty GOOGLE_API_BASE and BUNDLE_GATE_BYTES fall back to defaults", () => {
  const cfg = loadConfig(env({ GOOGLE_API_BASE: "", BUNDLE_GATE_BYTES: "" }));
  assert.equal(cfg.googleApiBase, "https://www.googleapis.com");
  assert.equal(cfg.bundleGateBytes, 153600);
  assert.equal(cfg.port, 3000);
});

test("redirectUri derives from port", () => {
  const cfg = loadConfig(env({ PORT: "3000" }));
  assert.equal(cfg.redirectUri, "http://localhost:3000/api/auth/callback");
});

test("googleTokenUrl: default base maps to oauth2.googleapis.com/token", () => {
  const cfg = loadConfig(env({ GOOGLE_API_BASE: "" }));
  assert.equal(cfg.googleTokenUrl, "https://oauth2.googleapis.com/token");
});

test("googleTokenUrl: non-default base maps to base/oauth2/token", () => {
  const cfg = loadConfig(env({ GOOGLE_API_BASE: "http://127.0.0.1:9" }));
  assert.equal(cfg.googleTokenUrl, "http://127.0.0.1:9/oauth2/token");
});

// --- T12-D2 RED: PUBLIC_ORIGIN → redirectUri derivation + fail-closed validation ---
test("T12-D2: PUBLIC_ORIGIN https ⇒ redirectUri from origin + secureCookies true", () => {
  const cfg = loadConfig(env({ PUBLIC_ORIGIN: "https://drivejuke.madhudadi.com/", OWNER_EMAIL: "owner@example.test" }));
  const bare = loadConfig(env({ PUBLIC_ORIGIN: "https://drivejuke.madhudadi.com", OWNER_EMAIL: "owner@example.test" }));
  assert.equal(cfg.redirectUri, "https://drivejuke.madhudadi.com/api/auth/callback"); // Step 6 .com literal (atomic move; derivation green)
  assert.equal(bare.redirectUri, cfg.redirectUri, "trailing slash stripped before join (no //api join bug)"); // RED: PUBLIC_ORIGIN ignored today
  assert.equal(cfg.secureCookies, true); // RED: field does not exist yet (undefined)
});

test("T12-D2: non-https or schemeless PUBLIC_ORIGIN throws (fail-closed)", () => {
  assert.throws(() => loadConfig(env({ PUBLIC_ORIGIN: "http://insecure.example" })), /PUBLIC_ORIGIN/, "http:// must be rejected, never silently accepted"); // RED: ignored today
  assert.throws(() => loadConfig(env({ PUBLIC_ORIGIN: "drivejuke.madhudadi.com" })), /PUBLIC_ORIGIN/, "schemeless value must be rejected (must start with https://)"); // RED: ignored today
});

test("T12-D3: PUBLIC_ORIGIN without OWNER_EMAIL throws (fail-closed prod pairing)", () => {
  assert.throws(() => loadConfig(env({ PUBLIC_ORIGIN: "https://drivejuke.madhudadi.com" })), /OWNER_EMAIL/, "R1/DoD: prod cannot boot without the allowlist key (today: no throw)");
  assert.throws(() => loadConfig(env({ PUBLIC_ORIGIN: "https://drivejuke.madhudadi.com", OWNER_EMAIL: "" })), /OWNER_EMAIL/, "R1/fail-closed: empty OWNER_EMAIL must NOT slip past the pairing — no silent allow-everyone in prod");
});

test("T12-D3: OWNER_EMAIL parsed+trimmed; dev mode without it still loads (allowlist inactive)", () => {
  assert.equal(loadConfig(env({ OWNER_EMAIL: "me@example.test" })).ownerEmail, "me@example.test", "R2: ownerEmail lands on AppConfig (today: undefined)");
  assert.equal(loadConfig(env({ OWNER_EMAIL: "  me@example.test  " })).ownerEmail, "me@example.test", "M-7(i): paste-whitespace trimmed at parse only (downstream match stays verbatim-case)");
  assert.equal(loadConfig(env()).ownerEmail, "", "dev/unset ⇒ '' sentinel = allowlist inactive, never undefined");
});

test("T12-D3 (F1-LOW): PUBLIC_ORIGIN must be a BARE https origin — userinfo, path, query, hash, non-canonical origin rejected", () => {
  for (const bad of ["https://user@drivejuke.test", "https://drivejuke.test/extra", "https://drivejuke.test?x=1", "https://drivejuke.test#frag", "https://DRIVEJUKE.test"]) assert.throws(() => loadConfig(env({ PUBLIC_ORIGIN: bad })), /PUBLIC_ORIGIN/, `${bad} must fail the new URL() origin check (today: startsWith("https://") accepts it)`);
  assert.equal(loadConfig(env({ PUBLIC_ORIGIN: "https://drivejuke.test", OWNER_EMAIL: "owner@example.test" })).redirectUri, "https://drivejuke.test/api/auth/callback", "guard: canonical bare origin still accepted");
});
