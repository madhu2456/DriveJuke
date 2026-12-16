# DriveJuke — Setup

## Toolchain (B-04)
- Node `>=22.18` (native type stripping), ESM only (`"type": "module"`).
- Erasable syntax only: NO `enum`, NO `namespace`, NO parameter properties, NO decorators — enforced by `erasableSyntaxOnly: true` plus review.
- Relative imports in `.ts` files carry explicit `.ts` extensions; type-only imports use `import type`.

## Install (run FIRST — before any build/start/test command)
- Fresh clone ⇒ `npm ci` (the lockfile `package-lock.json` is committed, so `npm ci` is the reproducible install). No `npm install`/`npm ci` step exists anywhere else in this walkthrough: skipping it leaves `node_modules/` absent, so `npm run build`, `npm test`, and `npm start` all hard-fail `MODULE_NOT_FOUND` — and `npm start` additionally errors out if the `.env` below is missing (next section).

## Environment (`.env` — copy from `.env.example`)
- Keys: `DP_SESSION_KEY` + `DRIVEJUKE_TOKEN_KEY` (base64, must decode to exactly 32 bytes or `loadConfig` throws), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PORT` (env-driven in `loadConfig` — dev default `3000` / prod `3004`), `PUBLIC_ORIGIN` (bare https origin of the public deployment, or unset for localhost dev — `loadConfig` fails closed on any non-https value), `OWNER_EMAIL` (invitee allowlist — REQUIRED whenever `PUBLIC_ORIGIN` is set, exact match incl. case; empty disables the allowlist in localhost dev), `GOOGLE_API_BASE` (tests only; default `https://www.googleapis.com`; empty value is safe), `BUNDLE_GATE_BYTES=153600`.
- Generate both keys with `openssl rand -base64 32`.
- Loading: `npm start` runs `node --env-file=.env`; tests/e2e inject env programmatically and spawn with `--env-file-if-exists=.env`. Node's `--env-file` does NOT override pre-set `process.env` (child-injected `PORT`/`GOOGLE_API_BASE` win).
- Empty or unset `GOOGLE_API_BASE` / `BUNDLE_GATE_BYTES` fall back to defaults (`||`-guarded in `loadConfig`, not `??`).

## Key rotation (B-01) — never conflate the two keys
- `DP_SESSION_KEY` rotated ⇒ re-auth only; stored tokens survive.
- `DRIVEJUKE_TOKEN_KEY` rotated ⇒ `rm -f .data/tokens.enc` + re-login (ciphertext becomes undecryptable).
- Conflation warning: the keys are not interchangeable; silently reusing one for the other breaks session verification or token decryption — no silent reuse.

## Browse origin (C-01, §1.13) — binding
- **Duality (T12-D5):** dev = browse `http://localhost:3000` (host-identical to the dev `redirectUri`; loopback bind; cookies without Secure; e2e browses `http://localhost:3100`) **vs** public = browse `https://drivejuke.madhudadi.com` (host-identical to the public `redirectUri`, derived from `PUBLIC_ORIGIN`; served directly by the origin nginx reverse proxy (Spaceship DNS `A` record points straight at the VPS; Let's Encrypt TLS terminates at nginx); app on `127.0.0.1:3004`; Secure cookies; `OWNER_EMAIL` allowlist active) — the server binds `127.0.0.1` in BOTH modes (`server/index.ts:11`); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH` on every real login.
- The server binds `127.0.0.1`; `localhost` resolves there. Caveat: if a resolver returns `::1` for `localhost` first, connections fail closed as refused — fix resolution IN THE HOSTS FILE: keep a `127.0.0.1 localhost` entry present and remove (or deprioritize below IPv4) any `::1 localhost` entry so `localhost` resolves to the IPv4 loopback first; note Node's `--dns-result-order` flag is NOT a remedy — it only reorders Node's own DNS results and cannot affect the browser's localhost resolution. NEVER widen the bind to `0.0.0.0`/`::`; bind policy unchanged (optional client-side mitigation: Happy-Eyeballs IPv4-first retry).
- Same rule, other port: `tests/e2e.test.ts` browses `http://localhost:3100` (child `PORT=3100`, ADV-2) — host `localhost` preserved, so the `STATE_MISMATCH` mechanics above apply to every port, not just 3000.

## Run order & browser prereqs (NEW-03(b) tail)
- **Build before serve:** run `npm run build` BEFORE `npm start` — v1 ships no runtime bundler; the server serves `dist/` as-is (seo #5b), so a skipped build ships stale or absent client code.
- **Allow popups for `localhost`:** sign-in is via an in-page button (a user gesture): on an unauthenticated load the page shows `Sign in required`, `Sign in to browse your Drive library.`, and a `Sign in with Google` button at the top of the page; clicking it opens the sign-in popup (popup permission may still be needed for the popup itself, but a blocked/closed popup now surfaces `Sign-in failed: ... . Try again.` next to a retryable button instead of a blank tab) (T10 a11y carry).

## Reverts (M-09)
- Pre-first-commit: `git update-ref -d HEAD` resets the unborn repo; after the first commit, per-task rollback is `git checkout HEAD -- <files>`.
- Stale-runtime-state rule: any revert touching keys/schema ⇒ `rm -rf .data dist` + re-login; `npm run build` after any revert touching T5/T6 files.

## Browsing model (N-10, T4) — flat, no recursion
- Listings are flat: `GET /api/folders/:folderId/files` returns exactly one folder level, and the folderless whole-library route `GET /api/files` (optional `folderId`/`q`/`pageSize`/`pageToken` query) is flat too — no folder recursion anywhere in v1.
- Known v1 limitation (N-02): Google-native Docs/Sheets/Slides and shortcut mimetypes are excluded from listings by design (export-only) — the files.list mimeType predicate matches folders plus `video/*` and `audio/*` only. That `audio/*` scope includes MP3 (`audio/mpeg`), which the player treats as a supported primary MIME (`mp3` → `audio/mpeg` in `src/player.ts`); playback still consults `canPlayType`, and media the browser reports it cannot play surfaces an error status instead of playing.
- Browse/player furnishings (iteration 1): folder rows carry a `▸` marker; before the first selection the player area is collapsed (`.player:empty { display: none; }`).

## Ledger notes (non-blocking label fixes)
- Any "N-16" label on the §1.16 accidental cross-project-reference guard reads **NIT-10** (guard substance at T5).
- Loop-4 reviewer majors are disambiguated: **RV-M1** = `undici@7.29.1` exact pin; **RV-M2** = `server/googleUrls.ts` T3/T4 ownership.

## Session cookies & refresh cadence (NEW-03(b), T1)
- Consolidated cookie flags — `dp_session`: HttpOnly, SameSite=Lax, Path=/, no Domain, Secure=`cfg.secureCookies` (config-gated by `PUBLIC_ORIGIN`: https origin ⇒ set; unset ⇒ omitted over http://localhost), Max-Age=604800; `dp_state`/`dp_pkce`: HttpOnly, SameSite=Lax, Path=/, Max-Age=600, Secure likewise `cfg.secureCookies`-gated.
- Google Testing-mode refresh tokens expire after ~7 days — coincident with `dp_session`'s 604800 s (7-day) Max-Age, so the refresh-token expiry and session cadence align: expect a re-login about weekly while in Testing mode.

## OAuth cookies, id_token trust & personal data (T2)
- `Secure` on `dp_session`/`dp_state`/`dp_pkce` is config-gated (T12-D2): `Secure = cfg.secureCookies` — set on all three when `PUBLIC_ORIGIN` is an https origin (public deployment), omitted in localhost dev where browsers reject `Secure` cookies. **Revisit trigger:** EXECUTED by `PUBLIC_ORIGIN` at T12-D2 (HSTS is origin-side only: the origin nginx vhost ships `Strict-Transport-Security: max-age=63072000; includeSubDomains` as the single HSTS source, with Let's Encrypt TLS terminating directly at nginx; full localhost-vs-public duality wording landed at D5 — see **Browse origin** above and **Public deployment** below).
- Browse-origin cross-ref (C-01 / §1.13): the `dp_state` oracle is host-scoped — browse the host matching `redirectUri`: `http://localhost:3000` in dev or `https://drivejuke.madhudadi.com` in the public deployment (both modes stated in **Browse origin** above); a `127.0.0.1` address bar drops `dp_state` on Google's redirect ⇒ `STATE_MISMATCH`; the bind stays `127.0.0.1` in both modes.
- `id_token` signature is verified server-side against Google JWKS (`server/jwks.ts`) with RS256 pinning; `iss`/`aud`/`sub`/`exp` claims are enforced, and tokens with `email_verified` explicitly `false` are rejected. The JWKS fetch is bounded by the same 10 s per-attempt timeout as other Google calls (ADV-5), and any verification failure fails closed (401, no tokens saved). Nonce is absent by design: authorization-code + PKCE + single-use code + `state` over direct TLS closes replay — add nonce validation if an `id_token` is ever consumed across a trust boundary or a non-code flow is introduced.
- Personal data (dpdp gate; F3-qualified at T12-D5 — TRUE for BOTH localhost-dev and the public deployment): the Google profile `email` decoded from `id_token` is carried in the signed `dp_session` cookie (signed-not-encrypted HMAC; HttpOnly, SameSite=Lax, Path=/, Max-Age=604800 s; Secure=`cfg.secureCookies`, config-gated by `PUBLIC_ORIGIN`) **and**, in the public deployment, ALSO rests server-side in `/opt/driveplayer/.env` as `OWNER_EMAIL` (mode 600 at rest, per `docs/deploy.md`) where the server-side allowlist reads it; it is never logged (M-06 REDACT covers `email`/`sub`) and never written to `.data/`; it is exposed solely to the session owner via `GET /api/auth/me` and disappears on logout or session expiry. **Not claimed:** no encryption-at-rest promise for `.env`, no third-party audit, no consent banner, and no data-never-leaves guarantee beyond the facts stated in this section.
- Personal-data inventory (consolidated, DPDP F4; duality-qualified at T12-D5): `email` — TWO locations: the `dp_session` cookie payload (7-day Max-Age; cleared on logout or session expiry) and `OWNER_EMAIL` in `/opt/driveplayer/.env` (mode 600; public deployment) — purpose: invite-only streaming of the operator's Drive content, served server-side to the allowlisted session; retention: `dp_session` 7 days, token store until revocation (`rm -f .data/tokens.enc`); rejected (non-`OWNER_EMAIL`) users leave ZERO data traces — the allowlist choke fires BEFORE reuse-read/warn/save (no `dp_session`, no token save); `sub` + `access_token`/`refresh_token` — `.data/tokens.enc` (AES-256-GCM at rest, dir 0700 / file 0600); `email` and `sub` sit on the M-06 logger redact list (DPDP F8) so neither can reach a structured log line; egress of these values is limited to Google OAuth/token endpoints (`accounts.google.com`, `oauth2.googleapis.com`) and Google API endpoints (`www.googleapis.com`) — nowhere else.
- Erasure procedure (DPDP F4; erasure coverage qualified at T12-D5): (1) `POST /api/auth/logout` (clears `dp_session` + OAuth cookies — in-cookie copies also expire on their own with the `dp_session` Max-Age ≤ 604800 s or on this explicit logout; a `GET` to this route returns 405 Method Not Allowed), (2) `rm -f .data/tokens.enc` (drops `sub` + tokens — these **survive logout** until step 2), (3) remove the `OWNER_EMAIL` line from `/opt/driveplayer/.env` (mode 600 retained) and restart ⇒ the at-rest copy is gone, (4) clear site localStorage in the browser.
- After all four steps no personal data remains server-side or client-side — no other store holds the address (0-hit in logs, re-asserted by the T12-D3 DoD); the next login starts from an empty store.

## Public deployment (T12-D5)
- Runbook: the public mode — `https://drivejuke.madhudadi.com` served directly by the origin nginx reverse proxy (Spaceship DNS `A` record → the VPS, Let's Encrypt TLS at nginx; app on `127.0.0.1:3004`, Secure cookies, `OWNER_EMAIL` allowlist active) — is documented end-to-end in `docs/deploy.md` (Origin/TLS notes, systemd, Gate 0 pre-flight); the localhost-dev instructions above remain the dev path, and **Browse origin** states the explicit duality for both modes.
- Shared-cache duality (§1.15 / v4-L56 flip): no shared cache sits in front of the origin — the origin emits `Cache-Control: no-store` for `/api/*` + `/healthz` and `private, no-store` for `/api/files/{id}` at `server/middleware/securityHeaders.ts`, and the nginx vhost sets no `proxy_cache`, so `/api/*` and `/healthz` are not cached by design.
- Token mirror (reverse-proxy trailing-slash): the v4 token `N/A (reason: no-reverse-proxy-v1)` is SUPERSEDED at T12-D4 (constraint now LIVE) — both vhost locations use verbatim `proxy_pass http://127.0.0.1:3004;` with NO URI path on the target (original request URI passed unchanged ⇒ no `/x` ↔ `/x/` redirect loop behind the reverse proxy).
- P1 (planner decision — origin derivation): all absolute URLs/errors derive from `cfg` (`publicOrigin || http://localhost:${port}`), never from `req` — 0-hit evidence today; revisit trigger: first construction from a request header.
- P2 (planner decision — proxy trust): NO `trust proxy` set — revisit trigger: first read of `req.protocol|req.hostname|req.ip|req.ips` behind the proxy ⇒ `app.set("trust proxy", "loopback")` (nginx is same-host).

## Verification (m5 / M-12 — numbered walkthrough; results recorded in this table)
Cumulative convention (§1.14 / NEW-04, human-facing home — no README by design, this file IS the project document): each milestone exit runs the ENTIRE suite — `npm run typecheck && npm test && npm run build && npm run gate:bundle && npm run gate:cdn && node --check scripts/live-probe.mjs` (six commands). Machine-covered today: e2e root smoke (`GET /` ⇒ `<title>DriveJuke</title>`), `gate:cdn` (zero remote CDN in authored sources), `gate:bundle` (shipped client bundle ≤ **153,600 bytes** gz, `BUNDLE_GATE_BYTES=153600`).

| # | Check (browser / DevTools / CLI) | Results |
|---|---|---|
| 1 | `npm start` → open `http://localhost:3000` (NOT `127.0.0.1`: cookie host must equal `redirectUri` host or every login dies `STATE_MISMATCH`; server binds `127.0.0.1`, `localhost` resolves there; `::1`-first resolution ⇒ refused — fix resolution, never widen the bind). Automated root smoke `GET /` ⇒ title is COVERED by `tests/e2e.test.ts`; this human check remains. | pending — user execution (e2e root smoke machine-covered) |
| 2 | In-page Google sign-in button — on a 401 the prompt appears with heading `Sign in required`, status `Sign in to browse your Drive library.`, and a `Sign in with Google` button; clicking it opens the popup for restricted-scope consent (`drive.readonly`). | pending — user execution (state/dp_state replay machine-covered by e2e; N-C15: e2e does NOT follow the 302 — 4th host outside the seam) |
| 3 | FIRST start playback: before the first selection the player area is collapsed (empty `.player` hidden); click a media row — play-on-select is the default (`playOnSelect: true`), so the click itself starts playback (an MP3 track plays as `audio/mpeg` subject to the player's `canPlayType` consult; media the browser cannot play reports an error status instead), and the ranged request fires on that first play, THEN DevTools Network: same-origin `GET /api/files/{id}` with `Range` ⇒ `206` AND zero requests to any host other than our origin — watch `cdn.plyr.io` AND `googleapis.com` (C-04/C-11). | pending — user execution (`gate:cdn` + e2e upstream-header assertions machine-covered) |
| 4 | Seek mid-file — playback resumes at the new position, bytes stream as ranged requests. | pending — user execution (R2 `private, no-store` + passthrough headers machine-covered by e2e) |
| 5 | Previous/Next advance the queue — use the visible `Previous`/`Next` buttons in the player bar (each disabled at its queue bound) or the `n`/`p` keys; the bar also shows the hint `Press n for next track and p for previous track` and the now-playing track name, and clicking a playlist row jumps playback to that row. | pending — user execution (playlist/input behavior machine-covered by unit tests) |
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
- ADV-5: upstream Google fetches (refresh/callback/list/JWKS fetch) are bounded at 10 s per attempt — a stall fails on the existing error path instead of hanging the client request (streaming ranges remain unbounded by total duration, client-close abort only).
- ADV-6: `401`/auth-failure events log at `warn` only — no metric or alert channel.
- ADV-7: `X-Powered-By` and Express stack traces can surface on error paths (no helmet-style stripping).
- T2 STATE_MISMATCH: state compare is cookie-host-dependent — browse host must equal `redirectUri` host (C-01 rule).
- A-2: root listing truncates at 50 — the server passes `nextPageToken` through verbatim, but the CLIENT drops it (the field is never read from the response), and there is no paging UI in v1.
- A-3 (resolved in iteration 1): search input is debounced 200 ms (navigation cancels a pending search) — browse states show `Loading...`, then `No files in this folder` / `No files match your search`, and `Could not load files. Try again.` on failure.
- N-C16: docs half of the authorize-host rule lives in code comments only — no gate enforces it.
- seo A1/A2: advisory findings accepted with no change (no sitemap/robots work in v1).
- seo #5b: build-before-serve is manual, no CI — forgetting `npm run build` ships a stale `dist/`.
- a11y ADV-2 (resolved): the shell markup carries a `<main>` landmark (`<main id="app">` in `public/index.html`).
- a11y ADV-3 (resolved in iteration 1): search input has a visible `Search files` label tied to the input, plus the same text as its `aria-label` and `placeholder`.
- a11y ADV-4: empty-name fallback for nameless files not implemented (blank row possible).
- a11y ADV-5: target-size re-measure still pending the human walkthrough (T10 carry).
- A-7: `.gitignore` exists (`.env`, `node_modules/`, `dist/`, `.data/`) — explicit-path staging remains mandatory regardless; NEVER `git add -A`/`git add .`, stage explicit paths only.
- security LOW-1: `/401|AUTH_REQUIRED/` message-regex can false-trigger the in-page sign-in prompt if an upstream folder id contains "401" — no popup opens until the user clicks `Sign in with Google` — cosmetic only.
- T10 queue controls (iteration 1): the player bar shows visible `Previous` and `Next` buttons (disabled at the queue bounds) beside the now-playing name and the hint `Press n for next track and p for previous track`; the `n`/`p` keys still advance/retreat the queue.
- T10 playlist rows (iteration 1): clicking a playlist row jumps playback to that track (`queue.jump`); before any selection the empty playlist shows `No tracks yet — pick a song from your library to start listening.`
- T10 auth popup is click-initiated (a user gesture, so it is allowed); a blocked/closed popup surfaces `Sign-in failed: ... . Try again.` with a retryable `Sign in with Google` button instead of a blank tab.

## Naming (T12-D1)
- Completed rename (T12-D1): bundle artifacts `driveplayer.js|css` → `drivejuke.js|css`; the token-key env identifier now uses the `DRIVEJUKE_` prefix (fresh values generated at first server-`.env` creation — D4b item 5); boot comment aligned to `DriveJuke boot`.
- Historical codename: the pre-rename product name `DrivePlayer` and internal `driveplayer` tokens are retained HERE as the sole remaining brand-string carriers — no internal-identifier freeze policy applies anywhere else in the repo.
- Host directory `/opt/driveplayer` intentionally unchanged (not a bundle artifact; pinned deliberately in `deploy/systemd/drivejuke.service` + `docs/deploy.md`).
- Rename-option pricing history: see DP-PLAN-T12 §E (F17).
