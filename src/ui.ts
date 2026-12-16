// T7 browse UI: flat one-level list (N-10), root-FIRST flat breadcrumb (root always reachable ⇒
// whole-library /api/files), search <input> drives opts.q via bubbling "input", folder controls
// navigate one level, media rows select into the queue (dp:track). H-02 HARD CONSTRAINT: names
// enter the DOM only via textContent/setAttribute — zero HTML sinks. R2: fresh fetch per navigation.
import type { FileItem } from "./api.ts";
import { listFolder } from "./api.ts";
import { queue } from "./queue.ts";
const FOLDER_MIME = "application/vnd.google-apps.folder";
export function renderList(container: HTMLElement, items: FileItem[]): void {
  const doc = container.ownerDocument;
  for (const stale of Array.from(container.querySelectorAll("ul"))) stale.remove(); // re-render replaces — no stale rows
  const ul = doc.createElement("ul");
  for (const item of items) {
    const li = doc.createElement("li"), btn = doc.createElement("button");
    btn.setAttribute("type", "button");
    btn.setAttribute("data-id", item.id);
    btn.setAttribute("data-kind", item.mimeType === FOLDER_MIME ? "folder" : "media");
    btn.textContent = item.name; // H-02: inert text, verbatim round-trip, never parsed as markup
    li.append(btn);
    ul.append(li);
  }
  container.append(ul); // one level only: ul > li, zero nesting (N-10)
}
export function mountBrowse(container: HTMLElement): void {
  const doc = container.ownerDocument;
  const crumbs: Array<{ id: string; name: string }> = []; // folder path; empty ⇒ whole-library root
  let view: FileItem[] = [];
  let q = "", seq = 0; // seq: latest-fetch-wins guard (fresh fetch per interaction, R2)
  const nav = doc.createElement("nav"), label = doc.createElement("label"), search = doc.createElement("input"), stateEl = doc.createElement("div");
  nav.setAttribute("aria-label", "Breadcrumb");
  label.setAttribute("for", "browse-search");
  label.textContent = "Search files";
  search.setAttribute("type", "search");
  search.setAttribute("aria-label", "Search files");
  search.setAttribute("id", "browse-search");
  search.setAttribute("placeholder", "Search files");
  stateEl.setAttribute("class", "browse-state");
  stateEl.setAttribute("role", "status");
  stateEl.hidden = true;
  stateEl.textContent = "";
  container.append(nav, label, search, stateEl);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined; // input-path only; navigation cancels (flush)
  function renderCrumbs(): void { // flat nav (never a tree): root control FIRST, one button per segment
    for (const node of Array.from(nav.childNodes)) node.remove();
    const add = (label: string, depth: number): void => {
      const btn = doc.createElement("button");
      btn.setAttribute("type", "button");
      btn.setAttribute("data-crumb", String(depth));
      btn.textContent = label;
      nav.append(btn);
    };
    add("All files", -1); // root ⇒ listFolder() with NO folderId (C-02)
    crumbs.forEach((seg, i) => add(seg.name, i));
  }
  async function load(): Promise<void> {
    const my = ++seq, folderId = crumbs.length > 0 ? crumbs[crumbs.length - 1].id : undefined, capturedQ = q;
    stateEl.hidden = false;
    stateEl.textContent = "Loading...";
    container.setAttribute("aria-busy", "true");
    try {
      const res = await listFolder(folderId, capturedQ === "" ? undefined : { q: capturedQ });
      if (my !== seq) return; // superseded by a later navigation — stale payload dropped, no state change
      view = res.files;
      renderCrumbs();
      renderList(container, view);
      container.removeAttribute("aria-busy");
      if (view.length > 0) { stateEl.hidden = true; stateEl.textContent = ""; }
      else { stateEl.hidden = false; stateEl.textContent = capturedQ === "" ? "No files in this folder" : "No files match your search"; }
    } catch (err) {
      if (my !== seq) return; // stale rejection: no state change, no rethrow
      const msg = err instanceof Error ? err.message : String(err);
      if (/401|AUTH_REQUIRED|403|FORBIDDEN/.test(msg)) { // auth-terminal ⇒ main.ts routes original error to sign-in
        container.removeAttribute("aria-busy");
        stateEl.hidden = true;
        stateEl.textContent = "";
        throw err; // rethrow ORIGINAL; stale rows untouched
      }
      container.removeAttribute("aria-busy");
      for (const stale of Array.from(container.querySelectorAll("ul"))) stale.remove(); // zero <ul> after failed load
      stateEl.hidden = false;
      stateEl.textContent = "Could not load files. Try again."; // raw message never rendered; swallowed
    }
  }
  function schedule(): void { queueMicrotask(() => { void load(); }); } // request starts next microtask: exactly one fetch per interaction
  container.addEventListener("click", (ev) => {
    const ctl = (ev.target as Element | null)?.closest?.("button") ?? null;
    if (!ctl || !container.contains(ctl)) return;
    const depth = ctl.getAttribute("data-crumb");
    if (depth !== null) { // breadcrumb segment (root or ancestor) — truncate the path to it
      if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined; } // navigation flush: cancel pending search, keep captured q
      const stop = Number(depth);
      crumbs.length = stop < 0 ? 0 : stop + 1;
      schedule();
      return;
    }
    const id = ctl.getAttribute("data-id");
    if (id === null) return;
    if (ctl.getAttribute("data-kind") === "folder") { // folder row ⇒ exactly ONE level deeper (N-10)
      if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined; } // navigation flush: cancel pending search, keep captured q
      crumbs.push({ id, name: ctl.textContent ?? "" });
      schedule();
      return;
    }
    const item = view.find((f) => f.id === id); // media row ⇒ selection
    if (item !== undefined) queue.enqueue(item); // enqueue dispatches dp:track {item, index} (B-06(c))
  });
  container.addEventListener("input", (ev) => {
    if (ev.target !== search) return; // bubbling "input" from OUR search box only
    q = search.value; // captured at input time (pinned seam) — retained across navigation flush
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { debounceTimer = undefined; schedule(); }, 200);
  });
  schedule(); // initial view: whole-library root — listFolder() with NO folderId (C-02), exactly ONE fetch
}
