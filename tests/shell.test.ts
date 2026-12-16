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

test("m4: exact <title>DriveJuke</title> asserted through the linkedom parse (not a source regex)", () => {
  assert.equal(doc.querySelector("title")?.textContent, "DriveJuke", "m4: exact title string");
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

test("shell references ONLY local assets: /app.css + /drivejuke.css links, module /drivejuke.js, charset + viewport metas, #app mount root (linkedom)", () => {
  const hrefs = [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute("href"));
  assert.deepEqual(hrefs, ["/app.css", "/drivejuke.css"], "exactly the two local stylesheets, in order");
  const s = doc.querySelector("script");
  assert.equal(s?.getAttribute("type"), "module", "module script only");
  assert.equal(s?.getAttribute("src"), "/drivejuke.js", "local bundle reference (CSP 'self'; C-04 plyr sprite is same-origin /plyr.svg)");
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
  assert.match(entry, /DriveJuke boot/, "boot placeholder present for T6");
  assert.ok(!/https?:\/\//i.test(entry), "zero remote URL literals in src/main.ts");
});

test("m6 style-quality pick: app.css is the single local stylesheet — #app styled, system font stack, zero imports / zero url() / zero remote literals", () => {
  assert.match(css, /#app\s*\{/, "#app mount root is styled");
  assert.match(css, /font-family\s*:/, "sensible local default font stack declared");
  assert.ok(!/@import/i.test(css), "zero imports (CSP style-src 'self' + cdnGate public scan)");
  assert.ok(!/url\(/i.test(css), "zero url() references in the shell stylesheet (no webfonts, no remote assets)");
  assert.ok(!/https?:\/\//i.test(css), "zero remote URL literals in public/app.css");
});

// --- UI17 fix-round RED (fix_round 1/3, ui-ux Step 17 UI17-01/02/04 + critic placeholder residual) ---
// CSS pins over public/app.css (the `css` source read under the fixture lock in before() above).
// BOUND LITERALS for developer, verbatim: [data-kind="folder"]::before with content "\u25B8" (▸),
// border color #6e7787, placeholder color #a8adb5, selector #app li button:hover.
// Border-token method chosen after grepping public/app.css this run: `#2c313a` occurs EXACTLY 3 times
// (lines 64/83/135 today — #app li button, #app nav button, .player-bar button) and ZERO times in the
// frozen .signin block (.signin-button uses `border: 0`). Global absence is therefore the robust pin:
// no scoped .signin exception is needed, and a leftover #2c313a anywhere fails the gate.
function cssRuleBody(re: RegExp): string {
  const m = re.exec(css);
  assert.ok(m !== null, `CSS rule matching ${String(re)} is present in public/app.css`);
  return (m as RegExpExecArray)[1] ?? "";
}

test("UI17-01 folder row treatment: [data-kind=\"folder\"]::before rule present with content containing the \u25B8 glyph", () => {
  const body = cssRuleBody(/\[data-kind="folder"\]\s*::before[^{}]*\{([^}]*)\}/);
  assert.match(body, /content\s*:/, "folder ::before rule declares a content property");
  assert.ok(body.includes("\u25B8"), "folder ::before content contains the \u25B8 (▸) glyph verbatim — RED today: zero [data-kind] CSS rules, folder/media rows identical");
});

test("UI17-02 border token >=3:1: #6e7787 present as the border color in row/nav/player-bar button rules and legacy #2c313a absent from public/app.css", () => {
  assert.ok(css.includes("#6e7787"), "PIN: border token #6e7787 present in public/app.css — RED today: token absent (all three rules still use #2c313a at ~1.37:1)");
  assert.ok(!css.includes("#2c313a"), "PIN: legacy #2c313a ABSENT everywhere in public/app.css (grep-verified baseline: exactly 3 Step-12 occurrences, none in the frozen .signin block)");
  // Base selectors tightened to `button\s*\{` (critic C1, fix_round 2/3): a :disabled/:hover variant
  // rule placed before the base rule must never be first-matched as the base body, in any placement order.
  for (const sel of [/\#app\s+li\s+button\s*\{([^}]*)\}/, /\#app\s+nav\s+button\s*\{([^}]*)\}/, /\.player-bar\s+button\s*\{([^}]*)\}/]) {
    const body = cssRuleBody(sel);
    assert.match(body, /border[^;]*#6e7787/, `rule ${String(sel)} uses #6e7787 as its border color`);
    assert.ok(!body.includes("#2c313a"), `rule ${String(sel)} carries no legacy #2c313a border`);
  }
});

test("UI17 placeholder contrast: #browse-search::placeholder rule present with color #a8adb5", () => {
  const body = cssRuleBody(/\#browse-search::placeholder[^{}]*\{([^}]*)\}/);
  assert.match(body, /color\s*:/, "#browse-search::placeholder declares a color");
  assert.ok(body.includes("#a8adb5"), "#browse-search::placeholder color is EXACTLY #a8adb5 — RED today: no ::placeholder rule (browser-default grey sampled ~3.89:1 < 4.5:1)");
});

test("UI17-04 hover: #app li button:hover rule present with a non-empty declaration body", () => {
  const body = cssRuleBody(/\#app\s+li\s+button:hover[^{}]*\{([^}]*)\}/);
  assert.ok(body.trim().length > 0, "#app li button:hover rule body is non-empty");
  assert.match(body, /\w[^;]*:/, "#app li button:hover declares at least one property — RED today: zero :hover rules for browse rows");
});

// --- UI17-03-VIS fix-round RED (fix_round 2/3, ui-ux 17b CHANGES_REQUIRED major) ---
// PIN (bound literals for developer): a `.player-bar button:disabled` author rule in
// public/app.css whose body includes `opacity` and `cursor: not-allowed`
// (precedent: frozen .signin-button:disabled at public/app.css:175 carries cursor: not-allowed).
// RED today: no `.player-bar button:disabled` rule exists — the unconditional
// `.player-bar button` rule (public/app.css:132) leaves disabled Prev/Next pixel-identical.
// Placement before OR after public/app.css:132 is acceptable: the UI17-02 base selector
// above is tightened to `button\s*\{` and cannot capture this :disabled variant (C1).
test("UI17-03-VIS disabled player-bar buttons: .player-bar button:disabled rule present with opacity and cursor: not-allowed", () => {
  const body = cssRuleBody(/\.player-bar\s+button:disabled[^{}]*\{([^}]*)\}/);
  assert.ok(body.includes("opacity"), "PIN: .player-bar button:disabled body includes opacity — RED today: no such rule (disabled Prev/Next pixel-identical to enabled)");
  assert.match(body, /cursor\s*:\s*not-allowed/, "PIN: .player-bar button:disabled body includes cursor: not-allowed (precedent .signin-button:disabled public/app.css:175)");
});
