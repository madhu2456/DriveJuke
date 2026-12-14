import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createLogger } from "./logger.ts";

/** Google wire fields (red-test contract: access_token / refresh_token / expires_in / expires_at). */
export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number;
}

const DEFAULT_TOKEN_URL = "https://oauth2.googleapis.com/token";
const EXPIRY_SKEW_SECONDS = 60;
const log = createLogger();

/** AES-256-GCM at rest: file bytes = iv(12) || authTag(16) || ciphertext. */
function encrypt(plain: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function decrypt(raw: Buffer, key: Buffer): string {
  if (raw.length < 28) throw new Error("token store truncated");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export class TokenStore {
  private readonly filePath: string;
  private readonly key: Buffer;
  private readonly oauth: { clientId: string; clientSecret: string; tokenUrl?: string };
  /** H-01: one in-flight refresh promise per sub — N concurrent callers share a single upstream call. */
  private readonly inflight = new Map<string, Promise<TokenPair>>();
  /** H-05: promise mutex serializing read-modify-write of the store file. */
  private mutex: Promise<unknown> = Promise.resolve();

  constructor(filePath: string, key: Buffer, oauth: { clientId: string; clientSecret: string; tokenUrl?: string }) {
    this.filePath = filePath;
    this.key = key;
    this.oauth = oauth;
  }

  async getAccessToken(opts?: { forceRefresh?: boolean }): Promise<string> {
    let map = await this.load();
    let sub = Object.keys(map)[0];
    let pair = sub ? map[sub] : undefined;
    if (!sub || !pair) throw new Error("AUTH_REQUIRED: no stored tokens (login required)");
    let fresh = typeof pair.expires_at === "number" && pair.expires_at > Math.floor(Date.now() / 1000) + EXPIRY_SKEW_SECONDS;
    // F1(a): settle-window guard — a stale pair with no in-flight refresh may be a snapshot taken
    // while a concurrent refresh was rotating the store; re-load once before deciding to refresh
    // so this caller never issues a duplicate refresh on an already-rotated token.
    if (!fresh && !this.inflight.get(sub)) {
      map = await this.load();
      sub = Object.keys(map)[0];
      pair = sub ? map[sub] : undefined;
      if (!sub || !pair) throw new Error("AUTH_REQUIRED: no stored tokens (login required)");
      fresh = typeof pair.expires_at === "number" && pair.expires_at > Math.floor(Date.now() / 1000) + EXPIRY_SKEW_SECONDS;
    }
    if (fresh && !opts?.forceRefresh) return pair.access_token;
    // F-1(c): access-only pair → fail closed AUTH_REQUIRED BEFORE dispatching any upstream refresh (never POST an empty refresh_token).
    if (!pair.refresh_token) throw new Error("AUTH_REQUIRED: no stored refresh token (login required)");
    let pending = this.inflight.get(sub);
    if (!pending) {
      const tracked: Promise<TokenPair> = this.refresh(sub, pair).finally(() => {
        if (this.inflight.get(sub) === tracked) this.inflight.delete(sub); // settle → allow immediate retry, no cooldown
      });
      this.inflight.set(sub, tracked);
      pending = tracked;
    }
    return (await pending).access_token;
  }

  async save(sub: string, t: TokenPair): Promise<void> {
    // F-1(c): refresh_token is no longer a hard requirement — a refreshless pair keeps any stored grant, or persists access-only when none exists (login must never 500 here).
    if (!sub || !t?.access_token) throw new Error("TokenStore.save: sub and TokenPair with access_token are required");
    return this.lock(async () => {
      const map = await this.load();
      const prev = map[sub];
      map[sub] = t.refresh_token ? t : { ...t, refresh_token: prev?.refresh_token ?? "" };
      await this.persist(map);
    });
  }

  /** F-1(b): read the stored refresh grant for a sub (repeat logins where Google omits refresh_token); null when absent. Read-only — no lock needed, consistent with getAccessToken's load. */
  async getRefreshToken(sub: string): Promise<string | null> {
    if (!sub) return null;
    const map = await this.load();
    return map[sub]?.refresh_token || null;
  }

  async clear(sub: string): Promise<void> {
    if (!sub) throw new Error("TokenStore.clear: sub is required");
    return this.lock(async () => {
      const map = await this.load();
      delete map[sub];
      await this.persist(map);
    });
  }

  /** Promise mutex: every critical section runs after the previous settles (success or failure). */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    this.mutex = run.then(() => undefined, () => undefined);
    return run;
  }

  private async load(): Promise<Record<string, TokenPair>> {
    let raw: Buffer;
    try {
      raw = await readFile(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {}; // no store yet (first run) — callers surface AUTH_REQUIRED
      // F4: swallow ONLY ENOENT — any other errno is an UPSTREAM_ERROR-class rejection; a failed
      // read must never rebuild the store from {} (that would silently forget stored tokens).
      throw new Error(`UPSTREAM_ERROR: token store unreadable (${(err as NodeJS.ErrnoException).code || "unknown"})`);
    }
    if (raw.length === 0) return {};
    let plain: string;
    try {
      plain = decrypt(raw, this.key);
    } catch (err) {
      // m13: exactly one structured warn carrying reason only — never key or ciphertext material.
      log.warn("token_store_decrypt_failed", { reason: err instanceof Error && err.message ? err.message : "decrypt_error" });
      throw new Error("AUTH_REQUIRED: token store could not be decrypted (re-login required)");
    }
    try {
      return JSON.parse(plain) as Record<string, TokenPair>;
    } catch {
      // GCM auth already passed here, so plaintext is trusted; reason stays a fixed token (never embed the body).
      log.warn("token_store_decrypt_failed", { reason: "invalid_json" });
      throw new Error("AUTH_REQUIRED: token store corrupt (re-login required)");
    }
  }

  /** H-05: mkdir 0700 → unique tmp `tokens.enc.<pid>.<rand>` written 0600 → atomic rename. Call under lock. */
  private async persist(map: Record<string, TokenPair>): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    await chmod(path.dirname(this.filePath), 0o700); // F3: mkdir mode applies on creation only — correct pre-existing looser modes
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}`;
    await writeFile(tmp, encrypt(JSON.stringify(map), this.key), { mode: 0o600, flag: "wx" }); // F3: never overwrite a concurrent writer's tmp
    await rename(tmp, this.filePath);
  }

  private async refresh(sub: string, old: TokenPair): Promise<TokenPair> {
    const body = new URLSearchParams({
      client_id: this.oauth.clientId,
      client_secret: this.oauth.clientSecret,
      grant_type: "refresh_token",
      refresh_token: old.refresh_token,
    });
    let res: Response;
    try {
      res = await fetch(this.oauth.tokenUrl || DEFAULT_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error("UPSTREAM_ERROR: token endpoint unreachable"); // transient class: tokens KEPT
    }
    const text = await res.text().catch(() => { throw new Error("UPSTREAM_ERROR: token response unreadable"); }); // tokens KEPT
    if (!res.ok) {
      let code = "";
      try { code = (JSON.parse(text) as { error?: string }).error || ""; } catch { code = ""; } // non-JSON body ⇒ status-only
      // H-06: invalid_grant ⇒ clear(sub) + AUTH_REQUIRED; any other failure ⇒ UPSTREAM_ERROR, tokens KEPT.
      if (code === "invalid_grant") {
        // F1(b): compare-and-clear under the H-05 lock — clear ONLY when the stored refresh_token
        // is still the one this attempt sent; never wipe a token a concurrent refresh already rotated.
        const rotated = await this.lock(async () => {
          const map = await this.load();
          const stored = map[sub];
          if (stored && stored.refresh_token !== old.refresh_token) return true; // rotated concurrently — keep it
          if (stored) { delete map[sub]; await this.persist(map); }
          return false;
        });
        if (rotated) throw new Error("UPSTREAM_ERROR: refresh token rotated concurrently (stale invalid_grant)");
        throw new Error("AUTH_REQUIRED: refresh token rejected (invalid_grant)");
      }
      throw new Error(`UPSTREAM_ERROR: token refresh failed (status ${res.status})`);
    }
    let parsed: { access_token?: string; refresh_token?: string; expires_in?: number; expires_at?: number };
    try { parsed = JSON.parse(text) as typeof parsed; } catch { throw new Error("UPSTREAM_ERROR: malformed token response"); } // tokens KEPT
    if (!parsed.access_token) throw new Error("UPSTREAM_ERROR: token response missing access_token");
    const expires_in = parsed.expires_in ?? 3600;
    const next: TokenPair = {
      access_token: parsed.access_token,
      refresh_token: parsed.refresh_token || old.refresh_token,
      expires_in,
      expires_at: parsed.expires_at ?? Math.floor(Date.now() / 1000) + expires_in,
    };
    await this.save(sub, next);
    return next;
  }
}
