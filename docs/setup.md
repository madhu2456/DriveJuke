# DriveJuke — Setup

## Toolchain (B-04)
- Node `>=22.18` (native type stripping), ESM only (`"type": "module"`).
- Erasable syntax only: NO `enum`, NO `namespace`, NO parameter properties, NO decorators — enforced by `erasableSyntaxOnly: true` plus review.
- Relative imports in `.ts` files carry explicit `.ts` extensions; type-only imports use `import type`.

## Install (run FIRST — before any build/start/test command)
- Fresh clone ⇒ `npm ci` (the lockfile `package-lock.json` is committed, so `npm ci` is the reproducible install). No `npm install`/`npm ci` step exists anywhere else in this walkthrough: skipping it leaves `node_modules/` absent, so `npm run build`, `npm test`, and `npm start` all hard-fail `MODULE_NOT_FOUND` — and `npm start` additionally errors out if the `.env` below is missing (next section).

## Environment (`.env` — copy from `.env.example`)
- Keys: `DP_SESSION_KEY` + `DRIVEJUKE_TOKEN_KEY` (base64, must decode to exactly 32 bytes or `loadConfig` throws), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PORT=3000`, `GOOGLE_API_BASE` (tests only; default `https://www.googleapis.com`; empty value is safe), `BUNDLE_GATE_BYTES=153600`.
- Generate both keys with `openssl rand -base64 32`.
- Loading: `npm start` runs `node --env-file=.env`; tests/e2e inject env programmatically and spawn with `--env-file-if-exists=.env`. Node's `--env-file` does NOT override pre-set `process.env` (child-injected `PORT`/`GOOGLE_API_BASE` win).
- Empty or unset `GOOGLE_API_BASE` / `BUNDLE_GATE_BYTES` fall back to defaults (`||`-guarded in `loadConfig`, not `??`).

## Key rotation (B-01) — never conflate the two keys
- `DP_SESSION_KEY` rotated ⇒ re-auth only; stored tokens survive.
- `DRIVEJUKE_TOKEN_KEY` rotated ⇒ `rm -f .data/tokens.enc` + re-login (ciphertext becomes undecryptable).
- Conflation warning: the keys are not interchangeable; silently reusing one for the other breaks session verification or token decryption — no silent reuse.

## Browse origin (C-01, §1.13) — binding
- Always browse `http://localhost:3000` (host-identical to `redirectUri`); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH` on every real login.
- The server binds `127.0.0.1`; `localhost` resolves there. Caveat: if a resolver returns `::1` for `localhost` first, connections fail closed as refused — fix resolution IN THE HOSTS FILE: keep a `127.0.0.1 localhost` entry present and remove (or deprioritize below IPv4) any `::1 localhost` entry so `localhost` resolves to the IPv4 loopback first; note Node's `--dns-result-order` flag is NOT a remedy — it only reorders Node's own DNS results and cannot affect the browser's localhost resolution. NEVER widen the bind to `0.0.0.0`/`::`; bind policy unchanged (optional client-side mitigation: Happy-Eyeballs IPv4-first retry).
- Same rule, other port: `tests/e2e.test.ts` browses `http://localhost:3100` (child `PORT=3100`, ADV-2) — host `localhost` preserved, so the `STATE_MISMATCH` mechanics above apply to every port, not just 3000.

## Run order & browser prereqs (NEW-03(b) tail)
- **Build before serve:** run `npm run build` BEFORE `npm start` — v1 ships no runtime bundler; the server serves `dist/` as-is (seo #5b), so a skipped build ships stale or absent client code.
- **Allow popups for `localhost`:** sign-in is a POPUP flow (server 302 → Google) with NO in-page fallback — a blocked popup means there is no way to log in (T10 a11y carry).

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
- Consolidated cookie flags — `dp_session`: HttpOnly, SameSite=Lax, Path=/, no Domain, Secure=config-gated by `PUBLIC_ORIGIN` (set ⇒ Secure; unset ⇒ omitted over http://localhost), Max-Age=604800; `dp_state`/`dp_pkce`: HttpOnly, SameSite=Lax, Path=/, Max-Age=600, Secure likewise config-gated.
- Google Testing-mode refresh tokens expire after ~7 days — coincident with `dp_session`'s 604800 s (7-day) Max-Age, so the refresh-token expiry and session cadence align: expect a re-login about weekly while in Testing mode.

## OAuth cookies, id_token trust & personal data (T2)
- `Secure` on `dp_session`/`dp_state`/`dp_pkce` is config-gated (T12-D2): set on all three when `PUBLIC_ORIGIN` is an https origin (public deployment), omitted in localhost dev where browsers reject `Secure` cookies. **Revisit trigger:** EXECUTED by `PUBLIC_ORIGIN` at T12-D2 (HSTS/edge remains the reverse proxy's job; full localhost-vs-public duality wording at D5).
- Browse-origin cross-ref (C-01 / §1.13): the `dp_state` oracle is host-scoped — browse `http://localhost:3000` (≡ `redirectUri` host, see **Browse origin** above); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH`; the bind stays `127.0.0.1`.
- `id_token` signature verification is deliberately skipped (N-C14): the token response arrives directly over TLS from the (default) Google token endpoint. **Revisit trigger:** any production configuration where `googleTokenUrl` is non-default (proxy/MITM surface) ⇒ add signature verification. Nonce is absent by design: authorization-code + PKCE + single-use code + `state` over direct TLS closes replay — add nonce validation if an `id_token` is ever consumed across a trust boundary or a non-code flow is introduced.
- Personal data (dpdp gate): the email decoded from `id_token` exists only inside the signed `dp_session` payload (7-day Max-Age) — never logged (M-06 redact list), never written to `.data/`; it is exposed solely to the session owner via `GET /api/auth/me` and disappears on logout or session expiry.
- Personal-data inventory (consolidated, DPDP F4): `email` — lives only in the `dp_session` cookie payload (7-day Max-Age; cleared on logout or session expiry) and, like `sub`, is on the M-06 logger redact list (DPDP F8) so neither can reach a structured log line; `sub` + `access_token`/`refresh_token` — `.data/tokens.enc` (AES-256-GCM at rest, dir 0700 / file 0600); egress of these values is limited to Google OAuth/token endpoints (`accounts.google.com`, `oauth2.googleapis.com`) and Google API endpoints (`www.googleapis.com`) — nowhere else.
- Erasure procedure (DPDP F4): (1) `GET /api/auth/logout` (clears `dp_session` + OAuth cookies), (2) `rm -f .data/tokens.enc` (drops `sub` + tokens — these **survive logout** until step 2), (3) clear site localStorage in the browser.
- After all three steps no personal data remains server-side or client-side; the next login starts from an empty store.

## Verification (m5 / M-12 — numbered walkthrough; results recorded in this table)
Cumulative convention (§1.14 / NEW-04, human-facing home — no README by design, this file IS the project document): each milestone exit runs the ENTIRE suite — `npm run typecheck && npm test && npm run build && npm run gate:bundle && npm run gate:cdn && node --check scripts/live-probe.mjs` (six commands). Machine-covered today: e2e root smoke (`GET /` ⇒ `<title>DriveJuke</title>`), `gate:cdn` (zero remote CDN in authored sources), `gate:bundle` (shipped client bundle ≤ **153,600 bytes** gz, `BUNDLE_GATE_BYTES=153600`).

| # | Check (browser / DevTools / CLI) | Results |
|---|---|---|
| 1 | `npm start` → open `http://localhost:3000` (NOT `127.0.0.1`: cookie host must equal `redirectUri` host or every login dies `STATE_MISMATCH`; server binds `127.0.0.1`, `localhost` resolves there; `::1`-first resolution ⇒ refused — fix resolution, never widen the bind). Automated root smoke `GET /` ⇒ title is COVERED by `tests/e2e.test.ts`; this human check remains. | pending — user execution (e2e root smoke machine-covered) |
| 2 | Popup Google sign-in — restricted-scope consent (`drive.readonly`); allow popups for localhost (no in-page fallback). | pending — user execution (state/dp_state replay machine-covered by e2e; N-C15: e2e does NOT follow the 302 — 4th host outside the seam) |
| 3 | FIRST start playback: select/click a media row to play (the ranged request fires only on FIRST PLAY — nothing hits the proxy until then), THEN DevTools Network: same-origin `GET /api/files/{id}` with `Range` ⇒ `206` AND zero requests to any host other than our origin — watch `cdn.plyr.io` AND `googleapis.com` (C-04/C-11). | pending — user execution (`gate:cdn` + e2e upstream-header assertions machine-covered) |
| 4 | Seek mid-file — playback resumes at the new position, bytes stream as ranged requests. | pending — user execution (R2 `private, no-store` + passthrough headers machine-covered by e2e) |
| 5 | N/P keys advance the queue — NOTE: the keys are the ONLY queue control (no visible next/prev buttons, T10 carry). | pending — user execution (playlist/input behavior machine-covered by unit tests) |
| 6 | Fullscreen toggles on the player. | pending — user execution (plyr options machine-covered by `tests/player.test.ts`) |
| 7 | Hostile-filename folder renders as inert TEXT (`<img src=x onerror=alert(1)>` never parses; H-02). | pending — user execution (hostile name served verbatim by e2e + repo-wide innerHTML sink grep empty) |
| 8 | Delete the cookie (DevTools → Application) ⇒ next API call `401` ⇒ sign-in prompt appears. | pending — user execution (401 vocab machine-covered by e2e + unit tests) |
| 9 | `npm run probe` ONLY when `LIVE_PROBE=1` AND real `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are present; otherwise the probe's results table records `skipped — reason: credentials absent` (ADV-3 / N-07 default-off). | pending — user execution (`node --check scripts/live-probe.mjs` machine-covered by the gate) |
| + | Zero CSP violations in the DevTools console during playback/seek/fullscreen (T8's deferred check; C-04 removed the known violation source). | pending — user execution |

## Known limitations (orchestrator custody register — one compact line each, ID cited)
- T3-F2: no error-handling middleware / `NODE_ENV` distinction — finalhandler defaults stand (no task owner).
- api-MINOR-1: pre-auth HTML decode path accepted as-is for v1 (decode-before-auth surface noted, not fixed).
- ADV-1: corrupt or unreadable `.data/tokens.enc` degrades to `AUTH_REQUIRED` re-login — no store rebuild path.
- ADV-3: `forceRefresh` exists only as an internal option — no user-facing refresh control.
- ADV-4: upstream error classes collapse into coarse `{error}` bodies (HTTP status preserved, class not).
- ADV-5: no explicit upstream timeouts — a hung Google response hangs the client request.
- ADV-6: `401`/auth-failure events log at `warn` only — no metric or alert channel.
- ADV-7: `X-Powered-By` and Express stack traces can surface on error paths (no helmet-style stripping).
- T2 STATE_MISMATCH: state compare is cookie-host-dependent — browse host must equal `redirectUri` host (C-01 rule).
- A-2: root listing truncates at 50 — the server passes `nextPageToken` through verbatim, but the CLIENT drops it (the field is never read from the response), and there is no paging UI in v1.
- A-3: no search debounce/abort (frozen `ui.ts`) — one fetch per navigation, keystrokes fire sequentially.
- N-C16: docs half of the authorize-host rule lives in code comments only — no gate enforces it.
- seo A1/A2: advisory findings accepted with no change (no sitemap/robots work in v1).
- seo #5b: build-before-serve is manual, no CI — forgetting `npm run build` ships a stale `dist/`.
- a11y ADV-2: no `<main>` landmark in the shell markup.
- a11y ADV-3: search input has an `aria-label` but no visible label.
- a11y ADV-4: empty-name fallback for nameless files not implemented (blank row possible).
- a11y ADV-5: target-size re-measure still pending the human walkthrough (T10 carry).
- A-7: no `.gitignore` by design — discipline-based staging; NEVER `git add -A`, stage explicit paths only.
- security LOW-1: `/401|AUTH_REQUIRED/` message-regex can false-trigger a sign-in popup if an upstream folder id contains "401" — cosmetic only.
- T10 N/P-only control: keys are the only queue control, no visible queue buttons (strict 2.1.4: cannot be remapped or turned off).
- T10 playlist rows inert: clicking a row does not jump playback — use N/P or re-select from the browse list.
- T10 auth popup may be blocked (opens without a user gesture; no fallback button — allow popups for localhost).

## Naming (T12-D1)
- Completed rename (T12-D1): bundle artifacts `driveplayer.js|css` → `drivejuke.js|css`; the token-key env identifier now uses the `DRIVEJUKE_` prefix (fresh values generated at first server-`.env` creation — D4b item 5); boot comment aligned to `DriveJuke boot`.
- Historical codename: the pre-rename product name `DrivePlayer` and internal `driveplayer` tokens are retained HERE as the sole remaining brand-string carriers — no internal-identifier freeze policy applies anywhere else in the repo.
- Host directory `/opt/driveplayer` intentionally unchanged (not a bundle artifact; pinned deliberately in `deploy/systemd/drivejuke.service` + `docs/deploy.md`).
- Rename-option pricing history: see DP-PLAN-T12 §E (F17).
