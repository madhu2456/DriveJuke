// T9 RED reproduction tests (code_fix, §1.6 red-green): authored BEFORE src/playbackState.ts exists — the static
// import of '../src/playbackState.ts' below must fail (TS2307 / ERR_MODULE_NOT_FOUND) = the red proof. Plan-pinned
// symbols (DP-PLAN-v4 T9, plan lines 402 + 407-410):
//   KeyValueStore{get(k):string|null, set(k,v):void} · attachPlaybackState(handle:PlayerHandle, store:KeyValueStore,
//   keyFor:()=>string, win:WindowLike):void · PlayerHandle imported from src/player.ts (T8 — exists during T9).
// Test-authored seams & pinned interpretations — ORCHESTRATOR RULINGS RECORDED: F1 = interpretation X (ratified,
//   below) · F2 = hybrid src derivation → PIN A (test 10) · F7 = MANDATORY src/player.ts delta → PIN B (test 11) ·
//   F4/F5/F6/F8 = accepted exactly as pinned below (Date.now-only clock, t=0 leading write, >=5000 boundary,
//   dirty-gated pagehide no-spurious, no localStorage export in T9 — T10 composition root owns the adapter;
//   realm split as probed).
//   WindowLike — CHOICE (a): EXPORTED from src/playbackState.ts; this file's `import type` pins that export. Minimal
//     surface pinned by usage: addEventListener/removeEventListener/dispatchEvent only; tests pass a node
//     EventTarget fake cast to WindowLike (the same window seam tests/ui.test.ts installs for queue's dp:track).
//   'pick handler' (plan phrase appears ONLY in the T9 title and line 408 — no definition in any v2/v3/v4 draft) —
//     INTERPRETATION X: the media-pick listener = the concrete `dp:track` → handle.switchSource(next.src) contract
//     of line 407 (B-06(c)); pinned by tests 1-2. No other 'pick' behavior invented; RULED — F1 RATIFIED by the
//     orchestrator as interpretation X: no extra test needed beyond tests 1-2.
//   F2 RULED — hybrid src resolution, pinned by test 10 (Pin A): dp:track with a non-empty string item.src ⇒
//     handle.switchSource(item.src) (tests 1-2 keep this primary branch green — both fixtures carry a non-empty
//     literal src: fixture B line 72 + the two inline items in test 2); ELSE ⇒ handle.switchSource("/api/files/" +
//     encodeURIComponent(item.id)) — same-origin proxy only (T7 dispatches a plain FileItem with NO src; encoding
//     matches src/api.ts discipline; a slash+space id makes the encoding assertion falsifiable).
//   keyFor()/store reads are CALL-TIME (never cached at attach): observable pin = after dp:track every subsequent
//     write lands under the CURRENT keyFor() value, and each loadedmetadata reads the CURRENT key (tests 1, 8).
//   Throttle = leading-edge, event-driven, SYNCHRONOUS at dispatch: first timeupdate always writes (t=0); a later
//     timeupdate write is accepted iff ≥5000 ms elapsed (boundary: event AT t=5000 ⇒ second write). Fake timers =
//     node:test MockTimers `apis:['Date']` ONLY — Node 22.23 rejects 'performance' (probed), so the implementation
//     must read Date.now, and post-dispatch assertions pin that no setTimeout scheduling produces the write.
//   pagehide flush = forced write that BYPASSES the <5 s throttle, DIRTy-GATED (STATE INTERPRETATION: with no
//     pending change a second pagehide writes nothing — the plan only mandates the forced-write half; see test 4).
//   'seek() calls' (line 409) = writes to HTMLMediaElement.currentTime (the real API — no seek() method exists on
//     HTMLMediaElement); spied via instance defineProperty accessor whose setter records ONLY impl-originated
//     writes (test-side currentTime assignments toggle a recording flag off around the assignment).
//   Realms (probed): window events dispatch with NODE Event/CustomEvent on a node EventTarget — linkedom's window
//     cannot carry a node CustomEvent (queue.ts/tests/ui.test.ts mechanism); media events dispatch with linkedom's
//     Event on the video (tests/player.test.ts fire() pattern).
//   Store = interface consumption + in-memory test impl ONLY: line 402 pins KeyValueStore + attachPlaybackState
//     alone, so no unpinned localStorage* export is invented here; line 410's "(localStorage impl …)" is
//     impl-side and lands at T10/composition-root. Test 9 proves zero direct globalThis.localStorage use.
//   src/player.ts (co-owned by T9 — plan line 411: "this task edits T8-owned src/player.ts"): F7 RULED the delta
//     MANDATORY, not optional — destroy-listener cleanup (ui-ux T8 gate finding 2, spec-verified): store the
//     error/ended handlers at mount and removeEventListener BOTH on handle.destroy() BEFORE the plyr/stub
//     player.destroy() + video removal. Rationale: real plyr destroy() blanks src → fires 'error' → the committed
//     player.ts still holds its listener → spurious onError("MEDIA_ERR_SRC_NOT_SUPPORTED") AFTER destroy.
//   PIN B (test 11) reds the COMMITTED src/player.ts (T9 co-owned delta per plan line 411 + ui-ux T8 finding 2);
//     it must pass only after the T9 green edit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Event as DomEvent, parseHTML } from "linkedom";
import { mountPlayer, type PlayerHandle } from "../src/player.ts";
import { attachPlaybackState, type KeyValueStore, type WindowLike } from "../src/playbackState.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
type TrackItem = { id: string; name: string; src: string; mimeType?: string };
type TrackDetail = { item: TrackItem; index: number };
type SetRec = { k: string; v: string };
type MemStore = KeyValueStore & { map: Map<string, string>; sets: SetRec[]; gets: string[] };

let store: MemStore;
let currentKey: string;
const keyFor = (): string => currentKey;
let win: WindowLike;
let video: HTMLVideoElement;
let handle: PlayerHandle;
let switches: string[];
let destroys: number;
let ct: number; // current currentTime behind the spy accessor
let seeks: unknown[]; // impl-originated currentTime writes (values; deepStrictEqual pins number-vs-string)
let recording: boolean;

function memStore(): MemStore {
  const map = new Map<string, string>(), sets: SetRec[] = [], gets: string[] = [];
  return {
    map, sets, gets,
    get(k: string): string | null { gets.push(k); return map.has(k) ? (map.get(k) as string) : null; },
    set(k: string, v: string): void { sets.push({ k, v }); map.set(k, v); },
  };
}
function setCT(v: number): void { recording = false; try { video.currentTime = v; } finally { recording = true; } }
function fireMedia(type: string): void { video.dispatchEvent(new DomEvent(type) as unknown as Event); }
function fireWin(type: string, detail?: TrackDetail): void {
  win.dispatchEvent(detail === undefined ? new Event(type) : new CustomEvent(type, { detail }));
}
const B: TrackDetail = { item: { id: "vid-b", name: "b.mp4", src: "/api/files/vid-b" }, index: 1 };

beforeEach(() => {
  store = memStore();
  currentKey = "file:A"; // resume cache is file-id-keyed (N-09 / §1.15 — TTL N/A, no invalidation)
  win = new EventTarget() as unknown as WindowLike;
  switches = [];
  destroys = 0;
  ct = 0;
  seeks = [];
  recording = true;
  video = parseHTML("<video></video>").document.querySelector("video") as HTMLVideoElement;
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get(): number { return ct; },
    set(v: unknown): void { if (recording) seeks.push(v); ct = v as number; },
  });
  handle = { el: video, switchSource(src: string): void { switches.push(src); }, destroy(): void { destroys += 1; } };
});

test("plan 407 B-06(c) + 'pick handler' (interpretation X): dp:track calls handle.switchSource(next.src) EXACTLY once, then persistence keys RESET — the throttled write after the switch lands under the NEW keyFor() value and track-A's key is never written again", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  attachPlaybackState(handle, store, keyFor, win);
  assert.equal(store.sets.length, 0, "attach performs ZERO store writes");
  setCT(10);
  fireMedia("timeupdate");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "10" }], "initial write lands under track-A's key (keyFor read at call time)");
  currentKey = "file:B"; // queue state is already advanced when the event fires (queue.emitTrack reads updated state)
  fireWin("dp:track", B);
  assert.deepEqual(switches, [B.item.src], "pick handler → handle.switchSource with the next item's src (plan line 407), exactly once");
  t.mock.timers.setTime(1000);
  setCT(20);
  fireMedia("timeupdate");
  assert.equal(store.sets.length, 1, "post-switch write WITHHELD inside the 5 s window (throttle still governed)");
  t.mock.timers.setTime(5000);
  setCT(30);
  fireMedia("timeupdate");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "10" }, { k: "file:B", v: "30" }], "throttled write after the switch lands under the NEW keyFor() value — call-time key, never cached at attach");
  assert.equal(store.sets.filter((s: SetRec) => s.k === "file:A").length, 1, "track-A's key written EXACTLY once — persistence keys reset, zero cross-track leak");
  assert.deepEqual(seeks, [], "timeupdate persists only — it never writes currentTime (seek stays loadedmetadata-gated)");
});

test("plan 407 B-06(c) integration through the REAL mountPlayer (stub createPlayer, no plyr): dp:track swaps the video.src ATTRIBUTE in place — still exactly one <video>, the underlying player is never destroyed", () => {
  const box = parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement;
  const real: PlayerHandle = mountPlayer(box, { src: "/media/a.mp4", title: "a.mp4" }, {
    onEnded(): void { /* not under test */ },
    onError(_code: string): void { /* not under test */ },
    createPlayer: () => ({ destroy(): void { destroys += 1; } }),
  });
  attachPlaybackState(real, store, keyFor, win);
  fireWin("dp:track", B);
  assert.equal(real.el.getAttribute("src"), B.item.src, "video.src ATTRIBUTE actually swapped by the REAL handle.switchSource");
  assert.equal(box.querySelectorAll("video").length, 1, "still exactly ONE <video> — in-place rewrite, no remount");
  fireWin("dp:track", { item: { id: "vid-c", name: "c.mp4", src: "/api/files/vid-c" }, index: 2 });
  assert.equal(real.el.getAttribute("src"), "/api/files/vid-c", "a second pick swaps again — the dp:track listener stays bound");
  assert.equal(destroys, 0, "underlying player never destroyed across track switches");
});

test("plan 408 throttled timeupdate (fake-timer, apis:['Date']): EXACTLY ≤1 store write per 5 s — write at t=0, events over t=0..4999 ⇒ zero further writes, the event AT t=5000 ⇒ the second write, each value = stringified currentTime captured at its accepted write", (t) => {
  t.mock.timers.enable({ apis: ["Date"] }); // mocked clock starts at 0; performance is NOT mockable on Node 22.23 → impl must use Date.now
  attachPlaybackState(handle, store, keyFor, win);
  setCT(1.25);
  fireMedia("timeupdate");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "1.25" }], "the FIRST timeupdate writes immediately (leading edge at t=0)");
  for (let ms = 250; ms < 5000; ms += 250) { t.mock.timers.setTime(ms); setCT(ms / 1000); fireMedia("timeupdate"); }
  t.mock.timers.setTime(4999);
  setCT(4.999);
  fireMedia("timeupdate");
  assert.equal(store.sets.length, 1, "21 timeupdates across t=0..4999 ⇒ still EXACTLY one write — ≤1 per 5 s window, strictly withheld before 5000 ms");
  t.mock.timers.setTime(5000);
  setCT(6.75);
  fireMedia("timeupdate");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "1.25" }, { k: "file:A", v: "6.75" }], "the event AT t=5000 ms ⇒ the second write (≥5000 boundary), value = stringified currentTime at the accepted write, synchronously with dispatch");
  assert.ok(store.sets.every((s: SetRec) => s.k === "file:A"), "single-track run writes only under the current key");
});

test("plan 408 pagehide flush (forced-write): a WITHHELD timeupdate write is FORCED out synchronously by pagehide (bypasses the <5 s throttle); pagehide with NO pending change writes nothing (dirty-gated flush — stated interpretation)", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  attachPlaybackState(handle, store, keyFor, win);
  setCT(10);
  fireMedia("timeupdate");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "10" }], "baseline accepted write at t=0");
  t.mock.timers.setTime(1000);
  setCT(11);
  fireMedia("timeupdate");
  assert.equal(store.sets.length, 1, "write WITHHELD — only 1000 ms since the last one (≤5 s window still open)");
  fireWin("pagehide");
  assert.deepEqual(store.sets, [{ k: "file:A", v: "10" }, { k: "file:A", v: "11" }], "pagehide FORCES the withheld write immediately — throttle bypassed (the ≤1-per-5-s rule governs timeupdate only)");
  fireWin("pagehide");
  assert.equal(store.sets.length, 2, "pagehide with NO pending change ⇒ no spurious write (flush is dirty-gated — interpretation pinned in the red handoff)");
});

test("plan 408 seek guard: with a stored resume value, ZERO currentTime writes between attach and loadedmetadata — timeupdate and pagehide flows never seek; attach itself writes nothing to the store", () => {
  store.map.set("file:A", "42.5"); // seed bypasses the spy: setup is not an impl write (line 182 counts impl-originated sets only)
  attachPlaybackState(handle, store, keyFor, win);
  assert.equal(store.sets.length, 0, "attach performs ZERO store.set (resume reads may not mutate)");
  setCT(5);
  fireMedia("timeupdate");
  setCT(6);
  fireMedia("timeupdate");
  fireWin("pagehide");
  assert.ok(store.sets.length >= 1, "timeupdate listeners are live pre-metadata (non-vacuity guard: events actually reached the implementation)");
  assert.deepEqual(seeks, [], "ZERO currentTime writes before loadedmetadata — even while timeupdates persist and pagehide flushes");
});

test("plan 409 N-09 resume on loadedmetadata: stored '42.5' under keyFor() ⇒ EXACTLY ONE currentTime write carrying the value parsed to NUMBER (string→number); nothing applies at attach", () => {
  store.set("file:A", "42.5");
  attachPlaybackState(handle, store, keyFor, win);
  assert.deepEqual(seeks, [], "nothing applies at attach time");
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [42.5], "exactly one seek with the stored value parsed to NUMBER 42.5 — deepStrictEqual rejects the string '42.5'");
  assert.equal(seeks.length, 1, "EXACTLY ONE currentTime write per loadedmetadata — no duplicate application");
});

test("plan 409 N-09 negative + falsy boundary: NO stored value under keyFor() ⇒ ZERO seeks after loadedmetadata; a stored '0' parses to NUMBER 0 and IS applied", () => {
  attachPlaybackState(handle, store, keyFor, win); // empty store under file:A
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [], "absent resume value ⇒ ZERO seeks after loadedmetadata (never a default seek to 0)");
  store.set("file:A", "0");
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [0], "boundary: stored '0' parses to NUMBER 0 and IS applied — truthiness bugs caught (also proves the loadedmetadata listener exists: non-vacuity)");
  assert.equal(seeks.length, 1, "exactly one write in the seeded phase");
});

test("plan 409 N-09 cross-track resume leak: track A seeded '42.5'; dp:track → unseeded B ⇒ B's loadedmetadata seeks NOTHING (A's value never leaks); seeding B ⇒ next loadedmetadata seeks B's own value only", () => {
  store.set("file:A", "42.5");
  attachPlaybackState(handle, store, keyFor, win);
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [42.5], "track A resumes correctly (pre-switch baseline)");
  currentKey = "file:B"; // file-id-keyed cache: the CURRENT file id decides every read (call-time keyFor)
  fireWin("dp:track", B);
  assert.deepEqual(switches, [B.item.src], "state actually moved to track B");
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [42.5], "B unseeded ⇒ NO new seek — A's resume value NEVER applies to B (zero cross-track leak)");
  store.set("file:B", "7");
  fireMedia("loadedmetadata");
  assert.deepEqual(seeks, [42.5, 7], "once B is seeded its OWN value seeks — resume lookup happens per loadedmetadata (call-time), never cached at attach");
});

test("plan 410 Store = the KeyValueStore PARAM only: full lifecycle against the in-memory impl with a THROWING globalThis.localStorage sentinel armed ⇒ zero global access; src/playbackState.ts carries zero 'localStorage' tokens", () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage"); // ABSENT on Node 22.23 (probed)
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get(): never { throw new Error("attachPlaybackState must not touch globalThis localStorage — persistence flows only through the KeyValueStore param (localStorage impl = T10 composition root)"); },
  });
  try {
    store.map.set("file:A", "42.5"); // seed bypasses the spy: setup is not an impl write (line 241 counts impl-originated sets only)
    attachPlaybackState(handle, store, keyFor, win);
    setCT(3);
    fireMedia("timeupdate");
    fireMedia("loadedmetadata");
    fireWin("pagehide");
    fireWin("dp:track", B);
    assert.deepEqual(seeks, [42.5], "resume applied through the store param while the global sentinel was armed (any global touch throws and fails this test)");
    assert.deepEqual(store.sets, [{ k: "file:A", v: "3" }], "throttled write landed in the IN-MEMORY KeyValueStore impl (pagehide stayed quiet: no pending change)");
    assert.deepEqual(switches, [B.item.src], "track switch also completed without touching the global");
  } finally {
    if (desc) Object.defineProperty(globalThis, "localStorage", desc);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  const text = readFileSync(join(ROOT, "src", "playbackState.ts"), "utf8");
  assert.doesNotMatch(text, /localStorage/, "static: zero 'localStorage' tokens in src/playbackState.ts — if a localStorage impl ever lands here, update this assertion only with an orchestrator ruling (line 402 pins KeyValueStore + attachPlaybackState alone)");
});

// ── PIN A (orchestrator red addendum, F2 RULED): hybrid src derivation for src-less items (production T7 path, DoD 407) ──
test("Pin A — F2 RULED hybrid src resolution (plan 407 / DoD 407): dp:track whose detail item has NO src field ⇒ handle.switchSource called EXACTLY once with '/api/files/' + encodeURIComponent(item.id) — derivation AND encoding pinned together by a slash+space id", () => {
  attachPlaybackState(handle, store, keyFor, win); // stub handle spy from beforeEach (el/switchSource/destroy)
  fireWin("dp:track", { item: { id: "file/1 abc", name: "x.mp4", mimeType: "video/mp4" }, index: 0 } as unknown as TrackDetail);
  assert.equal(switches.length, 1, "EXACTLY one switchSource call for the src-less pick (complements — never replaces — test 1's literal item.src pin)");
  assert.deepEqual(switches, ["/api/files/file%2F1%20abc"], "'file/1 abc' ⇒ '/'→%2F AND ' '→%20 percent-encoded: derived same-origin proxy path + encoding pinned simultaneously (src/api.ts discipline)");
  assert.notEqual(switches[0], "/api/files/file/1 abc", "raw id must NEVER leak unencoded — falsifiable negative for the encoding half of the derivation");
});

// ── PIN B (orchestrator red addendum, F7 MANDATORY): destroy-listener cleanup reds COMMITTED src/player.ts (T9 co-owned delta per plan line 411 + ui-ux T8 finding 2) ──
test("Pin B — F7 MANDATORY src/player.ts delta (plan 411 T9 co-owned + ui-ux T8 finding 2): handle.destroy() removes the error/ended listeners BEFORE player.destroy()/video removal — post-destroy 'error' (plyr blanks src on destroy) must NOT surface onError, nor 'ended' surface onEnded (RED against committed player.ts)", () => {
  const box = parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement;
  const errs: string[] = [];
  let ends = 0;
  const h = mountPlayer(box, { src: "/media/a.mp4", title: "a.mp4" }, {
    onError(code: string): void { errs.push(code); },
    onEnded(): void { ends += 1; },
    createPlayer: () => ({ destroy(): void { destroys += 1; } }), // stub plyr — hermetic, no real Plyr
  });
  const detached = h.el;
  const mounted = errs.length; // mount-time codec-consult baseline (0 today: default linkedom video has no canPlayType)
  detached.dispatchEvent(new DomEvent("error") as unknown as Event);
  assert.equal(errs.length, mounted + 1, "PRE-destroy 'error' reaches onError — listener live (non-vacuity guard: this dispatch is not a no-op)");
  h.destroy();
  assert.equal(destroys, 1, "underlying player destroyed exactly once");
  assert.equal(box.querySelectorAll("video").length, 0, "video REMOVED from container — the dispatches below target the DETACHED element reference kept above");
  detached.dispatchEvent(new DomEvent("error") as unknown as Event);
  assert.equal(errs.length, mounted + 1, "POST-destroy 'error' ⇒ onError NOT called again — listener removed at destroy (committed player.ts FAILS HERE: spurious MEDIA_ERR_SRC_NOT_SUPPORTED after destroy)");
  detached.dispatchEvent(new DomEvent("ended") as unknown as Event);
  assert.equal(ends, 0, "POST-destroy 'ended' ⇒ onEnded NOT called — ended listener also removed at destroy");
});
