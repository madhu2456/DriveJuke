// T7 RED reproduction tests (code_fix, §1.6 red-green): authored BEFORE src/api.ts, src/ui.ts, src/queue.ts exist —
// the three static module imports below must fail (TS2307 / ERR_MODULE_NOT_FOUND) = the red proof. No auth/401 flow
// tests here (T7 scope = list + queue only; sign-in prompting is T10).
// Plan-pinned symbols (DP-PLAN-v4 T7 Symbol Signatures):
//   src/api.ts  — listFolder(folderId?: string, opts?: {q?: string; pageSize?: number}): Promise<ListResponse>
//   src/ui.ts   — renderList(container: HTMLElement, items: FileItem[]): void
//   src/queue.ts— export const queue { enqueue(item)…, next/prev (clamp), emits window "dp:track" detail {item,index} }
// Test-authored seams REQUIRED by the DoD (documented for green — not plan-pinned names):
//   src/ui.ts   — mountBrowse(container: HTMLElement): void — initial load calls listFolder() with NO folderId
//                   (C-02 whole-library), flat <nav> breadcrumb (root = FIRST control, always reachable), folder rows
//                   expose <button>/<a> controls (one-level navigation, N-10), the search <input> drives opts.q via
//                   bubbling "input" events (reads input.value at dispatch time).
//   src/queue.ts— queue.clear() (per-test isolation) and queue.index (-1 when empty); queue reads globalThis.window
//                   at DISPATCH time (tests install a global EventTarget in beforeEach before every dispatch).
//   fetch seam  — src/api.ts calls globalThis.fetch (stubbed save/restore below; 200 {files:[…]} JSON).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Event as DomEvent, parseHTML } from "linkedom";
import { listFolder, type FileItem, type ListResponse } from "../src/api.ts";
import { mountBrowse, renderList } from "../src/ui.ts";
import { queue } from "../src/queue.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FOLDER_MIME = "application/vnd.google-apps.folder";
const FA: FileItem = { id: "fld-aaaaa", name: "Album A", mimeType: FOLDER_MIME };
const FB: FileItem = { id: "fld-bbbbb", name: "Album B", mimeType: FOLDER_MIME };
const V1: FileItem = { id: "vid-00001", name: "one.mp4", mimeType: "video/mp4", size: "1" };
const V2: FileItem = { id: "vid-00002", name: "two.mp4", mimeType: "video/mp4", size: "2" };
const V3: FileItem = { id: "vid-00003", name: "three.mp4", mimeType: "video/mp4", size: "3" };
const FOLDERS: Record<string, FileItem[]> = {
  "/api/files": [FA, V1],
  "/api/folders/fld-aaaaa/files": [FB, V2],
  "/api/folders/fld-bbbbb/files": [V3],
};
type Call = { url: URL };
const calls: Call[] = [];
let handler: (u: URL) => unknown = () => ({ files: [] });
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw, "http://localhost:3000");
    calls.push({ url });
    return new Response(JSON.stringify(handler(url)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => {
  (globalThis as unknown as { window: EventTarget }).window = new EventTarget(); // dp:track seam: fresh listeners per test
  queue.clear();
  calls.length = 0;
  handler = () => ({ files: [] });
});
function serveMap(): void { handler = (u) => ({ files: FOLDERS[u.pathname] ?? [] }); }
async function until(cond: () => boolean, what: string): Promise<void> { // deterministic condition polling (never fixed sleeps)
  const end = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
let container: HTMLElement;
function fresh(): void { container = parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement; }
function mount(): void { fresh(); mountBrowse(container); }
function accessibleName(el: Element): string {
  const byLabel = el.getAttribute("aria-label");
  if (byLabel && byLabel.trim()) return byLabel.trim();
  const byIds = el.getAttribute("aria-labelledby");
  if (byIds) return byIds.split(/\s+/).map((id) => el.ownerDocument?.getElementById(id)?.textContent ?? "").join(" ").trim();
  const id = el.getAttribute("id");
  if (id) { const lbl = el.ownerDocument?.querySelector(`label[for="${id}"]`); if (lbl?.textContent?.trim()) return lbl.textContent.trim(); }
  return (el.textContent ?? "").trim();
}
function navButtons(): HTMLElement[] { const nav = container.querySelector("nav"); return nav ? ([...nav.querySelectorAll("button, a")] as HTMLElement[]) : []; }
function pick(sel: string, name: string): HTMLElement {
  const el = [...container.querySelectorAll(sel)].find((n) => accessibleName(n).includes(name));
  if (!el) throw new Error(`no control matching "${name}" under ${sel}`);
  return el as HTMLElement;
}
function typeSearch(q: string): void {
  const input = container.querySelector("input");
  if (!input) throw new Error("no search input rendered");
  (input as HTMLInputElement).value = q;
  input.dispatchEvent(new DomEvent("input", { bubbles: true }) as unknown as Event); // pin: mountBrowse listens for bubbling "input"
}
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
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

test("H-02 repo-wide sink gate: grep -rnE 'innerHTML|outerHTML|insertAdjacentHTML|document.write' over ALL of src/ (recursively) finds ZERO — binds every current and future src file", () => {
  const files = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length >= 1 && files.includes(join(ROOT, "src", "main.ts")), "gate walks the whole src/ tree (main.ts present today)");
  const hits = files.filter((f) => { const text = readSrcWalked(f); return text !== null && /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text); });
  assert.deepEqual(hits, [], "no unsafe DOM sink anywhere under src/");
});

test("H-02 DOM half: the three hostile names render through renderList as INERT text only — zero created script/img/svg elements, verbatim textContent round-trip, nothing executed", () => {
  fresh();
  const payloads = ['<img src=x onerror=alert(1)>', '<script>window.pwned=1</script>', '"><svg onload=alert(1)>'];
  renderList(container, payloads.map((name, i) => ({ id: `evil-${i}`, name, mimeType: "video/mp4" }) as FileItem));
  assert.equal(container.querySelectorAll("script, img, svg").length, 0, "hostile markup never materialises as elements (textContent/setAttribute only)");
  for (const p of payloads) assert.ok(container.textContent?.includes(p), `payload round-trips VERBATIM as inert text: ${p}`);
  assert.equal((globalThis as { pwned?: unknown }).pwned, undefined, "no window.pwned side-effect — zero script elements exist, nothing executed");
});

test("C-02 listFolder symbol contract: no-arg ⇒ EXACT /api/files (zero folderId), with id ⇒ EXACT /api/folders/{id}/files, opts.q ⇒ q; 3 calls ⇒ 3 fetches (R2: no memo at the api seam)", async () => {
  serveMap();
  const r: ListResponse = await listFolder();
  assert.equal(calls[0].url.pathname, "/api/files", "root/whole-library call path is EXACTLY /api/files");
  assert.ok(!calls[0].url.searchParams.has("folderId"), "listFolder() sends NO folderId segment or param (C-02)");
  assert.deepEqual(r.files.map((f: FileItem) => f.id), ["fld-aaaaa", "vid-00001"], "ListResponse.files passthrough shape");
  await listFolder("fld-aaaaa", { q: "clip" });
  assert.equal(calls[1].url.pathname, "/api/folders/fld-aaaaa/files", "folder call path is EXACTLY /api/folders/{id}/files");
  assert.equal(calls[1].url.searchParams.get("q"), "clip", "opts.q drives the q param verbatim");
  await listFolder();
  assert.equal(calls.length, 3, "three listFolder calls ⇒ exactly three fetches — fresh request every call, no cross-call memo");
});

test("C-02 default view: mountBrowse initial load fetches EXACTLY GET /api/files with NO folderId (one fetch), and the flat breadcrumb exposes an accessible root control (root always reachable)", async () => {
  serveMap();
  mount();
  await until(() => calls.length >= 1 && container.querySelectorAll("li").length > 0, "initial root render");
  assert.equal(calls.length, 1, "initial view = exactly ONE fetch");
  assert.equal(calls[0].url.pathname, "/api/files", "root view URL is EXACTLY /api/files — never a /folders/ path");
  assert.ok(!calls[0].url.searchParams.has("folderId"), "initial/root view carries zero folderId path segment or param");
  const rootCtl = navButtons()[0];
  assert.ok(rootCtl && accessibleName(rootCtl).length > 0, "flat breadcrumb exists at root with a named root control");
});

test("one-level folder navigation + breadcrumb: folder control click ⇒ EXACT /api/folders/{id}/files (+1 fetch, folderId in PATH never query), current segment appears, first (root) segment click ⇒ back to EXACT /api/files", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1, "root load");
  pick("li button, li a", "Album A").click();
  await until(() => calls.length === 2 && (container.textContent ?? "").includes("two.mp4"), "folder A render");
  assert.equal(calls[1].url.pathname, "/api/folders/fld-aaaaa/files", "folder navigation URL EXACT");
  assert.ok(!calls[1].url.searchParams.has("folderId"), "folderId travels in the PATH segment, never as a query param");
  const segs = navButtons();
  assert.ok(segs.length >= 2 && segs.some((s) => accessibleName(s).includes("Album A")), "breadcrumb shows the current path segment beside root");
  segs[0].click(); // flat breadcrumb: first control = root, always reachable
  await until(() => calls.length === 3, "root navigation fetch");
  assert.equal(calls[2].url.pathname, "/api/files", "root segment click ⇒ whole-library /api/files again");
  assert.equal(calls.length, 3, "two navigations after mount ⇒ exactly +1 fetch each — one fetch per navigation");
});

test("search input drives q: root search ⇒ EXACT /api/files?q=… with NO folderId (whole-library per T4/M10), in-folder search ⇒ /api/folders/{id}/files?q=…; +1 fresh fetch per search (R2)", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1, "root load");
  typeSearch("clip");
  await until(() => calls.length === 2, "root search fetch");
  assert.equal(calls[1].url.pathname, "/api/files", "root search stays on the whole-library route");
  assert.equal(calls[1].url.searchParams.get("q"), "clip", "search input value ⇒ q param verbatim");
  assert.ok(!calls[1].url.searchParams.has("folderId"), "q WITHOUT folderId = whole-library search (T4 server semantics)");
  pick("li button, li a", "Album A").click();
  await until(() => calls.length === 3, "folder nav");
  typeSearch("be");
  await until(() => calls.length === 4, "folder search fetch");
  assert.equal(calls[3].url.pathname, "/api/folders/fld-aaaaa/files", "search inside a folder keeps the folder path");
  assert.equal(calls[3].url.searchParams.get("q"), "be", "second search drives q again");
  assert.equal(calls.length, 4, "nav+nav+search+search ⇒ exactly 4 fetches — +1 per interaction, zero memoization");
});

test("R2/§1.15 browser-side invalidation: A→B→A issues exactly one fresh fetch per step (deepEqual URL sequence) and the RETURN render consumes the CHANGED payload — zero cross-navigation memoization", async () => {
  let aVisits = 0;
  handler = (u) => {
    if (u.pathname === "/api/folders/fld-aaaaa/files") { aVisits++; return { files: aVisits === 1 ? [FB, V2] : [FB, V2, { id: "vid-fresh", name: "fresh-marker.mp4", mimeType: "video/mp4" } as FileItem] }; }
    return { files: FOLDERS[u.pathname] ?? [] };
  };
  mount();
  await until(() => calls.length === 1, "root");
  pick("li button, li a", "Album A").click();
  await until(() => calls.length === 2, "A");
  pick("li button, li a", "Album B").click();
  await until(() => calls.length === 3, "B");
  const back = navButtons().find((s) => accessibleName(s).includes("Album A"));
  assert.ok(back, "flat breadcrumb keeps the ancestor segment across root/A/B navigation");
  back.click();
  await until(() => calls.length === 4 && (container.textContent ?? "").includes("fresh-marker.mp4"), "B→A refetch consumed fresh payload");
  assert.deepEqual(calls.map((c) => c.url.pathname), ["/api/files", "/api/folders/fld-aaaaa/files", "/api/folders/fld-bbbbb/files", "/api/folders/fld-aaaaa/files"], "exact path sequence: A→B→A = fresh fetch each hop, +1 per navigation");
  assert.equal(calls.length, 4, "mount + 3 navigations = 4 total fetches — returning to A refetches instead of serving a memo");
});

test("N-10 flat global view: renderList of N items ⇒ exactly N rows at ONE level (no tree/recursion); a re-render replaces stale rows", () => {
  const items: FileItem[] = [FA, FB, V1, V2, V3];
  fresh();
  renderList(container, items);
  const rows = [...container.querySelectorAll("li")];
  assert.equal(rows.length, items.length, "exactly N direct rows for N items");
  assert.equal(container.querySelectorAll("li li").length, 0, "zero nested rows — single-level list, never a tree");
  assert.ok(rows.every((r) => r.parentElement === rows[0].parentElement), "all rows share ONE parent element (flat structure)");
  renderList(container, [V1]);
  assert.equal(container.querySelectorAll("li").length, 1, "second render replaces rows — no stale accumulation across navigations");
});

test("queue boundary clamps (no wraparound): enqueue selects each item, next() at LAST stays LAST, prev() at FIRST stays FIRST, dp:track never carries a wrapped index", () => {
  const a = { id: "q-a", name: "a.mp4", mimeType: "video/mp4" } as FileItem;
  const b = { id: "q-b", name: "b.mp4", mimeType: "video/mp4" } as FileItem;
  const c = { id: "q-c", name: "c.mp4", mimeType: "video/mp4" } as FileItem;
  const events: CustomEvent<{ item: FileItem; index: number }>[] = [];
  globalThis.window.addEventListener("dp:track", (e) => events.push(e as CustomEvent<{ item: FileItem; index: number }>));
  queue.enqueue(a); queue.enqueue(b); queue.enqueue(c);
  assert.equal(queue.index, 2, "enqueue = media selection: index lands on the selected (last enqueued) item");
  assert.equal(events.length, 3, "each selection dispatched dp:track");
  const atLast = events.length;
  queue.next();
  assert.equal(queue.index, 2, "next() at the LAST index CLAMPS — never wraps to 0");
  assert.ok(events.slice(atLast).every((e) => e.detail.index === 2), "no wrapped dp:track emitted at the last boundary");
  queue.prev(); queue.prev(); queue.prev();
  assert.equal(queue.index, 0, "three prev() steps land exactly on FIRST");
  const atFirst = events.length;
  queue.prev();
  assert.equal(queue.index, 0, "prev() at index 0 CLAMPS — never -1, never wraps to the last item");
  assert.ok(events.slice(atFirst).every((e) => e.detail.index === 0), "no wrong-index dp:track at the first boundary");
});

test("queue EMPTY safety: clear() ⇒ index sentinel -1; next()/prev() on an empty queue never throw and dispatch zero events (documented no-op)", () => {
  const events: Event[] = [];
  globalThis.window.addEventListener("dp:track", (e) => events.push(e));
  queue.clear();
  assert.equal(queue.index, -1, "empty queue reports index -1");
  assert.doesNotThrow(() => { queue.next(); queue.prev(); }, "empty-queue next/prev are safe no-ops (no throw)");
  assert.equal(events.length, 0, "empty-queue next/prev dispatch NO dp:track event");
});

test("B-06(c) dp:track contract (consumed by T9): selection dispatches window CustomEvent named EXACTLY 'dp:track' with detail {item, index} — exact keys, item identity, numeric index", () => {
  const item: FileItem = { id: "sel-0001", name: "sel.mp4", mimeType: "video/mp4", size: "9" };
  const seen: CustomEvent<{ item: FileItem; index: number }>[] = [];
  globalThis.window.addEventListener("dp:track", (e) => seen.push(e as CustomEvent<{ item: FileItem; index: number }>));
  queue.enqueue(item);
  assert.equal(seen.length, 1, "dp:track dispatched on media selection");
  const ev = seen[0];
  assert.equal(ev.type, "dp:track", "event name EXACT — the string T9 listens for");
  assert.deepEqual(Object.keys(ev.detail).sort(), ["index", "item"], "detail shape is exactly {item, index} — no extra/missing keys");
  assert.equal(ev.detail.item, item, "detail.item is the SAME object reference (identity, not a copy)");
  assert.equal(typeof ev.detail.index, "number", "detail.index is a number (and 0 for the first selection)");
});

test("A11y unit-halves: semantic <ul>/<li> rows + accessible names on the folder control, root breadcrumb control, and search input (the full audit is the bound a11y gate at green)", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1, "root render");
  assert.ok(container.querySelector("ul > li"), "rows render as semantic list elements (ul > li)");
  const folderCtl = pick("li button, li a", "Album A");
  assert.ok(accessibleName(folderCtl).length > 0, "folder navigation control carries an accessible NAME");
  const rootCtl = navButtons()[0];
  assert.ok(rootCtl && accessibleName(rootCtl).length > 0, "root breadcrumb control carries an accessible NAME");
  const input = container.querySelector("input");
  assert.ok(input && accessibleName(input).length > 0, "search input rendered with an accessible NAME (aria-label / label[for] / aria-labelledby)");
});

// --- Step 2 RED (plan 984f27ab, architect cabc31dd ACCEPTED item 3): QJUMP ---
// queue.jump does not exist yet — cast through unknown so typecheck stays green while runtime goes RED.
type JumpableQueue = { jump(index: number): void };
function jumpQueue(index: number): void {
  (queue as unknown as JumpableQueue).jump(index);
}

test("QJUMP jump(index): integer in-bounds non-current index MOVES current and emits exactly one dp:track with the jumped item", () => {
  assert.equal(typeof (queue as unknown as JumpableQueue).jump, "function", "queue.jump(index) exists (RED today: undefined — jump seam not yet implemented)");
  const events: CustomEvent<{ item: FileItem; index: number }>[] = [];
  globalThis.window.addEventListener("dp:track", (e) => events.push(e as CustomEvent<{ item: FileItem; index: number }>));
  queue.enqueue(V1); queue.enqueue(V2); queue.enqueue(V3);
  assert.equal(queue.index, 2, "baseline: three enqueues select the last item (index 2)");
  events.length = 0;
  jumpQueue(1);
  assert.equal(queue.index, 1, "jump(1) from index 2 MOVES current to 1");
  assert.equal(events.length, 1, "successful jump emits EXACTLY ONE dp:track");
  assert.equal(events[0].detail.item, V2, "dp:track detail.item is the jumped-to item (identity)");
  assert.equal(events[0].detail.index, 1, "dp:track detail.index is the jumped-to index");
  assert.deepEqual(Object.keys(events[0].detail).sort(), ["index", "item"], "jump dp:track detail shape is exactly {item, index}");
});

test("QJUMP jump no-ops: current / out-of-bounds / negative / NaN / non-integer / empty queue => ZERO events, current unchanged, never throws", () => {
  assert.equal(typeof (queue as unknown as JumpableQueue).jump, "function", "queue.jump(index) exists (RED today: undefined — jump seam not yet implemented)");
  const events: CustomEvent<{ item: FileItem; index: number }>[] = [];
  globalThis.window.addEventListener("dp:track", (e) => events.push(e as CustomEvent<{ item: FileItem; index: number }>));
  queue.enqueue(V1); queue.enqueue(V2); queue.enqueue(V3); queue.prev();
  assert.equal(queue.index, 1, "baseline setup (via prev, not jump): current is index 1");
  for (const bad of [1, 99, -1, Number.NaN, 0.5]) {
    const before = events.length;
    assert.doesNotThrow(() => jumpQueue(bad), `jump(${String(bad)}) is a silent no-op — never throws`);
    assert.equal(queue.index, 1, `jump(${String(bad)}) leaves current unchanged at 1 (same / out-of-bounds / negative / NaN / non-integer)`);
    assert.equal(events.length, before, `jump(${String(bad)}) emits ZERO dp:track events`);
  }
  queue.clear();
  events.length = 0;
  assert.equal(queue.index, -1, "baseline: empty queue reports index -1");
  assert.doesNotThrow(() => jumpQueue(0), "jump(0) on an empty queue never throws");
  assert.equal(queue.index, -1, "jump on empty queue leaves index at -1");
  assert.equal(events.length, 0, "jump on empty queue emits ZERO dp:track events");
});

// --- Step 3 RED (plan 984f27ab, architect cabc31dd ACCEPTED item 6): 200ms search debounce + navigation
// flush, search placeholder/visible label (id browse-search), browse-state role=status lifecycle (i)-(viii).
// D3=NO: no load-more tests. Timing approach: real timers, 30ms keystroke gaps, ZERO-fetch check ~100ms after
// the last keystroke (midway inside the 200ms window), then condition polling (`until`, 2s cap) for the single
// debounced fetch — no fake timers, no fixed long sleeps except the >200ms trailing-window proofs in (vi)/(vii).
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function browseStateEl(): HTMLElement {
  const el = container.querySelector(".browse-state") as HTMLElement | null;
  assert.ok(el, "browse-state element exists (class browse-state) — RED today: no browse-state element is created");
  return el;
}
function jsonResponse(files: FileItem[]): Response {
  return new Response(JSON.stringify({ files }), { status: 200, headers: { "content-type": "application/json" } });
}
function deferredResponse(): { promise: Promise<Response>; resolve: (r: Response) => void; reject: (e: unknown) => void; isSettled: () => boolean } {
  let settled = false;
  let resolve!: (r: Response) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = (r) => { settled = true; res(r); };
    reject = (e) => { settled = true; rej(e); };
  });
  return { promise, resolve, reject, isSettled: () => settled };
}
// Deliberate-rejection capture: mountBrowse fires load() via a void schedule(), so an auth rethrow surfaces as a
// process unhandledRejection in Node (browser equivalent: window "unhandledrejection" in src/main.ts, which
// preventDefaults and routes to onFatal). node:test additionally fails any test carrying an unhandled rejection
// via its own per-test listener, so we swap that listener out, capture and ASSERT the original reason, then
// restore the saved listeners in stop() — the rejection is asserted, never laundered or swallowed silently.
function captureUnhandled(): { errs: unknown[]; stop: () => void } {
  const errs: unknown[] = [];
  const on = (reason: unknown): void => { errs.push(reason); };
  const saved = process.listeners("unhandledRejection") as Array<(reason: unknown) => void>;
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", on);
  return {
    errs,
    stop: () => {
      process.off("unhandledRejection", on);
      for (const l of saved) process.on("unhandledRejection", l);
    },
  };
}

test("Step3 (i) browse-state pin: div.browse-state role=status at mount, NO aria-live/alert/atomic attrs, initially hidden + empty, append order nav,label,search,stateEl", async () => {
  mount(); // capture pins SYNCHRONOUSLY (before the queueMicrotask initial load settles), assert after settle so no stale load leaks into the next test
  const el = container.querySelector(".browse-state") as HTMLElement | null;
  const pin = {
    tag: el?.tagName ?? null,
    cls: el?.getAttribute("class") ?? null,
    role: el?.getAttribute("role") ?? null,
    ariaLive: el?.getAttribute("aria-live") ?? null,
    ariaAtomic: el?.getAttribute("aria-atomic") ?? null,
    hidden: el?.hidden ?? null,
    text: el?.textContent ?? null,
    kids: [...container.children].map((c) => c.tagName),
  };
  await until(() => calls.length >= 1, "initial load settles (default [] handler)");
  await sleep(10);
  assert.ok(el !== null, "browse-state element exists — RED today: mountBrowse appends only nav + search input");
  assert.equal(pin.tag, "DIV", "browse-state is a div");
  assert.equal(pin.cls, "browse-state", "browse-state className is EXACTLY 'browse-state'");
  assert.equal(pin.role, "status", "browse-state role attribute is EXACTLY 'status' (never 'alert')");
  assert.equal(pin.ariaLive, null, "browse-state carries NO aria-live attribute");
  assert.equal(pin.ariaAtomic, null, "browse-state carries NO aria-atomic attribute");
  assert.equal(pin.hidden, true, "browse-state is initially hidden=true (before any load settles)");
  assert.equal(pin.text, "", "browse-state is initially empty (textContent === '')");
  assert.deepEqual(pin.kids, ["NAV", "LABEL", "INPUT", "DIV"], "append order is nav, label, search, stateEl");
});

test("Step3 (ii) loading lifecycle: pending fetch => browse-state shown 'Loading...' + container aria-busy=true (rows stay); success>0 => hidden+empty, aria-busy removed", async () => {
  const gate = deferredResponse();
  let fetches = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => { fetches++; return gate.promise; }) as typeof fetch;
  try {
    mount();
    await until(() => fetches >= 1, "initial fetch in flight (gate pending)");
    const el = browseStateEl();
    assert.equal(el.hidden, false, "load start: browse-state hidden=false (Loading shown before resolve)");
    assert.equal(el.textContent, "Loading...", "load start text is EXACTLY 'Loading...'");
    assert.equal(container.getAttribute("aria-busy"), "true", "load start: browse container aria-busy='true'");
    gate.resolve(jsonResponse([V1, V2]));
    await until(() => container.querySelectorAll("li").length === 2, "rows render after resolve");
    await sleep(10);
    assert.equal(el.hidden, true, "success with >0 files: browse-state hidden=true");
    assert.equal(el.textContent, "", "success with >0 files: browse-state textContent === ''");
    assert.equal(container.getAttribute("aria-busy"), null, "success: aria-busy attribute REMOVED (absent, not 'false')");
  } finally {
    if (!gate.isSettled()) gate.resolve(jsonResponse([]));
    globalThis.fetch = prevFetch;
    await sleep(0);
  }
});

test("Step3 (iii) empty folder (q===''): stub resolves [] => browse-state shown, text EXACTLY 'No files in this folder'", async () => {
  handler = () => ({ files: [] });
  mount();
  await until(() => calls.length >= 1 && (container.querySelector(".browse-state")?.textContent === "No files in this folder" || container.querySelector("ul") !== null), "empty root load settles");
  await sleep(15);
  const el = browseStateEl();
  assert.equal(calls.length, 1, "empty-folder mount = exactly ONE fetch");
  assert.equal(el.hidden, false, "empty success (q===''): browse-state shown (hidden=false)");
  assert.equal(el.textContent, "No files in this folder", "empty-folder text is EXACTLY 'No files in this folder'");
  assert.equal(container.getAttribute("aria-busy"), null, "empty success: aria-busy removed");
});

test("Step3 (iii) search-empty (q!==''): search stub resolves [] => browse-state shown, text EXACTLY 'No files match your search'", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1 && container.querySelectorAll("li").length > 0, "root load with rows");
  handler = () => ({ files: [] });
  typeSearch("zzz-no-match");
  await until(() => calls.length >= 2 && (container.querySelector(".browse-state")?.textContent === "No files match your search" || container.querySelector("ul") !== null), "search-empty load settles");
  await sleep(15);
  const el = browseStateEl();
  assert.equal(calls[1].url.searchParams.get("q"), "zzz-no-match", "search fetch carries q verbatim");
  assert.equal(el.hidden, false, "empty search result: browse-state shown (hidden=false)");
  assert.equal(el.textContent, "No files match your search", "empty-search text is EXACTLY 'No files match your search'");
  assert.equal(container.getAttribute("aria-busy"), null, "empty search success: aria-busy removed");
});

test("Step3 (iv) non-auth rejection: Error('HTTP 500') => browse-state shown EXACT 'Could not load files. Try again.', zero <ul>, aria-busy removed, error swallowed (NO rethrow), raw message never rendered", async () => {
  const cap = captureUnhandled();
  try {
    handler = () => { throw new Error("HTTP 500"); };
    mount();
    await until(() => cap.errs.length > 0 || container.querySelector(".browse-state")?.textContent === "Could not load files. Try again.", "non-auth rejection settles");
    await sleep(15);
  } finally { cap.stop(); }
  const el = browseStateEl();
  assert.equal(el.hidden, false, "non-auth error: browse-state shown (hidden=false)");
  assert.equal(el.textContent, "Could not load files. Try again.", "non-auth error text is EXACTLY 'Could not load files. Try again.'");
  assert.equal(container.querySelectorAll("ul").length, 0, "non-auth error: ZERO <ul> elements after the failed load");
  assert.equal(container.getAttribute("aria-busy"), null, "non-auth error: aria-busy removed");
  assert.equal(cap.errs.length, 0, "non-auth error is SWALLOWED: load does not propagate (zero unhandled rejections captured)");
  assert.ok(!(container.textContent ?? "").includes("HTTP 500"), "raw error message 'HTTP 500' is never rendered into the container");
});

async function runAuthTerminal(status: number): Promise<void> {
  serveMap();
  mount();
  await until(() => calls.length === 1 && container.querySelectorAll("li").length === 2, "phase-1 root rows render");
  const rowsBefore = container.querySelectorAll("li").length;
  assert.equal(rowsBefore, 2, "baseline: phase-1 successful load rendered 2 rows (Album A + one.mp4)");
  const authErr = new Error(`HTTP ${status}`);
  const gate = deferredResponse();
  let gateFetches = 0;
  const prevFetch = globalThis.fetch;
  const cap = captureUnhandled();
  globalThis.fetch = (async () => { gateFetches++; return gate.promise; }) as typeof fetch;
  try {
    navButtons()[0].click(); // root crumb navigation triggers the load immediately (microtask schedule), not the search debounce
    await until(() => gateFetches >= 1, "auth-phase fetch in flight (gate pending)");
    const el = browseStateEl();
    assert.equal(el.hidden, false, "auth phase loading: browse-state hidden=false before rejection lands");
    assert.equal(el.textContent, "Loading...", "auth phase loading text is EXACTLY 'Loading...'");
    assert.equal(container.getAttribute("aria-busy"), "true", "auth phase loading: container aria-busy='true'");
    assert.equal(container.querySelectorAll("li").length, rowsBefore, "rows stay in place during the auth-phase load");
    gate.reject(authErr);
    await until(() => cap.errs.length > 0 || ((container.querySelector(".browse-state") as HTMLElement | null)?.hidden === true && container.getAttribute("aria-busy") === null), "auth rejection settles");
    await sleep(15);
    const st = browseStateEl();
    assert.equal(container.getAttribute("aria-busy"), null, `HTTP ${status} terminal order: aria-busy removed`);
    assert.equal(st.hidden, true, `HTTP ${status} terminal: browse-state hidden=true (auth renders neither loading nor error text)`);
    assert.equal(st.textContent, "", `HTTP ${status} terminal: browse-state textContent === ''`);
    assert.equal(container.querySelectorAll("li").length, rowsBefore, `HTTP ${status} terminal: pre-existing row count UNCHANGED (stale rows untouched)`);
    assert.equal(cap.errs.length, 1, `HTTP ${status}: exactly ONE propagated rejection reaches the void load() caller`);
    assert.equal(cap.errs[0], authErr, `HTTP ${status}: the ORIGINAL error is rethrown (identity), so main.ts unhandledrejection routes it to the sign-in prompt`);
  } finally {
    if (!gate.isSettled()) gate.reject(authErr);
    await sleep(15); // let any phase propagation land in the capture before restoring the runner listener
    cap.stop();
    globalThis.fetch = prevFetch;
  }
}

test("Step3 (v) AUTH TERMINAL HTTP 401: rows render, then rejecting load shows Loading, then terminal hidden+empty+busy-removed with rows UNCHANGED and the original error rethrown", async () => {
  await runAuthTerminal(401);
});

test("Step3 (v) AUTH TERMINAL HTTP 403: identical terminal expectations to 401 (hidden+empty, busy removed, rows UNCHANGED, original error rethrown)", async () => {
  await runAuthTerminal(403);
});

test("Step3 (vi) search debounce 200ms: rapid 'a'/'ab'/'abc' (30ms gaps) => ZERO fetches ~100ms after last keystroke, then exactly ONE fetch with q='abc'", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1 && container.querySelectorAll("li").length > 0, "root load settled");
  const base = calls.length;
  typeSearch("a");
  await sleep(30); // 30ms << 200ms debounce window: each keystroke must RESET the pending timer
  typeSearch("ab");
  await sleep(30);
  typeSearch("abc");
  await sleep(100); // ~100ms after the LAST keystroke: midway inside the 200ms window
  assert.equal(calls.length, base, "ZERO search fetches before the 200ms debounce window elapses after the last keystroke — RED today: every keystroke fetches immediately");
  await until(() => calls.length === base + 1, "single debounced fetch after the 200ms window");
  await sleep(250); // trailing window: any uncancelled earlier-keystroke timer would fire an extra fetch here
  assert.equal(calls.length, base + 1, "exactly ONE debounced fetch total for 3 rapid keystrokes");
  assert.equal(calls[base].url.pathname, "/api/files", "debounced root search stays on the whole-library route");
  assert.equal(calls[base].url.searchParams.get("q"), "abc", "debounced fetch carries the LATEST q='abc'");
});

test("Step3 (vii) navigation flush: type 'xyz' then folder-row click before 200ms => exactly ONE navigation fetch carrying q='xyz' + folder crumbs, timer cancelled (still one fetch after >250ms)", async () => {
  serveMap();
  mount();
  await until(() => calls.length === 1 && container.querySelectorAll("li").length > 0, "root load settled");
  const base = calls.length;
  typeSearch("xyz"); // timer pending, q='xyz' captured — NO await between typing and the click (folder-row click is the recorded navigation choice)
  pick("li button, li a", "Album A").click();
  await until(() => calls.length >= base + 1, "navigation fetch lands");
  await sleep(300); // >200ms past the keystroke: an uncancelled debounce timer would fire a trailing search fetch here
  assert.equal(calls.length, base + 1, "exactly ONE fetch after navigation flush — pending debounce timer cancelled by navigation, no trailing fetch — RED today: the search microtask AND the navigation microtask each fetch");
  assert.equal(calls[base].url.pathname, "/api/folders/fld-aaaaa/files", "the single navigation fetch targets the clicked folder (crumbs carried)");
  assert.equal(calls[base].url.searchParams.get("q"), "xyz", "navigation fetch carries the captured q='xyz' (retained, not dropped by the flush)");
  assert.ok(navButtons().some((s) => accessibleName(s).includes("Album A")), "breadcrumb shows the Album A segment after the flushed navigation");
});

test("Step3 (viii) search box pins: id='browse-search', VISIBLE label[for='browse-search'] text EXACTLY 'Search files', placeholder EXACTLY 'Search files', type=search + aria-label retained", async () => {
  mount(); // capture pins synchronously, assert after the initial load settles (same anti-stale-load pattern as (i))
  const inp = container.querySelector("input") as HTMLInputElement | null;
  const byId = container.ownerDocument?.getElementById("browse-search") ?? null;
  const label = container.querySelector('label[for="browse-search"]') as HTMLElement | null;
  const pin = {
    exists: inp !== null,
    id: inp?.getAttribute("id") ?? null,
    type: inp?.getAttribute("type") ?? null,
    ariaLabel: inp?.getAttribute("aria-label") ?? null,
    placeholder: inp?.getAttribute("placeholder") ?? null,
    byIdTag: byId?.tagName ?? null,
    byIdId: byId?.getAttribute("id") ?? null,
    labelText: label?.textContent ?? null,
    labelHidden: label?.hidden ?? null,
    labelHasHiddenAttr: label?.hasAttribute("hidden") ?? null,
  };
  await until(() => calls.length >= 1, "initial load settles (default [] handler)");
  await sleep(10);
  assert.ok(pin.exists, "search input is rendered");
  assert.equal(pin.id, "browse-search", "search input id is EXACTLY 'browse-search'");
  assert.equal(pin.byIdTag, "INPUT", "getElementById('browse-search') resolves to the search input");
  assert.equal(pin.byIdId, "browse-search", "getElementById('browse-search') element carries id 'browse-search'");
  assert.equal(pin.type, "search", "search input keeps type='search'");
  assert.equal(pin.ariaLabel, "Search files", "search input keeps aria-label 'Search files'");
  assert.equal(pin.placeholder, "Search files", "search input placeholder is EXACTLY 'Search files'");
  assert.equal(pin.labelText, "Search files", "visible label[for='browse-search'] textContent is EXACTLY 'Search files' — RED today: no label element exists");
  assert.equal(pin.labelHidden, false, "label is visible (hidden property false)");
  assert.equal(pin.labelHasHiddenAttr, false, "label carries no hidden attribute (visible)");
});

// --- UI17 fix-round RED (fix_round 1/3, ui-ux Step 17 UI17-03): QLEN ---
// queue.length getter does not exist yet (src/queue.ts exports only the `queue` singleton + index getter;
// NO createQueue factory exists in this repo — "fresh" below = the per-test cleared singleton, which
// beforeEach resets via queue.clear()). Cast through unknown (QJUMP precedent above) so typecheck stays
// green pre-fix while the runtime assertions go RED on `undefined`.
// BOUND PIN for developer: `queue.length` — number getter, 0 when empty, live count after enqueue,
// back to 0 after clear(); reading it never throws.
type LengthedQueue = { readonly length: number };
function queueLength(): number {
  return (queue as unknown as LengthedQueue).length;
}

test("UI17 QLEN queue.length getter: 0 on empty (fresh/cleared), grows with enqueue (2 after two), clear() back to 0, never throws", () => {
  assert.doesNotThrow(() => { void queueLength(); }, "reading queue.length on an empty queue never throws");
  assert.equal(queueLength(), 0, "queue.length on empty queue is EXACTLY 0 — RED today: undefined (no length getter on src/queue.ts)");
  assert.equal(typeof queueLength(), "number", "queue.length is a number getter (not a method, not undefined)");
  queue.enqueue(V1);
  assert.equal(queueLength(), 1, "queue.length grows with enqueue: 1 after one enqueue");
  queue.enqueue(V2);
  assert.equal(queueLength(), 2, "queue.length is EXACTLY 2 after two enqueues");
  assert.doesNotThrow(() => { queue.clear(); void queueLength(); }, "clear() + queue.length read never throws");
  assert.equal(queueLength(), 0, "queue.length returns to EXACTLY 0 after clear()");
});
