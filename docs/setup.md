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

## Browsing model (N-10, T4) — flat, no recursion
- Listings are flat: `GET /api/folders/:folderId/files` returns exactly one folder level, and the folderless whole-library route `GET /api/files` (optional `folderId`/`q`/`pageSize`/`pageToken` query) is flat too — no folder recursion anywhere in v1.
- Known v1 limitation (N-02): Google-native Docs/Sheets/Slides and shortcut mimetypes are excluded from listings by design (export-only) — the files.list mimeType predicate matches folders plus `video/*` and `audio/*` only.

## Ledger notes (non-blocking label fixes)
- Any "N-16" label on the §1.16 accidental cross-project-reference guard reads **NIT-10** (guard substance at T5).
- Loop-4 reviewer majors are disambiguated: **RV-M1** = `undici@7.29.1` exact pin; **RV-M2** = `server/googleUrls.ts` T3/T4 ownership.

## Session cookies & refresh cadence (NEW-03(b), T1)
- Consolidated cookie flags — `dp_session`: HttpOnly, SameSite=Lax, Path=/, no Domain, Secure=false (over http://localhost), Max-Age=604800; `dp_state`/`dp_pkce`: HttpOnly, SameSite=Lax, Path=/, Max-Age=600.
- Google Testing-mode refresh tokens expire after ~7 days — coincident with `dp_session`'s 604800 s (7-day) Max-Age, so the refresh-token expiry and session cadence align: expect a re-login about weekly while in Testing mode.

## OAuth cookies, id_token trust & personal data (T2)
- No `Secure` flag on `dp_session`/`dp_state`/`dp_pkce` (n4): v1 serves plain `http://localhost`, where browsers reject `Secure` cookies. **Revisit trigger:** serve over TLS / behind a reverse proxy ⇒ add `Secure` (and HSTS) to all three cookies and re-run the T2 cookie-flag assertions.
- Browse-origin cross-ref (C-01 / §1.13): the `dp_state` oracle is host-scoped — browse `http://localhost:3000` (≡ `redirectUri` host, see **Browse origin** above); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH`; the bind stays `127.0.0.1`.
- `id_token` signature verification is deliberately skipped (N-C14): the token response arrives directly over TLS from the (default) Google token endpoint. **Revisit trigger:** any production configuration where `googleTokenUrl` is non-default (proxy/MITM surface) ⇒ add signature verification. Nonce is absent by design: authorization-code + PKCE + single-use code + `state` over direct TLS closes replay — add nonce validation if an `id_token` is ever consumed across a trust boundary or a non-code flow is introduced.
- Personal data (dpdp gate): the email decoded from `id_token` exists only inside the signed `dp_session` payload (7-day Max-Age) — never logged (M-06 redact list), never written to `.data/`; it is exposed solely to the session owner via `GET /api/auth/me` and disappears on logout or session expiry.
- Personal-data inventory (consolidated, DPDP F4): `email` — lives only in the `dp_session` cookie payload (7-day Max-Age; cleared on logout or session expiry) and, like `sub`, is on the M-06 logger redact list (DPDP F8) so neither can reach a structured log line; `sub` + `access_token`/`refresh_token` — `.data/tokens.enc` (AES-256-GCM at rest, dir 0700 / file 0600); egress of these values is limited to Google OAuth/token endpoints (`accounts.google.com`, `oauth2.googleapis.com`) and Google API endpoints (`www.googleapis.com`) — nowhere else.
- Erasure procedure (DPDP F4): (1) `GET /api/auth/logout` (clears `dp_session` + OAuth cookies), (2) `rm -f .data/tokens.enc` (drops `sub` + tokens — these **survive logout** until step 2), (3) clear site localStorage in the browser.
- After all three steps no personal data remains server-side or client-side; the next login starts from an empty store.
