import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { signSession, verifySession } from "../server/session.ts";
import type { SessionPayload } from "../server/session.ts";

const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);
const PAYLOAD: SessionPayload = { email: "user@example.com", exp: 4102444800 };

// Flip first char of the payload segment (last-dot split; base64url-safe replacement).
function tamper(cookie: string): string {
  const i = cookie.lastIndexOf(".");
  const head = i === -1 ? cookie : cookie.slice(0, i);
  return (head[0] === "A" ? "B" : "A") + head.slice(1) + (i === -1 ? "" : cookie.slice(i));
}
// Append 4 chars to the signature segment only, so signature byte length differs.
function extendSignature(cookie: string): string {
  const i = cookie.lastIndexOf(".");
  return i === -1 ? cookie + "AAAA" : cookie.slice(0, i + 1) + cookie.slice(i + 1) + "AAAA";
}

test("M-04 round-trip: signed payload verifies; wrong key → null", () => {
  const cookie = signSession(PAYLOAD, KEY);
  assert.ok(cookie.length > 0, "signSession must return a non-empty cookie");
  const got = verifySession(cookie, KEY);
  assert.ok(got, "valid cookie must verify");
  assert.equal(got.email, PAYLOAD.email, "payload email must round-trip");
  assert.equal(got.exp, PAYLOAD.exp, "payload exp must round-trip");
  assert.equal(verifySession(cookie, OTHER_KEY), null, "different key must reject");
});

test("M-04 tampered cookie → null while the original still verifies", () => {
  const cookie = signSession(PAYLOAD, KEY);
  const flipped = tamper(cookie);
  assert.notEqual(flipped, cookie, "tamper fixture must alter the cookie");
  assert.equal(verifySession(flipped, KEY), null, "tampered cookie must verify to null");
  assert.ok(verifySession(cookie, KEY), "control: untampered cookie unaffected");
});

test("M-04 differing-length signature → null WITHOUT throwing (timingSafeEqual length-guard)", () => {
  const cookie = signSession(PAYLOAD, KEY);
  const longer = extendSignature(cookie);
  assert.notEqual(Buffer.byteLength(longer), Buffer.byteLength(cookie), "fixture must differ in byte length");
  let out: SessionPayload | null = null;
  assert.doesNotThrow(() => { out = verifySession(longer, KEY); }, "length guard must prevent timingSafeEqual throw");
  assert.equal(out, null, "differing-length signature must verify to null");
});

test("M-04 malformed inputs → null, never throw", () => {
  const cookie = signSession(PAYLOAD, KEY);
  assert.equal(verifySession("", KEY), null, "empty cookie → null");
  assert.equal(verifySession("garbage-with-no-structure", KEY), null, "garbage cookie → null");
  assert.ok(verifySession(cookie, KEY), "control: valid cookie still verifies");
});

test("B-01 fail-fast boot: server/index.ts aborts when DP_SESSION_KEY absent", () => {
  // Minimal env WITHOUT DP_SESSION_KEY and WITHOUT --env-file: boot must fail fast.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
  const r = spawnSync(process.execPath, ["server/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."), env, encoding: "utf8", timeout: 5000,
  });
  assert.equal(r.error, undefined, "server must exit, not hang (fail-fast, no listen)");
  assert.notEqual(r.status, 0, "boot must fail with non-zero exit");
  assert.match(r.stderr, /DP_SESSION_KEY/, "loadConfig fail-fast error must name DP_SESSION_KEY");
});
