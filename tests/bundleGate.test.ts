import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { once } from "node:events";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import type { TokenStore } from "../server/tokenStore.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const SRC = join(ROOT, "src");
const ENTRY = join(SRC, "main.ts");
const KEY = Buffer.alloc(32, 7).toString("base64");
const LOCK = "/tmp/opencode/d5.lock"; // shared T5 fixture mutex: bundleGate/cdnGate test files both mutate src/ + dist/ (node --test runs files in parallel)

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
function run(script: string, env: Record<string, string> = {}): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", script)], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
function pseudo(n: number): Buffer { // deterministic incompressible bytes (sha256 chain) => gz(size) ≈ n, stable fixture math
  const b = Buffer.alloc(n); let seed = Buffer.from("t5-seed");
  for (let i = 0; i < n; i += 32) { seed = createHash("sha256").update(seed).digest(); seed.copy(b, i, 0, Math.min(32, n - i)); }
  return b;
}
function snapshotRepo(): Record<string, string> { // recursive sha256 of every repo file (vcs/deps/generated excluded) — M-11 before/after proof
  const skip = new Set(["node_modules", ".git", ".data"]); const out: Record<string, string> = {};
  const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const f = join(d, e.name);
    if (e.isDirectory()) walk(f); else out[f.slice(ROOT.length + 1)] = createHash("sha256").update(readFileSync(f)).digest("hex");
  } };
  walk(ROOT); return out;
}
function clearDist(): void { rmSync(DIST, { recursive: true, force: true }); } // dist/ is generated + untracked (global rule tolerates present-or-absent)
function dropEntryFixture(): void { // ONLY when this test created the fixture entry (post-T6: the real src/main.ts is never touched)
  for (const f of [ENTRY, join(SRC, "t5.css")]) if (existsSync(f)) rmSync(f);
  if (existsSync(SRC) && readdirSync(SRC).length === 0) rmSync(SRC, { recursive: true });
}
async function startApp(): Promise<{ base: string; close: () => Promise<void> }> {
  const cfg = loadConfig({ DP_SESSION_KEY: KEY, DRIVEPLAYER_TOKEN_KEY: KEY, PORT: "3000" });
  const app = createApp({ cfg, tokenStore: {} as TokenStore, getAccessToken: async (): Promise<string> => "TOK" });
  const s = app.listen(0, "127.0.0.1"); await once(s, "listening");
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: (): Promise<void> => new Promise((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}

before(takeLock);
after(dropLock);

test("real state: build + bundleGate exit 0 (pre-T6 absence notice, dist NOT created / post-T6 real build measured); package.json T5 wiring", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts.build, "node scripts/build.mjs");
  assert.equal(pkg.scripts["gate:bundle"], "node scripts/bundleGate.mjs");
  assert.equal(pkg.scripts["gate:cdn"], "node scripts/cdnGate.mjs");
  assert.equal(pkg.scripts.start, "node --env-file=.env --watch server/index.ts", "start untouched");
  assert.equal(pkg.scripts.test, "node --test 'tests/*.test.ts'", "test untouched");
  assert.equal(pkg.scripts.typecheck, "tsc --noEmit", "typecheck untouched");
  clearDist();
  const entry = existsSync(ENTRY);
  const b = run("build.mjs");
  assert.equal(b.status, 0, b.out);
  if (entry) assert.ok(existsSync(join(DIST, "driveplayer.js")), "post-T6: real build produced the artifact");
  else { assert.match(b.out, /src\/main\.ts absent/, "pre-T6 one-line notice"); assert.ok(!existsSync(DIST), "absence path must NOT create dist/"); }
  const g = run("bundleGate.mjs");
  assert.equal(g.status, 0, g.out);
  if (!entry) assert.match(g.out, /no-op/, "pre-T6 bundleGate no-op notice");
});

test("strict (release-gate T6+): src/main.ts present but a dist artifact missing => bundleGate exit 1 with missing-artifact report", () => {
  const had = existsSync(ENTRY);
  if (!had) { mkdirSync(SRC, { recursive: true }); writeFileSync(ENTRY, "export {};\n"); }
  clearDist();
  try {
    const r = run("bundleGate.mjs");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /missing dist artifact/);
    assert.match(r.out, /driveplayer\.js=false/);
  } finally { if (!had) dropEntryFixture(); clearDist(); }
});

test("m8/M-11 + DoD2 + NEW-4: env override, exact byte counts, <= boundary, ZERO repo mutation, BUNDLE_GATE_BYTES='' => 153600", () => {
  clearDist(); mkdirSync(DIST, { recursive: true });
  const js = pseudo(6000); // incompressible: gz(js) ≈ 6000 B, far above the 1000 B override
  const css = pseudo(2000);
  writeFileSync(join(DIST, "driveplayer.js"), js);
  writeFileSync(join(DIST, "driveplayer.css"), css);
  const gzJs = gzipSync(js).length;
  const gzCss = gzipSync(css).length;
  const total = gzJs + gzCss;
  const before = snapshotRepo();
  try {
    const breach = run("bundleGate.mjs", { BUNDLE_GATE_BYTES: "1000" }); // m8: override honored
    assert.equal(breach.status, 1, breach.out);
    assert.match(breach.out, /BUNDLE_GATE_BYTES=1000 B/);
    for (const n of [String(gzJs), String(gzCss), String(total)]) assert.ok(breach.out.includes(n), `failure report must state byte count ${n}: ${breach.out}`);
    const exact = run("bundleGate.mjs", { BUNDLE_GATE_BYTES: String(total) });
    assert.equal(exact.status, 0, `total == limit must PASS (<=): ${exact.out}`);
    const under = run("bundleGate.mjs", { BUNDLE_GATE_BYTES: String(total - 1) });
    assert.equal(under.status, 1, "breach by exactly 1 byte must FAIL");
    const empty = run("bundleGate.mjs", { BUNDLE_GATE_BYTES: "" }); // NEW-4: '' => 153600 via `||` (Number('') === 0 would brick the gate)
    assert.equal(empty.status, 0, empty.out);
    assert.ok(empty.out.includes("153600"), `empty env resolves to the 153600 default: ${empty.out}`);
    assert.deepEqual(snapshotRepo(), before, "M-11: gate invocations mutated no repository file (byte-identical tree)");
  } finally { clearDist(); }
});

test("build strict path: entry present => esbuild emits dist/driveplayer.js AND the dist/driveplayer.css sibling", () => {
  const had = existsSync(ENTRY);
  if (!had) {
    mkdirSync(SRC, { recursive: true });
    writeFileSync(join(SRC, "t5.css"), ".t5{color:#000}\n");
    writeFileSync(ENTRY, 'import "./t5.css";\nexport {};\n');
  }
  clearDist();
  try {
    const r = run("build.mjs");
    assert.equal(r.status, 0, r.out);
    assert.ok(existsSync(join(DIST, "driveplayer.js")), "js artifact exists");
    assert.ok(existsSync(join(DIST, "driveplayer.css")), "CSS sibling exists");
  } finally { if (!had) dropEntryFixture(); clearDist(); }
});

test("m16/M-07 + m9/n6: boots without dist/ (skip-if-absent), serves /plyr.svg + bundle when present, API JSON and 401 beat static", async () => {
  clearDist();
  let app = await startApp(); // (1) no dist/ at all — registerStatic must skip it without throwing
  try {
    const h1 = await fetch(`${app.base}/healthz`);
    assert.equal(h1.status, 200, "server starts fine without dist/");
    assert.match(h1.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(((await h1.json()) as { ok: boolean }).ok, true);
    const svg = await fetch(`${app.base}/plyr.svg`);
    assert.equal(svg.status, 200, "C-04: public/plyr.svg served same-origin");
    assert.match(svg.headers.get("content-type") ?? "", /svg/);
    assert.equal((await svg.arrayBuffer()).byteLength, 5669, "5669 vendored bytes on the wire");
  } finally { await app.close(); }
  mkdirSync(DIST, { recursive: true }); writeFileSync(join(DIST, "driveplayer.js"), "/*t5-fixture*/\n");
  const idx = join(ROOT, "public", "index.html"); const hadIdx = existsSync(idx);
  if (!hadIdx) writeFileSync(idx, "<!doctype html><title>t5-fixture</title>");
  app = await startApp(); // (2) dist/ present + an index.html-like file present
  try {
    const js = await fetch(`${app.base}/driveplayer.js`);
    assert.equal(js.status, 200, "bundle served once dist/ exists");
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
    const root = await fetch(`${app.base}/`);
    assert.equal(root.status, 200, "static index served when present");
    assert.match(root.headers.get("content-type") ?? "", /html/);
    const h2 = await fetch(`${app.base}/healthz`);
    assert.equal(h2.status, 200);
    assert.match(h2.headers.get("content-type") ?? "", /application\/json/, "m9/n6: API JSON wins over static");
    assert.equal(((await h2.json()) as { ok: boolean }).ok, true);
    const api = await fetch(`${app.base}/api/files`);
    assert.equal(api.status, 401, "m9/n6: API route wins over static (registerStatic is LAST)");
    assert.deepEqual(await api.json(), { error: "AUTH_REQUIRED" });
  } finally {
    await app.close();
    if (!hadIdx) rmSync(idx, { force: true });
    clearDist();
  }
});

test("M3 fail-closed: BUNDLE_GATE_BYTES='abc' => NaN limit must exit 1 with the invalid value named BEFORE the no-op/breach comparison", () => {
  const r = run("bundleGate.mjs", { BUNDLE_GATE_BYTES: "abc" }); assert.equal(r.status, 1, `total > NaN is always false: non-finite BUNDLE_GATE_BYTES must fail closed: ${r.out}`); assert.ok(r.out.includes('BUNDLE_GATE_BYTES="abc"'), r.out); });
