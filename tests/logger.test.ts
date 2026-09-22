import assert from "node:assert/strict";
import { test } from "node:test";
import { createLogger } from "../server/logger.ts";

// M-06 redact list (plan §1.7): every key must render `[redacted]` in info AND warn.
const REDACT = [
  "client_secret", "refresh_token", "access_token", "code",
  "code_verifier", "Authorization", "cookie", "dp_session",
] as const;

function grab(): { lines: string[]; sink: (line: string) => void } {
  const lines: string[] = [];
  return { lines, sink: (line) => { lines.push(line); } };
}

test("M-06 info: every redact-list key renders [redacted] and no secret leaks", () => {
  const { lines, sink } = grab();
  const log = createLogger(sink);
  const SECRET = "s3cr3t-info-001";
  log.info("oauth_token_received", Object.fromEntries(REDACT.map((k) => [k, SECRET])));
  assert.equal(lines.length, 1, "one structured line per call");
  const obj = JSON.parse(lines[0]) as Record<string, unknown>;
  for (const k of REDACT) assert.equal(obj[k], "[redacted]", `key ${k} not redacted in info`);
  assert.ok(!lines[0].includes(SECRET), "raw secret must never appear in the info line");
});

test("M-06 warn: every redact-list key renders [redacted]; security events emit at warn", () => {
  const { lines, sink } = grab();
  const log = createLogger(sink);
  const SECRET = "s3cr3t-warn-002";
  log.warn("token_store_decrypt_failed", { ...Object.fromEntries(REDACT.map((k) => [k, SECRET])), reason: "bad_tag" });
  assert.equal(lines.length, 1, "one structured line per call");
  const obj = JSON.parse(lines[0]) as Record<string, unknown>;
  for (const k of REDACT) assert.equal(obj[k], "[redacted]", `key ${k} not redacted in warn`);
  assert.ok(!lines[0].includes(SECRET), "raw secret must never appear in the warn line");
  assert.equal(obj.level, "warn", "security events must log at warn");
  assert.equal(obj.event, "token_store_decrypt_failed");
});

test("M-06 shape: one single-line JSON object per call with level, event, merged fields", () => {
  const { lines, sink } = grab();
  const log = createLogger(sink);
  log.info("player_error", { fileId: "f-123", code: 500 });
  assert.equal(lines.length, 1, "exactly one line per call");
  assert.ok(!lines[0].includes("\n"), "structured line must be single-line JSON (JSON Lines)");
  const obj = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(obj.level, "info");
  assert.equal(obj.event, "player_error");
  assert.equal(obj.fileId, "f-123");
  assert.equal(obj.code, 500, "fields must merge into the structured line");
});
