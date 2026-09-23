// T6 app-shell acceptance (task type `styling`: unit reproduction waived per §1.6; bound domain gate = seo-auditor).
// Shares the T5 fixture mutex: tests/cdnGate.test.ts renames public/index.html aside during fixture windows, so every
// shell read below happens under the same lock (node --test runs test files in parallel).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LOCK = "/tmp/opencode/d5.lock"; // shared T5 fixture mutex: bundleGate/cdnGate/shell test files all read or mutate the same surfaces

const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function ownLock(): boolean {
  try { writeFileSync(LOCK, String(process.pid), { flag: "wx" }); return true; } catch { /* already held */ }
  try { process.kill(Number(readFileSync(LOCK, "utf8")), 0); return false; } catch { rmSync(LOCK, { force: true }); return false; } // dead owner: steal
}
async function takeLock(): Promise<void> { mkdirSync("/tmp/opencode", { recursive: true });
  for (let i = 0; i < 1200; i++) { if (ownLock()) return; await nap(50); }
  throw new Error("T6 shell fixture-lock timeout after 60s");
}
function dropLock(): void { try { if (readFileSync(LOCK, "utf8") === String(process.pid)) rmSync(LOCK, { force: true }); } catch { /* already gone */ } }

let html = ""; // public/index.html source (greps only — markup DoD asserts go through the parse)
let css = ""; // public/app.css source (style-quality greps)
let entry = ""; // src/main.ts source (stub presence)
let doc: Document; // linkedom-parsed shell DOM
before(async () => {
  await takeLock();
  html = readFileSync(join(ROOT, "public", "index.html"), "utf8");
  css = readFileSync(join(ROOT, "public", "app.css"), "utf8");
  entry = readFileSync(join(ROOT, "src", "main.ts"), "utf8");
  ({ document: doc } = parseHTML(html));
});
after(dropLock);

test("m4: exact <title>DrivePlayer</title> asserted through the linkedom parse (not a source regex)", () => {
  assert.equal(doc.querySelector("title")?.textContent, "DrivePlayer", "m4: exact title string");
});

test("m6: ZERO style blocks and ZERO style attributes in index.html; exactly one module script with no inline body; all styles live in /app.css", () => {
  assert.equal(doc.querySelectorAll("style").length, 0, "m6: zero style elements in the parsed DOM");
  assert.ok(!/\sstyle\s*=/i.test(html), "m6: zero style attributes in the source");
  assert.deepEqual([...doc.querySelectorAll("*")].filter((el) => el.hasAttribute("style")).map((el) => el.tagName), [], "m6: zero style attributes in the parsed DOM");
  assert.ok(!/\son[a-z]+\s*=/i.test(html), "CSP script-src 'self': zero inline event handlers");
  const scripts = doc.querySelectorAll("script");
  assert.equal(scripts.length, 1, "exactly one script element (the module bundle) — no other script tags");
  assert.equal(scripts[0]?.textContent?.trim(), "", "module script carries no inline body");
  assert.ok(css.trim().length > 0, "public/app.css non-empty (single home for shell styling)");
});

test("shell references ONLY local assets: /app.css + /driveplayer.css links, module /driveplayer.js, charset + viewport metas, #app mount root (linkedom)", () => {
  const hrefs = [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute("href"));
  assert.deepEqual(hrefs, ["/app.css", "/driveplayer.css"], "exactly the two local stylesheets, in order");
  const s = doc.querySelector("script");
  assert.equal(s?.getAttribute("type"), "module", "module script only");
  assert.equal(s?.getAttribute("src"), "/driveplayer.js", "local bundle reference (CSP 'self'; C-04 plyr sprite is same-origin /plyr.svg)");
  assert.equal(doc.querySelector("meta[charset]")?.getAttribute("charset"), "utf-8", "charset meta present");
  assert.ok(doc.querySelector('meta[name="viewport"]')?.getAttribute("content"), "viewport meta present with content");
  assert.equal(doc.querySelectorAll("#app").length, 1, "exactly one #app mount root");
});

test("CSP-compatible by construction: every src/href is root-relative local; zero remote URL literals in the shell (connect-src 'self' stays green)", () => {
  assert.ok(!/https?:\/\//i.test(html), "zero remote URL literals in public/index.html");
  const refs = [...doc.querySelectorAll("[src],[href]")].map((el) => el.getAttribute("src") ?? el.getAttribute("href"));
  assert.ok(refs.length >= 3, "stylesheet + script references present");
  for (const v of refs) assert.match(v ?? "", /^\/(?!\/)/, `root-relative local reference required (never remote, never protocol-relative): ${v}`);
});

test("src/main.ts composition-root stub: present, minimal boot placeholder (plan n5 — T10's console gate removes it), no remote literals", () => {
  assert.ok(existsSync(join(ROOT, "src", "main.ts")), "stub exists");
  assert.match(entry, /DrivePlayer boot/, "boot placeholder present for T6");
  assert.ok(!/https?:\/\//i.test(entry), "zero remote URL literals in src/main.ts");
});

test("m6 style-quality pick: app.css is the single local stylesheet — #app styled, system font stack, zero imports / zero url() / zero remote literals", () => {
  assert.match(css, /#app\s*\{/, "#app mount root is styled");
  assert.match(css, /font-family\s*:/, "sensible local default font stack declared");
  assert.ok(!/@import/i.test(css), "zero imports (CSP style-src 'self' + cdnGate public scan)");
  assert.ok(!/url\(/i.test(css), "zero url() references in the shell stylesheet (no webfonts, no remote assets)");
  assert.ok(!/https?:\/\//i.test(css), "zero remote URL literals in public/app.css");
});
