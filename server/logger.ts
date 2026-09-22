// M-06 (plan §1.7): single structured JSON-lines logger with automatic secret redaction.
export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
}

// M-06 auto-redact list — security events (e.g. decrypt failures) emit at warn.
const REDACT = new Set([
  "client_secret", "refresh_token", "access_token", "code",
  "code_verifier", "Authorization", "cookie", "dp_session",
  "email", "sub", // DPDP F8: personal-data keys — redacted at any depth
]);

/** F2 recursive redact: redact-list keys at ANY depth; any value type under a secret key (objects/
 * arrays/buffers) becomes "[redacted]". Numeric values under `code` pass through — HTTP/player
 * status codes (tests/logger.test.ts pins `code: 500`); all other keys merge through unchanged. */
function redact(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (REDACT.has(k)) out[k] = k === "code" && typeof v === "number" ? v : "[redacted]";
    else out[k] = typeof v === "object" && v !== null ? walk(v) : v;
  }
  return out;
}
/** Value walker: null/primitives verbatim (R1: null array elements never reach getPrototypeOf); arrays map;
 * Buffer/Date pass (documented non-secret pass-through); else re-enter redact() so redact-list keys redact on class instances too (R2). */
function walk(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(walk);
  if (v instanceof Date || v instanceof Buffer) return v;
  return redact(v as Record<string, unknown>);
}

export function createLogger(sink?: (line: string) => void): Logger {
  // Default sink resolves process.stdout.write per call (never bound at creation) so test-time
  // process.stdout.write patching (m13 log capture) observes every emitted line.
  const write: (line: string) => void = sink ?? ((line: string): void => { process.stdout.write(`${line}\n`); });
  const emit = (level: string, event: string, fields?: Record<string, unknown>): void => {
    // level/event win over colliding field keys; one single-line JSON object per call.
    write(JSON.stringify({ ...redact(fields ?? {}), level, event }));
  };
  return {
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
  };
}
