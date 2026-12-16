// T10 RED reproduction tests (code_fix, §1.6 red-green): authored BEFORE src/auth.ts, src/playlist.ts and
// src/input.ts exist — the three static module imports below must fail (TS2307 ×3 / ERR_MODULE_NOT_FOUND) = the
// red proof. ONLY tests/playlist.test.ts is created; no existing file is touched. src/main.ts (T6 stub) is
// NEVER edited and NEVER imported here — green main.ts will carry `import "plyr/dist/plyr.css"` and Node
// cannot load CSS (n5 also kills the stub console.log), so main.ts is pinned via readFileSync source
// assertions (T9 static-grep pattern).
// Plan-pinned symbols (DP-PLAN-v4 T10 line 419): startAuthPopup(win, api, opts): Promise<Session> (poll loop)
//   from ../src/auth.ts · renderPlaylist(container, queue, index) with aria-live="polite" from ../src/playlist.ts
//   · bindKeys(win, {onNext, onPrev}) from ../src/input.ts · src/main.ts composition root (list → queue →
//   mount → playbackState → keys → auth).
// PINNED CONTRACTS exported from src/auth.ts (orchestrator-visible; the plan pins none of their shapes — the
//   minimal structures below are TEST-PINNED for contract strength):
//   Session = EXACTLY { email: string } — server evidence: GET /api/auth/me responds res.json({email}) only
//     (server/routes/auth.ts:79); unauthenticated/expired ⇒ 401 {error:"AUTH_REQUIRED"} (tests/auth.test.ts:177-186).
//   AuthApi = { me(): Promise<Session | null> } — null IS the 401/AUTH_REQUIRED case behind the seam (the HTTP
//     envelope is consumed inside auth.ts; these tests drive the seam only).
//   AuthOpts = ALL-OPTIONAL fields — every test passes {} ⇒ defaults MUST be 1000 ms poll / 30 000 ms timeout
//     (a required field would break these calls ⇒ escalate to the orchestrator, never re-pin silently).
//   win seam = node EventTarget + open(url, target?) → {closed:boolean} (structural; F8: keyboard/focus/poll
//     events all stay in the NODE realm — linkedom never carries them).
// POLL PINS (plan 427): first /me poll AT t=1000 (NOT immediate at start), then every 1000 ms (count =
//   floor(elapsed/1000)); success ⇒ resolve with THE Session and STOP polling; never-success ⇒ EXACTLY 30
//   calls (t=1000..30000 — the 30th IS the final recheck AT the deadline) then REJECT with an Error whose
//   message contains "auth timeout"; popup.closed observed ONLY at poll boundaries (never a synchronous
//   watcher at the instant of closing) ⇒ REJECT with message containing "popup closed"; "focus" ⇒ immediate
//   recheck (+1 with zero timer advance), cadence then continues (≥2 by t=1500 — NOT exact: the two
//   legitimate reschedule shapes both converge there). Key events = "keydown" (event-type pin).
// KEY PIN: literal LOWERCASE "n"/"p" only — the plan says "N/P keys" with NO case/shift clause anywhere
//   (424, T11 walkthrough item 5); uppercase N/P is deliberately NOT asserted either way.
// PLAYLIST STRUCTURE PINS: (a) the CONTAINER ITSELF carries aria-live="polite" and exactly ZERO descendants
//   do (rejected alternative: a dedicated <aside> child — rationale: ONE scoped live region, never nested
//   double-announcements on a shared root); (b) an element whose textContent is CHARACTER-EXACT
//   `Track <i> of <n>: <name>` with 1-based i (index 1 of 3 ⇒ "Track 2 of 3: two.mp4"); empty queue/index −1
//   ⇒ TEST-AUTHORED minimal empty-state literal "No tracks" (NOT plan-pinned — flagged for the green phase);
//   (c) current-track marker = aria-current="true" (chosen over a class: semantic + a11y) on the current
//   item's control, EXACTLY ONE at all times; (d) SEAM FLAG — renderPlaylist's `queue` param is pinned as the
//   ordered ITEM ARRAY: the real src/queue.ts exposes NO items accessor (index getter only) and queue.ts is
//   NOT a T10 Target File (plan 418), so the param CANNOT be the queue module object; tests still drive
//   queue.index from the REAL queue (the hostile test enqueues through it — selection lands on the last item).
// 401 TRIGGER: src/api.ts listFolder THROWS an Error whose MESSAGE carries `listFolder: HTTP 401 for <path>`
//   with NO status property (src/api.ts:21) and DISCARDS the {error:"AUTH_REQUIRED"} body ⇒ main.ts detection
//   is pinned by source regex /401|AUTH_REQUIRED/ + a startAuthPopup( call. Coverage check: NO prior test
//   covered listFolder's 401 throw (tests/ui.test.ts = happy-path fetch only) ⇒ the runtime pin below is NEW
//   and contradicts nothing; the server-side envelope is already pinned by tests/list.test.ts:75.
// ERROR-TOKEN rendering (plan §0 line 22 "accurate unsupported message", gate-carried into T10): option (i)
//   SOURCE PIN ONLY (mapping tokens + human text + first-wins structure hint); option (ii) a new export
//   DECLINED — zero seam invention. "Ignore-after-destroy" is already behavioral at the player boundary (T9
//   Pin B unbinds listeners at destroy) — cross-referenced here, never duplicated. The plyr.css import pin
//   below is ALSO why this file must never import main.ts. GREEN COLLISION FLAG: tests/shell.test.ts:73
//   asserts /DriveJuke boot/ in main.ts while n5 removes its console.log — green must keep a "DriveJuke
//   boot" token (e.g. a comment) or shell.test needs an orchestrator ruling; shell.test:80 forbids @import in
//   app.css ⇒ plyr.css MUST arrive via the main.ts import pinned below, never via CSS. "dp:resume" = the
//   DB-3 resume-key PREFIX (full key dp:resume:<fileId> — keyFor is file-id-keyed); keyFor O(1) = contract
//   note only (not meaningfully greppable — no code pin); attach-once = EXACTLY ONE attachPlaybackState(
//   call site; composition pins = call PRESENCE only (plan order NOT pinned).
// PROBES (Node 22.23.2): mock timers { apis: ["setTimeout","Date"] } accepted; tick() advances Date.now AND
//   runs due callbacks; keyboard Event = node Event + Object.defineProperty(e,"key",…) works, KeyboardEvent
//   ctor absent (ReferenceError). Isolation: beforeEach = fresh window EventTarget + queue.clear(); mock
//   timers per-test (auto-reset); fetch stub restored in finally; NO sleeps — flush() = setImmediate (never
//   mocked) drains microtasks after each tick.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { listFolder, type FileItem } from "../src/api.ts";
import { queue } from "../src/queue.ts";
import { startAuthPopup, type AuthApi, type AuthOpts, type Session } from "../src/auth.ts";
import * as authD3 from "../src/auth.ts"; // D3 red seam: symbols absent today — namespace read keeps every pre-existing pin GREEN (plan B.4 named-import flips at green)
import { renderPlaylist } from "../src/playlist.ts";
import { bindKeys } from "../src/input.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SESSION: Session = { email: "user@example.com" }; // Session pin: EXACTLY {email} per /api/auth/me
const T1: FileItem = { id: "vid-00001", name: "one.mp4", mimeType: "video/mp4" };
const T2: FileItem = { id: "vid-00002", name: "two.mp4", mimeType: "video/mp4" };
const T3: FileItem = { id: "vid-00003", name: "three.mp4", mimeType: "video/mp4" };
type Outcome = { ok: true; value: Session } | { ok: false; error: unknown } | null;
type ApiCtl = { calls: number; answer: Session | null };
type Popup = { closed: boolean; location?: { search?: string } }; // N2 (plan-sanctioned): optional location seam for the D3 rejection rigs — existing { closed: false } literals stay assignable
type Rig = { win: EventTarget & { open(url: string): Popup }; popup: Popup; openCalls: string[]; ctl: ApiCtl; box: { out: Outcome } };
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
// ENOENT tolerance NARROWED to transient fixture basenames only (SEC hardening, critic info on 568c41ef):
// a parallel gate fixture (cdnGate src/t5cdn.ts|t5hard.ts; bundleGate src/main.ts-when-fixture|src/t5.css,
// each created then deleted in its finally) can vanish between walk()'s readdir list and this read. Only
// those basenames may be skipped on ENOENT; a vanished REAL src file now rethrows instead of being silently
// skipped. Every other error rethrows. Fixed-path reads stay strict.
const TRANSIENT_SRC_BASENAMES = new Set(["main.ts", "t5.css", "t5cdn.ts", "t5hard.ts"]);
function readSrcWalked(f: string): string | null {
  try { return readFileSync(f, "utf8"); } catch (e) {
    if ((e as { code?: unknown } | null)?.code === "ENOENT" && TRANSIENT_SRC_BASENAMES.has(basename(f))) return null;
    throw e;
  }
}
const fresh = (): HTMLElement => parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement;
const flush = (): Promise<void> => new Promise((r) => setImmediate(r)); // NOT a sleep: drains microtasks, setImmediate never mocked
function press(win: EventTarget, key: string): void { // F8 probe: node Event + defineProperty carries `key` (KeyboardEvent ctor absent)
  const e = new Event("keydown");
  Object.defineProperty(e, "key", { value: key });
  win.dispatchEvent(e);
}
function readMain(): string { // non-vacuity guard rides every source pin: doesNotMatch cannot pass on an empty file
  const main = readFileSync(join(ROOT, "src", "main.ts"), "utf8");
  assert.ok(main.length >= 50, "src/main.ts is a real file (≥50 chars) — source-pin non-vacuity guard");
  return main;
}
function makeApi(ctl: ApiCtl): AuthApi { return { me: (): Promise<Session | null> => { ctl.calls += 1; return Promise.resolve(ctl.answer); }, logout: (): Promise<void> => Promise.resolve() }; }
function track(p: Promise<Session>): { out: Outcome } { // handler attached IMMEDIATELY — no unhandled rejection window
  const box = { out: null as Outcome };
  void p.then((v) => { box.out = { ok: true, value: v }; }, (e) => { box.out = { ok: false, error: e }; });
  return box;
}
function authRig(answer: Session | null): Rig { // caller enables mock timers FIRST; startAuthPopup runs inside
  const popup: Popup = { closed: false }, openCalls: string[] = [];
  const win = new EventTarget() as Rig["win"];
  win.open = (url: string): Popup => { openCalls.push(url); return popup; };
  const ctl: ApiCtl = { calls: 0, answer };
  return { win, popup, openCalls, ctl, box: track(startAuthPopup(win, makeApi(ctl), {})) }; // {} ⇒ AuthOpts defaults (1000/30000)
}
const A = authD3 as unknown as { popupAuthError?: (search: string) => string | null; AUTH_REJECTED_MSG?: string }; // T12-D3 symbols (undefined ⇒ RED on the assertion below, never an import failure)
beforeEach(() => {
  (globalThis as unknown as { window: EventTarget }).window = new EventTarget(); // fresh queue dispatch seam per test (F8)
  queue.clear();
});

test("bindKeys WIRE (plan 424 N/P): lowercase keydown 'n'/'p' invoke onNext/onPrev EXACTLY once per press (repeatable — no one-shot unbind); other keys ⇒ zero invocations", () => {
  let nexts = 0, prevs = 0;
  const win = new EventTarget();
  bindKeys(win, { onNext: (): void => { nexts += 1; }, onPrev: (): void => { prevs += 1; } });
  press(win, "n"); press(win, "n"); press(win, "p");
  assert.equal(nexts, 2, "two 'n' keydowns ⇒ exactly two onNext calls (one call per keypress, listeners stay bound)");
  assert.equal(prevs, 1, "one 'p' keydown ⇒ exactly one onPrev call");
  press(win, "j"); press(win, "ArrowRight"); press(win, "Tab"); press(win, "x");
  assert.equal(nexts + prevs, 3, "j / ArrowRight / Tab / x ⇒ ZERO callback invocations (lowercase n/p is the pinned key set; uppercase deliberately unpinned)");
});

test("bindKeys ↔ REAL queue integration (plan 424 'advance/clamp'): onNext → queue.next() CLAMPS at the last index; repeated onPrev → queue.prev() lands on 0 and clamps (no wrap, no −1)", () => {
  const events: number[] = [];
  globalThis.window.addEventListener("dp:track", (e) => events.push((e as CustomEvent<{ index: number }>).detail.index));
  const win = new EventTarget();
  bindKeys(win, { onNext: (): void => queue.next(), onPrev: (): void => queue.prev() });
  queue.enqueue(T1); queue.enqueue(T2); // selection lands on T2 (index 1)
  assert.equal(queue.index, 1, "two enqueues ⇒ index 1 (baseline: the queue is live under the key wiring)");
  press(win, "n"); // at LAST ⇒ clamp (T7 semantics must survive the key wire)
  assert.equal(queue.index, 1, "'n' at the LAST index CLAMPS — bindKeys→queue.next() never wraps to 0");
  press(win, "p"); press(win, "p"); press(win, "p");
  assert.equal(queue.index, 0, "three 'p' presses land exactly on FIRST and CLAMP (never −1, never wraps to the last item)");
  assert.deepEqual(events, [0, 1, 0], "dp:track fired only for REAL moves — the clamped boundary presses dispatch ZERO events");
});

test("renderPlaylist a11y (plan 425): container ITSELF carries aria-live='polite' with ZERO descendant live regions; CHARACTER-EXACT `Track 2 of 3: two.mp4` announcement element; EXACTLY ONE aria-current='true' marker on the current item", () => {
  const container = fresh();
  renderPlaylist(container, [T1, T2, T3], 1);
  assert.equal(container.getAttribute("aria-live"), "polite", "PIN: the container ITSELF is the live region (aria-live='polite' set on the render target)");
  assert.equal(container.querySelectorAll("[aria-live]").length, 0, "ZERO descendant aria-live attributes — one scoped live region, no nested double-announcements");
  const template = "Track 2 of 3: two.mp4"; // 1-based index: index 1 of 3 ⇒ "Track 2 of 3: <name2>"
  const exact = [container, ...Array.from(container.querySelectorAll("*"))].filter((el) => (el.textContent ?? "") === template);
  assert.ok(exact.length >= 1, `an element's textContent equals EXACTLY "${template}" — character-for-character, 1-based, no rewording`);
  const marks = Array.from(container.querySelectorAll('[aria-current="true"]'));
  assert.equal(marks.length, 1, "EXACTLY ONE current-track marker after render (marker = aria-current='true', pinned over a class)");
  assert.ok((marks[0]?.textContent ?? "").includes("two.mp4"), "the marker sits on the CURRENT item's control (index 1 ⇒ two.mp4)");
});

test("renderPlaylist EMPTY state (index −1, queue []) pins the TEST-AUTHORED literal 'No tracks': stale announcement removed, live region persists", () => {
  const container = fresh();
  renderPlaylist(container, [T1, T2, T3], 1);
  renderPlaylist(container, [], -1); // empty re-render
  assert.ok((container.textContent ?? "").includes("No tracks"), "PIN (test-authored, flagged): minimal empty-state text 'No tracks' at index −1");
  assert.doesNotMatch(container.textContent ?? "", /Track \d+ of \d+/, "the stale 'Track n of m' announcement is REMOVED — no phantom queue position announced");
  assert.equal(container.getAttribute("aria-live"), "polite", "live region persists across the empty render (a11y seam stays armed)");
});

test("renderPlaylist RE-RENDER on index change (plan 424 highlight): marker MOVES — still exactly one, on the new item, old item carries no marker", () => {
  const container = fresh();
  renderPlaylist(container, [T1, T2, T3], 1);
  renderPlaylist(container, [T1, T2, T3], 2); // index 1 → 2
  const marks = Array.from(container.querySelectorAll('[aria-current="true"]'));
  assert.equal(marks.length, 1, "after re-render EXACTLY ONE marker remains (the old one did NOT linger)");
  assert.ok((marks[0]?.textContent ?? "").includes("three.mp4"), "the marker MOVED to the new current item (index 2 ⇒ three.mp4)");
  assert.ok(!(marks[0]?.textContent ?? "").includes("two.mp4"), "the marker is NOT still on the previous item — old has no aria-current marker (stale/wrapper guard)");
});

test("H-02 DOM half 2 (plan 428): three hostile names enqueue through the REAL queue and renderPlaylist renders them INERT — zero script/img/svg elements, verbatim textContent, nothing executed; repo-wide innerHTML-class grep over src/ EMPTY", () => {
  const payloads = ['<img src=x onerror=alert(1)>', '<script>window.pwned=1</script>', '"><svg onload=alert(1)>'];
  const evil = payloads.map((name, i) => ({ id: `evil-${i}`, name, mimeType: "video/mp4" }) as FileItem);
  for (const it of evil) queue.enqueue(it); // REAL queue drives the index (selection = last enqueue ⇒ 2)
  const container = fresh();
  renderPlaylist(container, evil, queue.index);
  assert.equal(container.querySelectorAll("script, img, svg").length, 0, "hostile markup NEVER materialises as elements (textContent/setAttribute only)");
  for (const p of payloads) assert.ok((container.textContent ?? "").includes(p), `payload round-trips VERBATIM as inert text: ${p}`);
  assert.equal((globalThis as { pwned?: unknown }).pwned, undefined, "no window.pwned side-effect — zero script elements, nothing executed");
  const hits = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts")).filter((f) => { const text = readSrcWalked(f); return text !== null && /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text); });
  assert.deepEqual(hits, [], "repo-wide innerHTML-class grep over ALL of src/ is EMPTY (plan 428 — binds current and future files)");
});

test("plan 426 popup: opens EXACTLY ONCE with the RELATIVE '/api/auth/login' (server 302 → Google; DB-2 Option A, no GIS script) — no origin prefix, never re-opened by the poll loop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null);
  await flush();
  assert.deepEqual(r.openCalls, ["/api/auth/login"], "win.open called ONCE, first arg EXACTLY '/api/auth/login' — relative, origin-free (plan 426)");
  assert.equal(r.ctl.calls, 0, "ZERO /me polls before the first 1 s boundary — popup opens first, polling starts at t=1000");
  t.mock.timers.tick(1000); await flush();
  assert.equal(r.openCalls.length, 1, "the poll loop NEVER re-opens the popup across ticks (one window per sign-in attempt)");
  assert.equal(r.ctl.calls, 1, "poll cadence runs with the popup open (non-vacuity: the loop is armed)");
});

test("401 TRIGGER substrate (runtime, src/api.ts) + composition source pin (plan 426): listFolder REJECTS with message 'listFolder: HTTP 401 for /api/files' and NO status property; main.ts carries a /401|AUTH_REQUIRED/ branch AND a startAuthPopup( call", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (): Promise<Response> => new Response(JSON.stringify({ error: "AUTH_REQUIRED" }), { status: 401, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    const err = await listFolder().then(() => null, (e: unknown) => e);
    assert.ok(err instanceof Error, "listFolder REJECTS (never resolves) on a 401 response");
    assert.match((err as Error).message, /listFolder: HTTP 401 for \/api\/files/, "the MESSAGE carries status AND path verbatim (src/api.ts:21) — the {error:'AUTH_REQUIRED'} body is DISCARDED client-side");
    assert.equal((err as { status?: number }).status, undefined, "NO status property on the thrown Error — composition CANNOT read err.status (pins the message-regex source pin next)");
  } finally { globalThis.fetch = real; }
  const main = readMain();
  assert.match(main, /401|AUTH_REQUIRED/, "main.ts carries a 401-detection branch (sign-in trigger, plan 426)");
  assert.match(main, /startAuthPopup\s*\(/, "the detection's remedy startAuthPopup( is actually invoked in the composition root");
});

test("error-token rendering source pin — option (i), ZERO seam invention (plan §0 line 22 gate-carried): CODEC_UNSUPPORTED + MEDIA_ERR_* tokens, human 'unsupported' text, first-wins flag declaration + 'if (!' guard", () => {
  const main = readMain();
  assert.match(main, /CODEC_UNSUPPORTED/, "the sync unsupported-code token appears in the composition mapping table");
  assert.match(main, /MEDIA_ERR_/, "async media-error tokens present (second half of the dedupe scenario: MEDIA_ERR_SRC_NOT_SUPPORTED after CODEC_UNSUPPORTED)");
  assert.match(main, /unsupported/i, "human-readable 'unsupported' wording (plan §0 line 22: accurate unsupported message for exotic containers)");
  assert.match(main, /\b(?:let|const)\s+\w*(?:shown|Shown|reported|Reported|rendered|Rendered)\w*\s*[:=]/, "FIRST-WINS structure hint: a declared shown|reported|rendered boolean (first error renders, later duplicate ignored)");
  assert.match(main, /if\s*\(\s*!/, "FIRST-WINS guard shape: an 'if (!…)' suppression check exists ⇒ renders exactly ONCE");
});

test("n5 + ui-ux T8 deferred carry (plan 429 + 431) source pins: repo-wide zero console.log/debug/debugger over src/ (stub console.log must DIE), local plyr/dist/plyr.css import present, zero URL-form imports", () => {
  const main = readMain(); // ≥50-char guard = non-vacuity for the doesNotMatch
  const hits = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts")).filter((f) => { const text = readSrcWalked(f); return text !== null && /console\.(log|debug)|debugger/.test(text); });
  assert.deepEqual(hits, [], "plan-429 EXACT grep over ALL of src/ — RED today: src/main.ts's stub console.log is listed here");
  assert.match(main, /import\s+["']plyr\/dist\/plyr\.css["']/, "ui-ux T8 carry: main.ts imports the LOCAL plyr CSS (bundled to /drivejuke.css) — RED: the T6 stub lacks it");
  assert.ok(!/import\s+["']https?:/.test(main), "every main.ts import is a LOCAL bare path, never a URL module (C-11/no-CDN) — and the CSS import is WHY this file must never import main.ts");
});

test("composition wiring (plan 419 + 430) source pins: list → queue → mount → playbackState → keys → auth call presences, A-1 .catch, F6 localStorage adapter + DB-3 'dp:resume' prefix, attach-once", () => {
  const main = readMain();
  for (const call of ["mountBrowse(", "renderPlaylist(", "mountPlayer(", "attachPlaybackState(", "bindKeys(", "startAuthPopup("]) {
    assert.ok(main.includes(call), `composition root contains ${call.slice(0, -1)} (plan-419 pipeline presence; source ORDER not pinned)`);
  }
  assert.match(main, /["']dp:track["']/, "queue pipeline wired at both real locations: selection→enqueue lives in frozen ui.ts:73 (behaviorally pinned in tests/ui.test.ts); main.ts listens for dp:track (plan 430 queue → dp:track → player) to re-render/mount");
  assert.match(main, /\.catch\s*\(/, "A-1: a rejection catch exists in the composition (browse-load failure handled, never an unhandled rejection)");
  assert.match(main, /localStorage/, "F6 ruling: the localStorage KeyValueStore adapter lives in the COMPOSITION ROOT (forbidden in playbackState.ts — tests/playbackState.test.ts)");
  assert.match(main, /dp:resume/, "DB-3 resume-key PREFIX literal 'dp:resume' present (keyFor is file-id-keyed ⇒ full key dp:resume:<fileId>) — keyFor O(1) = contract note, not greppable");
  assert.equal((main.match(/attachPlaybackState\s*\(/g) ?? []).length, 1, "attach-once: EXACTLY ONE attachPlaybackState( call site (double-attach would double-persist)");
});

test("M-05 poll cadence: /api/auth/me FIRST poll AT t=1000 (not immediate at start), then every 1000 ms — count = floor(elapsed/1000) through 5 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null);
  assert.equal(r.ctl.calls, 0, "ZERO polls synchronously at start — the first call lands ON the t=1000 boundary (pinned choice)");
  for (let i = 1; i <= 5; i++) { t.mock.timers.tick(1000); await flush(); assert.equal(r.ctl.calls, i, `after ${i} × 1000 ms ⇒ exactly ${i} /me calls`); }
  assert.equal(r.box.out, null, "me() keeps returning null ⇒ still pending at t=5000 (non-vacuity: the loop is alive, not crashed)");
});

test("M-05 SUCCESS: api.me returning a Session RESOLVES the promise with that exact Session and polling STOPS (5 more seconds ⇒ zero further /me calls)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(SESSION);
  t.mock.timers.tick(1000); await flush();
  const o = r.box.out as { ok: true; value: Session } | null;
  assert.ok(o !== null && o.ok === true, "the first successful poll RESOLVES the promise (no 30 s wait)");
  assert.deepEqual(o?.value, { email: "user@example.com" }, "resolves with THE Session from api.me — Session = exactly {email} (server /api/auth/me evidence)");
  const frozen = r.ctl.calls;
  t.mock.timers.tick(5000); await flush();
  assert.equal(r.ctl.calls, frozen, "polling STOPPED after success — ZERO further /api/auth/me calls across 5 s");
});

test("M-05 30 s TIMEOUT with never-success: EXACTLY 30 /me calls (t=1000..30000) — the 30th IS the final recheck AT the deadline — then REJECTS with an Error containing 'auth timeout'", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null);
  for (let i = 0; i < 29; i++) { t.mock.timers.tick(1000); await flush(); }
  assert.equal(r.ctl.calls, 29, "polls at t=1000..29000 ⇒ 29 calls (cadence holds right up to the deadline)");
  assert.equal(r.box.out, null, "still pending ONE millisecond-region before the deadline (timeout not fired early)");
  t.mock.timers.tick(1000); await flush(); // t=30000
  assert.equal(r.ctl.calls, 30, "one FINAL recheck lands AT the 30000 ms deadline even though it is the timeout boundary (plan 427 explicit)");
  const o = r.box.out as { ok: false; error: unknown } | null;
  assert.ok(o !== null && o.ok === false, "the promise REJECTS at the timeout (never resolves, never hangs)");
  assert.ok((o?.error ?? null) instanceof Error, "rejection value is an Error instance");
  assert.match(String((o as { error?: unknown } | null)?.error), /auth timeout/, "stable rejection substring 'auth timeout' (pinned message contract)");
});

test("M-05 popup.closed ⇒ fail fast at the NEXT POLL BOUNDARY (not a synchronous watcher): closing between polls leaves the promise pending until the boundary tick, which REJECTS with 'popup closed'", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null);
  t.mock.timers.tick(1000); await flush();
  assert.equal(r.ctl.calls, 1, "baseline: first poll ran at t=1000");
  r.popup.closed = true;
  await flush();
  assert.equal(r.box.out, null, "PIN: closing is observed ONLY at a poll boundary — NO synchronous rejection at the instant of closing (impl cannot watch it)");
  t.mock.timers.tick(1000); await flush();
  const o = r.box.out as { ok: false; error: unknown } | null;
  assert.ok(o !== null && o.ok === false, "the next poll boundary rejects (fail fast, ≤1 poll interval of detection latency)");
  assert.match(String((o as { error?: unknown } | null)?.error), /popup closed/, "distinct fail-fast substring 'popup closed' (never conflated with the timeout message)");
});

test("M-05 window focus ⇒ IMMEDIATE recheck: a 'focus' event mid-interval fires /me with ZERO timer advance, then polling continues", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null);
  t.mock.timers.tick(500); await flush();
  assert.equal(r.ctl.calls, 0, "mid-interval (t=500): no poll before the first 1000 ms boundary (interval genuinely pending)");
  r.win.dispatchEvent(new Event("focus")); await flush();
  assert.equal(r.ctl.calls, 1, "'focus' ⇒ IMMEDIATE recheck: +1 /me call with NO timer advanced (count moved without any tick)");
  t.mock.timers.tick(1000); await flush(); // t=1500
  assert.ok(r.ctl.calls >= 2, "polling CONTINUES after the focus-triggered recheck (cadence not cancelled — ≥2 by t=1500; exact count unpinned: two legit reschedule shapes)");
});

test("T12-D3: popupAuthError parser + startAuthPopup REJECTS at the FIRST poll boundary on popup.location.search=auth_error=forbidden (ctl.calls===0 at rejection; continuation polls on)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null); r.popup.location = { search: "?auth_error=forbidden" };
  t.mock.timers.tick(1000); await flush();
  const o = r.box.out;
  assert.ok(o !== null && o.ok === false, "R7/F1(ii): rejection at the FIRST boundary — no 30-tick timeout (today: never rejects)");
  assert.equal(r.ctl.calls, 0, "N1: the boundary check precedes api.me() — zero wasted round trips at rejection");
  assert.equal(String(o.error), A.AUTH_REJECTED_MSG, "R7: rejection message is EXACTLY AUTH_REJECTED_MSG (single shared literal)");
  assert.deepEqual([typeof A.popupAuthError, A.popupAuthError!("?auth_error=forbidden"), A.popupAuthError!(""), A.popupAuthError!("?x=1")], ["function", A.AUTH_REJECTED_MSG, null, null], "R7: parser exported — forbidden ⇒ AUTH_REJECTED_MSG; '' / '?x=1' ⇒ null (no false rejection)");
  const c = authRig(null); c.popup.location = { search: "" }; // continuation case: same-origin WITHOUT the param ⇒ polling keeps going
  t.mock.timers.tick(1000); await flush();
  assert.ok(c.ctl.calls >= 1, "continuation: later ticks still fire api.me() when the param is absent");
  assert.equal(c.box.out, null, "rejection fires ONLY when the same-origin auth_error param is present");
});

test("T12-D3 (B1): cross-origin SecurityError on popup.location does not break polling — rejection fires only at same-origin auth_error=forbidden", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let crossOrigin = true; const r = authRig(null);
  Object.defineProperty(r.popup, "location", { configurable: true, get: (): unknown => {
    if (crossOrigin) throw new DOMException("Blocked a frame with origin from accessing a cross-origin frame.", "SecurityError");
    return { search: "?auth_error=forbidden" };
  } });
  t.mock.timers.tick(1000); await flush();
  assert.ok(r.ctl.calls >= 1, "R8/B1: polling SURVIVES the cross-origin phase — later ticks still fire api.me() (unguarded read would kill the re-arm)");
  assert.equal(r.box.out, null, "R8/B1: NO rejection while cross-origin (guarded read yields '' — rejection waits for same-origin)");
  crossOrigin = false; // same-origin redirect carrying the fixed-literal param
  t.mock.timers.tick(1000); await flush();
  const o = r.box.out as { ok: false; error: unknown } | null; // cast = repo pattern (tests/playlist.test.ts:267/282): post-assert.equal narrowing collapses the union
  assert.ok(o !== null && o.ok === false, "R8: EXACTLY ONE rejection after the same-origin auth_error=forbidden redirect (today: never — boundary check absent)");
  assert.equal((o.error as Error).message, A.AUTH_REJECTED_MSG, "rejection value is an Error whose message is EXACTLY AUTH_REJECTED_MSG");
  const frozen = r.ctl.calls; t.mock.timers.tick(5000); await flush();
  assert.equal(r.ctl.calls, frozen, "finish() cleared the cadence timer — ZERO further me() calls after rejection (≤1-tick stop, never tick 30)");
});

test("T12-D3 substrate (GREEN guard): listFolder maps HTTP 403 → thrown message carries 'listFolder: HTTP 403 for /api/files' (src/api.ts:21 reachability for the onFatal /403/ branch)", async () => {
  const real = globalThis.fetch; globalThis.fetch = (async (): Promise<Response> => new Response(JSON.stringify({ error: "FORBIDDEN" }), { status: 403, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    const err = await listFolder().then(() => null, (e: unknown) => e);
    assert.ok(err instanceof Error, "403 must REJECT, never resolve");
    assert.match((err as Error).message, /listFolder: HTTP 403 for \/api\/files/, "status 403 rides the message verbatim (pre-existing substrate — no src/api.ts change in D3)");
    assert.equal((err as { status?: number }).status, undefined, "no status property — main.ts detects via message regex only");
  } finally { globalThis.fetch = real; }
});

test("T12-D3: main.ts stale-session defense — onFatal /403|FORBIDDEN/ branch, boot popupAuthError suppression, SINGLE-SOURCE rejection literal", () => {
  const main = readMain();
  assert.match(main, /403\|FORBIDDEN/, "R10/F1(iii): onFatal gains the /403|FORBIDDEN/ branch (today: absent — a stale session renders the raw 'HTTP 403' text)");
  assert.match(main, /popupAuthError\(window\.location\.search\)/, "R10/F1(ii): boot reads auth_error and shows WITHOUT boot() (else nested popup chain)");
  assert.ok(main.includes("AUTH_REJECTED_MSG"), "parent shows the SHARED identifier — never a drifted literal copy");
  const n = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts")).reduce((k, f) => { const text = readSrcWalked(f); return text === null ? k : k + text.split("access restricted — invite-only").length - 1; }, 0);
  assert.equal(n, 1, "DoD literal single-source: the message text exists EXACTLY ONCE across src/ (the AUTH_REJECTED_MSG definition)");
});

// --- Step 2 RED (plan 984f27ab, architect cabc31dd ACCEPTED items 3/8/9): PLJUMP / BARPIN / NOWPLAY ---
// renderPlaylist's onSelect? param does not exist yet — cast through unknown so typecheck stays green while
// the runtime assertions go RED (authD3 cast precedent above). Exact BARPIN/NOWPLAY pins chosen for developer
// Step 11 (recorded in tester artifact): substrings 'player-bar', '"Previous"', '"Next"', 'Previous track',
// 'Next track', /queue\.prev\(\)/, /queue\.next\(\)/, 'now-playing', exact hint literal, and
// /\.textContent\s*=\s*\w+\.item\.name/ scoped to the dp:track handler slice before mountPlayer(.
type RenderPlaylistOnSelect = (container: HTMLElement, items: FileItem[], index: number, onSelect?: (index: number) => void) => void;

test("PLJUMP renderPlaylist onSelect: click AFTER >=2 items rendered invokes onSelect(index) exactly once per click (row1=>0, row2=>1), playlist never pre-filters the current row; omitted onSelect click is a harmless no-op", () => {
  const container = fresh();
  const seen: number[] = [];
  (renderPlaylist as unknown as RenderPlaylistOnSelect)(container, [T1, T2, T3], 0, (index: number): void => {
    seen.push(index);
  });
  const buttons = [...container.querySelectorAll("button")] as HTMLElement[];
  assert.equal(buttons.length, 3, ">=2 items rendered ⇒ 3 row buttons present (non-vacuous click surface)");
  buttons[0].click();
  assert.deepEqual(seen, [0], "click row 1 (the CURRENT row at index 0) ⇒ onSelect(0) exactly once — playlist never pre-filters");
  buttons[1].click();
  assert.deepEqual(seen, [0, 1], "click row 2 ⇒ onSelect(1) exactly once more");
  const bare = fresh();
  renderPlaylist(bare, [T1, T2], 0);
  const bareButtons = [...bare.querySelectorAll("button")] as HTMLElement[];
  assert.doesNotThrow(() => bareButtons[0].click(), "omitted onSelect ⇒ row click is a harmless no-op (existing inert-button behavior pin)");
  assert.equal(bareButtons.length, 2, "no-onSelect render still shows both rows after the inert click");
});

test("BARPIN player-bar source pins in src/main.ts: 'player-bar', Previous/Next button text + aria-labels, queue.prev()/queue.next() wiring", () => {
  const main = readMain();
  assert.ok(main.includes("player-bar"), "PIN: a div with className exactly 'player-bar' is created in src/main.ts (RED today: absent)");
  assert.match(main, /"Previous"/, "PIN: Previous button textContent is exactly 'Previous'");
  assert.match(main, /"Next"/, "PIN: Next button textContent is exactly 'Next'");
  assert.ok(main.includes("Previous track"), "PIN: Previous button aria-label is exactly 'Previous track'");
  assert.ok(main.includes("Next track"), "PIN: Next button aria-label is exactly 'Next track'");
  assert.match(main, /queue\.prev\(\)/, "PIN: bar Previous click wires to queue.prev()");
  assert.match(main, /queue\.next\(\)/, "PIN: bar Next click wires to queue.next()");
});

test("NOWPLAY now-playing source pins: 'now-playing' element, textContent=item.name inside the dp:track handler before mount, shortcut-hint exact text", () => {
  const main = readMain();
  assert.ok(main.includes("now-playing"), "PIN: a div with className exactly 'now-playing' is created in src/main.ts (RED today: absent)");
  assert.ok(main.includes("Press n for next track and p for previous track"), "PIN: shortcut hint textContent is exactly 'Press n for next track and p for previous track'");
  const handlerStart = main.indexOf('"dp:track"');
  assert.ok(handlerStart >= 0, "src/main.ts registers a dp:track handler (slice anchor present)");
  const bindIdx = main.indexOf("bindKeys(", handlerStart);
  const slice = main.slice(handlerStart, bindIdx > handlerStart ? bindIdx : handlerStart + 1200);
  const m = /\.textContent\s*=\s*\w+\.item\.name/.exec(slice);
  assert.ok(m !== null, "PIN: inside the dp:track handler slice, now-playing updates via textContent = <x>.item.name on every track");
  const mountIdx = slice.indexOf("mountPlayer(");
  assert.ok(mountIdx === -1 || (m as RegExpExecArray).index < mountIdx, "PIN: the now-playing textContent update sits BEFORE the mountPlayer( branch in the handler (updates even if mount then fails)");
});

// --- UI17 fix-round RED (fix_round 1/3, ui-ux Step 17 UI17-03): BARSTATE ---
// Actual dp:track handler in src/main.ts (read this run): `window.addEventListener("dp:track", (ev) => {
// const d = (ev as CustomEvent<{ item: FileItem; index: number }>).detail; ...})` — detail var IS `d`,
// so the bound regexes below use `d` verbatim (no adaptation needed). Element vars are prevBtn/nextBtn
// (Step 11). BOUND PINS for developer, verbatim:
//   initial:  /prevBtn\.disabled\s*=\s*true/  and  /nextBtn\.disabled\s*=\s*true/  (at button creation, src/main.ts)
//   handler:  /prevBtn\.disabled\s*=\s*d\.index\s*<=\s*0/
//             /nextBtn\.disabled\s*=\s*d\.index\s*>=\s*queue\.length/  (inside the dp:track handler slice)
// NOTE on the nextBtn regex: it matches the PREFIX of the semantically correct form
// `d.index >= queue.length - 1` (last index) as well as bare `>= queue.length`; developer should write
// `- 1` — the regex deliberately does not forbid the suffix. Consumes the QLEN getter pinned in
// tests/ui.test.ts. RED today: src/main.ts contains ZERO prevBtn.disabled/nextBtn.disabled assignments
// (grep-verified this run; the only `.disabled` reads are signInHandle.button.disabled).
test("UI17 BARSTATE Prev/Next disabled state: prevBtn.disabled=true + nextBtn.disabled=true initially, handler drives prevBtn.disabled=d.index<=0 and nextBtn.disabled=d.index>=queue.length", () => {
  const main = readMain();
  assert.match(main, /prevBtn\.disabled\s*=\s*true/, "PIN: prevBtn starts disabled at creation (prevBtn.disabled = true) — RED today: prevBtn created enabled-but-inert");
  assert.match(main, /nextBtn\.disabled\s*=\s*true/, "PIN: nextBtn starts disabled at creation (nextBtn.disabled = true) — RED today: nextBtn created enabled-but-inert");
  const handlerStart = main.indexOf('"dp:track"');
  assert.ok(handlerStart >= 0, "src/main.ts registers a dp:track handler (slice anchor present)");
  const bindIdx = main.indexOf("bindKeys(", handlerStart);
  const slice = main.slice(handlerStart, bindIdx > handlerStart ? bindIdx : handlerStart + 1200);
  assert.match(slice, /prevBtn\.disabled\s*=\s*d\.index\s*<=\s*0/, "PIN: inside the dp:track handler slice, prevBtn.disabled = d.index <= 0 (disabled at first track / clamp start)");
  assert.match(slice, /nextBtn\.disabled\s*=\s*d\.index\s*>=\s*queue\.length/, "PIN: inside the dp:track handler slice, nextBtn.disabled = d.index >= queue.length (prefix of the correct queue.length - 1 form; disabled at last track / clamp end)");
});

// --- A11Y-18 focus fix RED (fix_round 1/3, a11y Step18 A11Y-18-01/02) ---
// Actuals read this run from src/main.ts: panel var = `panel`, now-playing var = `nowPlaying`, bar vars =
// `prevBtn`/`nextBtn`, dp:track detail var = `d` (`const d = (ev as CustomEvent<...>).detail`).
// BOUND FORMS for developer, verbatim — ONE concrete panel-restore form chosen (querySelectorAll, not children):
//   creation:  /nowPlaying\.tabIndex\s*=\s*-1/
//   handler slice ("dp:track" .. bindKeys():
//     /panel\.contains\(document\.activeElement\)/ captured BEFORE renderPlaylist( in the slice
//     /panel\.querySelectorAll\(["']button["']\)\[d\.index\][^\n;]*\.focus\(\)/ after render (e.g. `panel.querySelectorAll("button")[d.index]?.focus()`)
//     /document\.activeElement === prevBtn/
//     /document\.activeElement === nextBtn/
//     /nowPlaying\.focus\(\)/
// RED today: src/main.ts has ZERO nowPlaying.tabIndex / .contains(document.activeElement) / querySelectorAll / .focus() /
// document.activeElement comparisons (grep-verified this run) — every pin below fails for the expected assertion.
test("A11Y-18 FOCUSPIN focus restoration: nowPlaying.tabIndex=-1, panel.contains capture + querySelectorAll(button)[d.index].focus() restore, activeElement===prevBtn/nextBtn + nowPlaying.focus() in dp:track handler", () => {
  const main = readMain();
  assert.match(main, /nowPlaying\.tabIndex\s*=\s*-1/, "PIN: nowPlaying.tabIndex = -1 at creation (programmatically focusable landing spot) — RED today: absent");
  const handlerStart = main.indexOf('"dp:track"');
  assert.ok(handlerStart >= 0, "src/main.ts registers a dp:track handler (slice anchor present)");
  const bindIdx = main.indexOf("bindKeys(", handlerStart);
  const slice = main.slice(handlerStart, bindIdx > handlerStart ? bindIdx : handlerStart + 1200);
  const containsIdx = slice.search(/panel\.contains\(document\.activeElement\)/);
  assert.ok(containsIdx >= 0, "PIN: handler captures panel.contains(document.activeElement) — RED today: absent");
  const renderIdx = slice.indexOf("renderPlaylist(");
  assert.ok(renderIdx >= 0 && containsIdx < renderIdx, "PIN: the panel.contains capture sits BEFORE renderPlaylist( in the handler slice (capture-before-render: the focused row is destroyed by the re-render)");
  assert.match(slice, /panel\.querySelectorAll\(["']button["']\)\[d\.index\][^\n;]*\.focus\(\)/, "PIN: post-render focused-row restoration ends .focus() on panel.querySelectorAll('button')[d.index] (chosen concrete form) — RED today: absent");
  assert.match(slice, /document\.activeElement === prevBtn/, "PIN: handler checks document.activeElement === prevBtn (self-disable guard) — RED today: absent");
  assert.match(slice, /document\.activeElement === nextBtn/, "PIN: handler checks document.activeElement === nextBtn (self-disable guard) — RED today: absent");
  assert.match(slice, /nowPlaying\.focus\(\)/, "PIN: handler moves focus via nowPlaying.focus() when a focused bar button self-disables — RED today: absent");
});
