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

test("F2 recursive redact: nested redact-list keys render [redacted]; nested numeric code passes", () => {
  const { lines, sink } = grab();
  createLogger(sink).info("nested_redact", { ctx: { refresh_token: "s3cr3t-nested-003", code: 500 }, items: [{ client_secret: "s3cr3t-arr-004" }] });
  const obj = JSON.parse(lines[0]) as { ctx: Record<string, unknown>; items: Array<Record<string, unknown>> };
  assert.deepEqual(obj.ctx, { refresh_token: "[redacted]", code: 500 }, "nested secret redacted, nested numeric code passes through");
  assert.deepEqual(obj.items[0], { client_secret: "[redacted]" }, "secrets inside array elements must redact");
  assert.ok(!lines[0].includes("s3cr3t"), "raw nested secrets must never appear in the line");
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

// --- T2 security-gate carry-overs (APPENDED; T1 tests above untouched) ---
test("R1: logger walk tolerates null/undefined array elements without throwing", () => {
  const { lines, sink } = grab();
  const log = createLogger(sink);
  assert.doesNotThrow(() => log.info("array_nulls", { items: [null] }), "null inside an array must not throw");
  assert.doesNotThrow(() => log.warn("array_undefined", { items: [undefined] }), "undefined inside an array must not throw");
  assert.equal(lines.length, 2, "both calls must each emit exactly one structured line");
  assert.equal((JSON.parse(lines[0]) as { items: unknown[] }).items[0], null, "null element must serialize as null");
});

class InstanceHolder { refresh_token: string; note = "ok"; constructor(t: string) { this.refresh_token = t; } }

test("R2: redact-list key on a nested class instance (benign parent key) renders [redacted], no leak", () => {
  const { lines, sink } = grab();
  const SECRET = "s3cr3t-instance-007";
  createLogger(sink).info("instance_redact", { audit: new InstanceHolder(SECRET) });
  assert.equal(lines.length, 1, "one structured line per call");
  const audit = (JSON.parse(lines[0]) as { audit: { refresh_token: unknown; note: unknown } }).audit;
  assert.equal(audit.refresh_token, "[redacted]", "redact-list key on a class instance must be redacted");
  assert.equal(audit.note, "ok", "benign keys on the instance must pass through unchanged");
  assert.ok(!lines[0].includes(SECRET), "raw secret must never appear in the line");
});

// --- T2 security-gate remediation (DPDP F8: APPENDED; existing tests above untouched) ---
test("DPDP F8: email and sub render [redacted] — personal-data keys are on the redact list", () => {
  const { lines, sink } = grab();
  createLogger(sink).warn("login_no_refresh_token", { email: "person@example.test", sub: "google-sub-999" });
  assert.equal(lines.length, 1, "one structured line per call");
  const obj = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(obj.email, "[redacted]", "email must be redacted");
  assert.equal(obj.sub, "[redacted]", "sub must be redacted");
  assert.ok(!lines[0].includes("person@example.test") && !lines[0].includes("google-sub-999"), "raw personal data must never reach the log line");
  assert.equal(obj.level, "warn", "event/level metadata still merges through");
});
