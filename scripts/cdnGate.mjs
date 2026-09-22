// T5 CDN gate (N-01 / C-10 / C-11 / N-C16) — READ-ONLY (M-11: never mutates any repository file). Surfaces:
//   (a) src/**/*.ts + EVERY file under public/** for https?:// — whitelisting *.w3.org/* ONLY (inline SVG namespaces are legal);
//   (b) public/index.html for remote src|href (any http(s):// OR protocol-relative "//" value — the DOM loader surface, no whitelist);
//   (c) dist/driveplayer.js for remote-INJECTION patterns only (<script … http …>, <link rel="stylesheet" … http …>) —
//       deliberately NOT a literal https:// scan: bundled plyr carries URL literals by design (C-11);
//   (d) dist/**/*.css for https?:// minus w3.org + protocol-relative url(//) (same url() check on public/*.css in (a)) (app.css @import/url() baseline 0; plyr CSS url() baseline 0 — any hit is a regression).
// N-C16 exclusion intent (documented — do not widen):
//   - server/ excluded: server/routes/auth.ts MUST contain https://accounts.google.com (OAuth authorize endpoint) and the
//     https://www.googleapis.com/auth/drive.readonly scope URL — server-side only, never fetched by the client browser.
//   - scripts/ excluded: mock/probe fixtures carry origin URLs (harness class: scripts/mockGoogle.mjs, scripts/live-probe.mjs,
//     never bundled into client output) and must not trip this client-surface gate.
// Absent dirs/files are skipped (pre-T6 tolerance); when present they are fully enforced (T6+ strictness).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url)); // trailing separator kept => rel paths slice at ROOT.length exactly
const W3 = /^https?:\/\/[a-z0-9.-]+\.w3\.org(\/|$)/i; // *.w3.org/* — the ONLY whitelisted remote origin
const offenders = (t) => (t.match(/https?:\/\/[^\s"'`<>()[\]]+/gi) ?? []).filter((u) => !W3.test(u)); // M1: URL schemes are case-insensitive at runtime — HTTPS:// must not egress
const protoCss = (t) => t.match(/url\(\s*["']?\/\/[^\s"')]+/gi) ?? []; // M2: protocol-relative url(//…) — CSS url() contexts ONLY (bare // in src/*.ts is the line-comment token, never scanned)
function* walk(d) { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) yield* walk(f); else yield f; } }
const bad = [];
const flag = (file, hits, kind) => { for (const h of hits) bad.push(`${kind} ${file.slice(ROOT.length)}: ${h}`); };

// (a) authored client sources
const src = join(ROOT, "src");
if (existsSync(src)) for (const f of walk(src)) if (f.endsWith(".ts")) flag(f, offenders(readFileSync(f, "utf8")), "remote-url");
const pub = join(ROOT, "public");
const pubFiles = existsSync(pub) ? [...walk(pub)] : [];
for (const f of pubFiles) { const t = readFileSync(f, "utf8"); flag(f, offenders(t), "remote-url"); if (f.endsWith(".css")) flag(f, protoCss(t), "protocol-relative-url"); }
// (b) public/index.html remote src|href
const index = pubFiles.find((f) => f.endsWith("/index.html"));
if (index) {
  const attrs = readFileSync(index, "utf8").match(/(?:\ssrc|\shref)\s*=\s*(?:"(?:https?:)?\/\/[^"]*"|'(?:https?:)?\/\/[^']*'|(?:https?:)?\/\/[^\s>]+)/gi) ?? [];
  for (const a of attrs) { const u = a.match(/(?:https?:)?\/\/[^\s"']+/i)?.[0]; if (u) flag(index, [u], "remote-attr"); }
}
// (c) dist/driveplayer.js — remote-injection patterns only (C-11)
const js = join(ROOT, "dist", "driveplayer.js");
if (existsSync(js)) {
  const tags = readFileSync(js, "utf8").match(/<(script|link)\b[^>]*>/gi) ?? [];
  for (const t of tags) if (/https?:\/\//i.test(t) && (/^<script/i.test(t) || /stylesheet/i.test(t))) flag(js, [t], "remote-injection");
}
// (d) dist/**/*.css
const dist = join(ROOT, "dist");
if (existsSync(dist)) for (const f of walk(dist)) if (f.endsWith(".css")) { const t = readFileSync(f, "utf8"); flag(f, offenders(t), "remote-css-url"); flag(f, protoCss(t), "protocol-relative-url"); }

if (bad.length) { for (const b of bad) console.error(`cdnGate: ${b}`); console.error(`cdnGate: FAIL ${bad.length} remote-CDN finding(s)`); process.exit(1); }
console.log("cdnGate: OK — authored client sources clean (*.w3.org/* whitelist only; absent surfaces skipped)");
