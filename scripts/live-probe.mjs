// T11 harness (C-05 lane (a); N-07): LIVE probe — DEFAULT OFF, lives OUTSIDE the test glob (.mjs — n1
// glob is `tests/*.test.ts`) and is never part of `npm test`. Gate: LIVE_PROBE=1 (the npm `probe`
// script sets it) PLUS present real GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, else skip-with-reason and
// exit 0 (ADV-3 execution gate / N-07 default-off preserved). Rows: env presence → optional store read →
// optional real GET /drive/v3/files?pageSize=50 + ONE Range fetch → pass/skip/fail results table.
// M-06 extension (absolute): NEVER print `ya29` / refresh_token / access_token VALUES — presence
// booleans and lengths only; the T1 logger redact list is a second net, not the primary control.
// Output mechanism: the project's T1 logger — `createLogger()` imported from server/logger.ts through
// Node >=22.18 native type stripping (same mechanism the server uses to load its own .ts files).
import { createLogger } from "../server/logger.ts";
import { TokenStore } from "../server/tokenStore.ts";

const log = createLogger();
const gate = (reason) => { log.info("probe_skipped", { status: "skipped", reason }); process.exit(0); };
if (process.env.LIVE_PROBE !== "1") gate("LIVE_PROBE is not 1 (N-07 default-off; run via `npm run probe`)");
const cid = process.env.GOOGLE_CLIENT_ID;
const csec = process.env.GOOGLE_CLIENT_SECRET;
if (!cid || !csec) gate("credentials absent (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)"); // ADV-3 skip-with-reason

const base = process.env.GOOGLE_API_BASE || "https://www.googleapis.com";
const rows = [];
const row = (check, status, detail = "") => { rows.push({ check, status, detail }); log.info("probe_row", { check, status, detail }); };
const reason = (err) => (err instanceof Error ? err.message : String(err));

row("env:LIVE_PROBE", "pass", "set");
row("env:GOOGLE_CLIENT_ID", "pass", `present (length ${cid.length})`);
row("env:GOOGLE_CLIENT_SECRET", "pass", `present (length ${csec.length})`);
row("env:GOOGLE_API_BASE", "pass", base === "https://www.googleapis.com" ? "default (real Google)" : `override: ${base}`);

let token = null;
try {
  if (!process.env.DRIVEPLAYER_TOKEN_KEY) row("store:getAccessToken", "skipped", "reason: DRIVEPLAYER_TOKEN_KEY absent");
  else {
    const store = new TokenStore(".data/tokens.enc", Buffer.from(process.env.DRIVEPLAYER_TOKEN_KEY, "base64"), {
      clientId: cid, clientSecret: csec,
      ...(process.env.GOOGLE_API_BASE ? { tokenUrl: `${base}/oauth2/token` } : {}), // same derivation shape as loadConfig
    });
    token = await store.getAccessToken(); // refreshes internally when stale — values never become log fields
    row("store:getAccessToken", "pass", `present (length ${token.length})`);
  }
} catch (err) { row("store:getAccessToken", "skipped", `reason: ${reason(err)}`); }

if (!token) {
  row("drive:list pageSize=50", "skipped", "reason: no stored grant (sign in via npm start first)");
  row("drive:range bytes=0-1023", "skipped", "reason: no stored grant");
} else {
  let files = [];
  try {
    const r = await fetch(`${base}/drive/v3/files?pageSize=50`, { headers: { authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => null);
    files = Array.isArray(j?.files) ? j.files : [];
    row("drive:list pageSize=50", r.status === 200 && Array.isArray(j?.files) ? "pass" : "fail", `HTTP ${r.status}, files=${files.length}`);
  } catch (err) { row("drive:list pageSize=50", "fail", `reason: ${reason(err)}`); }
  const id = typeof files[0]?.id === "string" ? files[0].id : null;
  if (!id) row("drive:range bytes=0-1023", "skipped", "reason: no media id in listing");
  else {
    try {
      const rr = await fetch(`${base}/drive/v3/files/${id}?alt=media`, { headers: { authorization: `Bearer ${token}`, range: "bytes=0-1023" } });
      const buf = Buffer.from(await rr.arrayBuffer());
      row("drive:range bytes=0-1023", rr.status === 206 && buf.length <= 1024 ? "pass" : "fail", `HTTP ${rr.status}, bytes=${buf.length}`);
    } catch (err) { row("drive:range bytes=0-1023", "fail", `reason: ${reason(err)}`); }
  }
}

const count = (s) => rows.filter((r) => r.status === s).length; // results table totals (values already logged per row)
log.info("probe_done", { pass: count("pass"), fail: count("fail"), skipped: count("skipped") });
