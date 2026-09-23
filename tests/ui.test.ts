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
import { join } from "node:path";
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

test("H-02 repo-wide sink gate: grep -rnE 'innerHTML|outerHTML|insertAdjacentHTML|document.write' over ALL of src/ (recursively) finds ZERO — binds every current and future src file", () => {
  const files = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length >= 1 && files.includes(join(ROOT, "src", "main.ts")), "gate walks the whole src/ tree (main.ts present today)");
  const hits = files.filter((f) => /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(readFileSync(f, "utf8")));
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
