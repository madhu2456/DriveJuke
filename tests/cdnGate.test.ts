import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const SRC = join(ROOT, "src");
const LOCK = "/tmp/opencode/d5.lock"; // shared T5 fixture mutex: both T5 test files mutate src/ + dist/ (node --test runs files in parallel)

const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function ownLock(): boolean {
  try { writeFileSync(LOCK, String(process.pid), { flag: "wx" }); return true; } catch { /* already held */ }
  try { process.kill(Number(readFileSync(LOCK, "utf8")), 0); return false; } catch { rmSync(LOCK, { force: true }); return false; } // dead owner: steal
}
async function takeLock(): Promise<void> { mkdirSync("/tmp/opencode", { recursive: true });
  for (let i = 0; i < 1200; i++) { if (ownLock()) return; await nap(50); }
  throw new Error("T5 fixture-lock timeout after 60s");
}
function dropLock(): void { try { if (readFileSync(LOCK, "utf8") === String(process.pid)) rmSync(LOCK, { force: true }); } catch { /* already gone */ } }
function run(script: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", script)], { cwd: ROOT, encoding: "utf8", env: process.env });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
function allFiles(d: string): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) => { const f = join(d, e.name); return e.isDirectory() ? allFiles(f) : [f]; });
}

before(takeLock);
after(dropLock);

test("C-04 + C-10: public/plyr.svg verbatim 5669 B with w3.org-only URLs; full-surface gate green on the repo as-is", () => {
  const vendored = readFileSync(join(ROOT, "public", "plyr.svg"));
  assert.equal(vendored.length, 5669, "exactly 5669 bytes");
  assert.ok(vendored.equals(readFileSync(join(ROOT, "node_modules", "plyr", "dist", "plyr.svg"))), "byte-identical to the plyr package source");
  const urls = vendored.toString("utf8").match(/https?:\/\/[^\s"'<>()[\]]+/g) ?? [];
  assert.ok(urls.length >= 3, "sprite namespace URLs present");
  for (const u of urls) assert.match(u, /^https?:\/\/[a-z0-9.-]+\.w3\.org\//i, `non-w3.org URL literal (sanitize at copy time): ${u}`);
  const r = run("cdnGate.mjs");
  assert.equal(r.status, 0, r.out);
});

test("N-16 literal guard over server/ src/ public/ scripts/ tests/ docs/ + N-C16 header documents BOTH exclusions", () => {
  const needle = ["game", "db"].join(""); // constructed at runtime: the guard's own tests/ scan must not flag this file
  const hits = ["server", "src", "public", "scripts", "tests", "docs"].flatMap((d) => {
    const p = join(ROOT, d);
    return existsSync(p) ? allFiles(p).filter((f) => readFileSync(f, "utf8").includes(needle)) : [];
  });
  assert.deepEqual(hits, [], "accidental cross-project reference must appear in NONE of the six guarded dirs");
  const gate = readFileSync(join(ROOT, "scripts", "cdnGate.mjs"), "utf8");
  for (const s of ["N-C16", "server/ excluded", "https://accounts.google.com", "auth/drive.readonly", "scripts/ excluded", "harness"])
    assert.ok(gate.includes(s), `cdnGate header must document: ${s}`);
});

test("C-10 fixtures (authored): https:// in src/*.ts => 1; w3.org xmlns => 0; non-w3 sprite => 1; public @import fonts => 1; remote index src|href => 1", () => {
  const hadSrc = existsSync(SRC);
  const ts = join(SRC, "t5cdn.ts");
  const css = join(ROOT, "public", "t5cdn.css");
  const svg = join(ROOT, "public", "t5cdn.svg");
  const idx = join(ROOT, "public", "index.html");
  const bak = `${idx}.t5bak`; const hadIdx = existsSync(idx); // same-fs rename aside: post-T6 the real index.html must survive the fixture window untouched
  mkdirSync(SRC, { recursive: true }); if (hadIdx) renameSync(idx, bak);
  try {
    writeFileSync(ts, 'export const U = "https://evil.example/x";\n');
    let r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "remote https:// in src/*.ts must fail");
    assert.ok(r.out.includes("t5cdn.ts") && r.out.includes("evil.example"), r.out);
    writeFileSync(ts, 'export const S = "<svg xmlns=\\"http://www.w3.org/2000/svg\\"></svg>";\n'); // inline-SVG w3.org xmlns is legal
    assert.equal(run("cdnGate.mjs").status, 0, "w3.org xmlns fixture must pass");
    writeFileSync(css, '@import url("https://fonts.example/x.css");\n');
    r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "remote @import in public/*.css must fail");
    assert.ok(r.out.includes("t5cdn.css"), r.out);
    rmSync(css, { force: true });
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><!-- sprite --></svg>\n');
    assert.equal(run("cdnGate.mjs").status, 0, "w3-only sprite must pass");
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/i.png"/></svg>\n');
    r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "sprite with a non-w3.org URL literal MUST fail (never whitelist around it)");
    assert.ok(r.out.includes("t5cdn.svg"), r.out);
    rmSync(svg, { force: true });
    writeFileSync(idx, '<!doctype html><script src="https://cdn.example/x.js"></script>\n');
    r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "remote src|href in public/index.html must fail");
    assert.ok(r.out.includes("public/index.html: ") && r.out.includes("https://cdn.example/x.js"), r.out);
  } finally {
    for (const f of [ts, css, svg, idx]) rmSync(f, { force: true });
    if (!hadSrc && existsSync(SRC) && readdirSync(SRC).length === 0) rmSync(SRC, { recursive: true });
    if (hadIdx) renameSync(bak, idx);
  }
});

test("C-10 fixtures (dist): URL literals in driveplayer.js PASS (C-11); url(https://) css => 1; <script>/<link rel=stylesheet> http injection => 1", () => {
  rmSync(DIST, { recursive: true, force: true }); mkdirSync(DIST, { recursive: true });
  try {
    const js = join(DIST, "driveplayer.js");
    writeFileSync(js, 'var a="https://cdn.plyr.io/3.7.8/js/plyr.svg",b="https://www.youtube.com/watch?v=x";\n');
    assert.equal(run("cdnGate.mjs").status, 0, "C-11: bundled URL literals by design must NOT trip the gate");
    writeFileSync(join(DIST, "extra.css"), ".x{background:url(https://cdn.example/i.png)}\n");
    let r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "url(https://…) in dist css must fail");
    assert.ok(r.out.includes("extra.css") && r.out.includes("remote-css-url"), r.out);
    writeFileSync(js, 'var h=\'<script src="https://cdn.example/x.js"></script>\';\n');
    r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "remote <script …http…> injection must fail");
    assert.ok(r.out.includes("remote-injection"), r.out);
    writeFileSync(js, 'var l=\'<link rel="stylesheet" href="https://cdn.example/x.css">\';\n');
    r = run("cdnGate.mjs");
    assert.equal(r.status, 1, "remote stylesheet <link …http…> injection must fail");
    assert.ok(r.out.includes("remote-injection"), r.out);
  } finally { rmSync(DIST, { recursive: true, force: true }); }
});

test("M1+M2 hardening: uppercase scheme + protocol-relative fail closed (HTML attr + CSS url() only); bare // in src/*.ts stays green", () => {
  const hadSrc = existsSync(SRC); const ts = join(SRC, "t5hard.ts"); const css = join(ROOT, "public", "t5hard.css"); const idx = join(ROOT, "public", "index.html"); const bak = `${idx}.t5bak`; const hadIdx = existsSync(idx); const fails: string[] = []; const chk = (ok: boolean, m: string): void => { if (!ok) fails.push(m); }; mkdirSync(SRC, { recursive: true }); if (hadIdx) renameSync(idx, bak); try {
    writeFileSync(css, ".x{background:url(//evil.example/x.css)}\n"); const r1 = run("cdnGate.mjs"); chk(r1.status === 1, `M2 url(//) in public/*.css must exit 1: ${r1.out}`); chk(r1.out.includes("t5hard.css") && r1.out.includes("//evil.example"), r1.out); rmSync(css, { force: true });
    writeFileSync(ts, "export const C = 1; // bare // comment: no scheme => legal (scope limit: src/*.ts never scanned for //)\n"); chk(run("cdnGate.mjs").status === 0, "M2 scope limit: bare // comment in src/*.ts must stay green"); writeFileSync(ts, 'export const U = "HTTPS://evil.example/up";\n'); const r2 = run("cdnGate.mjs"); chk(r2.status === 1, `M1 uppercase HTTPS:// scheme in src/*.ts must exit 1: ${r2.out}`); chk(r2.out.includes("evil.example"), r2.out); rmSync(ts, { force: true });
    writeFileSync(idx, '<!doctype html><script src="//evil.example/x.js"></script>\n'); const r3 = run("cdnGate.mjs"); chk(r3.status === 1, `M2 protocol-relative src attr must exit 1: ${r3.out}`); chk(r3.out.includes("//evil.example/x.js"), r3.out);
    writeFileSync(idx, '<!doctype html><script src="HTTPS://cdn.example/u.js"></script>\n'); const r4 = run("cdnGate.mjs"); chk(r4.status === 1, `M1 uppercase scheme in index.html src attr must exit 1: ${r4.out}`); chk(r4.out.includes("HTTPS://cdn.example/u.js"), r4.out); assert.deepEqual(fails, [], `cdnGate M1+M2 hardening failed scenario(s): ${fails.join(" | ")}`);
  } finally { for (const f of [ts, css, idx]) rmSync(f, { force: true }); if (!hadSrc && existsSync(SRC) && readdirSync(SRC).length === 0) rmSync(SRC, { recursive: true }); if (hadIdx) renameSync(bak, idx); } });
