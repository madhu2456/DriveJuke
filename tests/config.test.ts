import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../server/config.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DP_SESSION_KEY: KEY,
    DRIVEPLAYER_TOKEN_KEY: KEY,
    PORT: "3000",
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    ...overrides,
  };
}

test("missing DP_SESSION_KEY throws", () => {
  assert.throws(() => loadConfig({ DRIVEPLAYER_TOKEN_KEY: KEY }), /DP_SESSION_KEY/);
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
