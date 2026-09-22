import { createHmac, timingSafeEqual } from "node:crypto";

export interface SessionPayload {
  email: string;
  exp: number;
}

/** HMAC-SHA256 over the base64url payload segment; cookie format `payload.signature`. */
export function signSession(p: SessionPayload, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(p)).toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

/** M-04: length check BEFORE timingSafeEqual — differing-length signatures return null, never throw. */
export function verifySession(cookie: string, key: Buffer): SessionPayload | null {
  if (!cookie) return null;
  const i = cookie.lastIndexOf(".");
  if (i <= 0 || i === cookie.length - 1) return null; // malformed structure → null, never throw
  const payload = cookie.slice(0, i);
  const sig = cookie.slice(i + 1);
  const expectedB64 = createHmac("sha256", key).update(payload).digest("base64url");
  // M-04 Buffer.byteLength guard on the signature STRINGS: differing lengths → null, never throw
  // (timingSafeEqual would throw on unequal buffers; equal string lengths ⇒ equal decoded lengths).
  if (Buffer.byteLength(sig) !== Buffer.byteLength(expectedB64)) return null;
  const expected = Buffer.from(expectedB64, "base64url");
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length) return null;
  if (!timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionPayload;
  } catch {
    return null;
  }
}
