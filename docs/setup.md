# DrivePlayer — Setup

## Toolchain (B-04)
- Node `>=22.18` (native type stripping), ESM only (`"type": "module"`).
- Erasable syntax only: NO `enum`, NO `namespace`, NO parameter properties, NO decorators — enforced by `erasableSyntaxOnly: true` plus review.
- Relative imports in `.ts` files carry explicit `.ts` extensions; type-only imports use `import type`.

## Environment (`.env` — copy from `.env.example`)
- Keys: `DP_SESSION_KEY` + `DRIVEPLAYER_TOKEN_KEY` (base64, must decode to exactly 32 bytes or `loadConfig` throws), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PORT=3000`, `GOOGLE_API_BASE` (tests only; default `https://www.googleapis.com`; empty value is safe), `BUNDLE_GATE_BYTES=153600`.
- Generate both keys with `openssl rand -base64 32`.
- Loading: `npm start` runs `node --env-file=.env`; tests/e2e inject env programmatically and spawn with `--env-file-if-exists=.env`. Node's `--env-file` does NOT override pre-set `process.env` (child-injected `PORT`/`GOOGLE_API_BASE` win).
- Empty or unset `GOOGLE_API_BASE` / `BUNDLE_GATE_BYTES` fall back to defaults (`||`-guarded in `loadConfig`, not `??`).

## Key rotation (B-01) — never conflate the two keys
- `DP_SESSION_KEY` rotated ⇒ re-auth only; stored tokens survive.
- `DRIVEPLAYER_TOKEN_KEY` rotated ⇒ `rm -f .data/tokens.enc` + re-login (ciphertext becomes undecryptable).
- Conflation warning: the keys are not interchangeable; silently reusing one for the other breaks session verification or token decryption — no silent reuse.

## Browse origin (C-01, §1.13) — binding
- Always browse `http://localhost:3000` (host-identical to `redirectUri`); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH` on every real login.
- The server binds `127.0.0.1`; `localhost` resolves there. Caveat: if a resolver returns `::1` for `localhost` first, connections fail closed as refused — fix resolution (hosts file / `--dns-result-order`), NEVER widen the bind to `0.0.0.0`/`::`; bind policy unchanged.

## Reverts (M-09)
- Pre-first-commit: `git update-ref -d HEAD` resets the unborn repo; after the first commit, per-task rollback is `git checkout HEAD -- <files>`.
- Stale-runtime-state rule: any revert touching keys/schema ⇒ `rm -rf .data dist` + re-login; `npm run build` after any revert touching T5/T6 files.

## Ledger notes (non-blocking label fixes)
- Any "N-16" label on the §1.16 accidental cross-project-reference guard reads **NIT-10** (guard substance at T5).
- Loop-4 reviewer majors are disambiguated: **RV-M1** = `undici@7.29.1` exact pin; **RV-M2** = `server/googleUrls.ts` T3/T4 ownership.

## Session cookies & refresh cadence (NEW-03(b), T1)
- Consolidated cookie flags — `dp_session`: HttpOnly, SameSite=Lax, Path=/, no Domain, Secure=false (over http://localhost), Max-Age=604800; `dp_state`/`dp_pkce`: HttpOnly, SameSite=Lax, Path=/, Max-Age=600.
- Google Testing-mode refresh tokens expire after ~7 days — coincident with `dp_session`'s 604800 s (7-day) Max-Age, so the refresh-token expiry and session cadence align: expect a re-login about weekly while in Testing mode.
