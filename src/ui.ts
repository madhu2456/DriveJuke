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
  const nav = doc.createElement("nav"), search = doc.createElement("input");
  nav.setAttribute("aria-label", "Breadcrumb");
  search.setAttribute("type", "search");
  search.setAttribute("aria-label", "Search files");
  container.append(nav, search);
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
    const my = ++seq, folderId = crumbs.length > 0 ? crumbs[crumbs.length - 1].id : undefined;
    const res = await listFolder(folderId, q === "" ? undefined : { q });
    if (my !== seq) return; // superseded by a later navigation — stale payload dropped
    view = res.files;
    renderCrumbs();
    renderList(container, view);
  }
  function schedule(): void { queueMicrotask(() => { void load(); }); } // request starts next microtask: exactly one fetch per interaction
  container.addEventListener("click", (ev) => {
    const ctl = (ev.target as Element | null)?.closest?.("button") ?? null;
    if (!ctl || !container.contains(ctl)) return;
    const depth = ctl.getAttribute("data-crumb");
    if (depth !== null) { // breadcrumb segment (root or ancestor) — truncate the path to it
      const stop = Number(depth);
      crumbs.length = stop < 0 ? 0 : stop + 1;
      schedule();
      return;
    }
    const id = ctl.getAttribute("data-id");
    if (id === null) return;
    if (ctl.getAttribute("data-kind") === "folder") { // folder row ⇒ exactly ONE level deeper (N-10)
      crumbs.push({ id, name: ctl.textContent ?? "" });
      schedule();
      return;
    }
    const item = view.find((f) => f.id === id); // media row ⇒ selection
    if (item !== undefined) queue.enqueue(item); // enqueue dispatches dp:track {item, index} (B-06(c))
  });
  container.addEventListener("input", (ev) => {
    if (ev.target !== search) return; // bubbling "input" from OUR search box only
    q = search.value; // value read at dispatch time (pinned seam)
    schedule();
  });
  schedule(); // initial view: whole-library root — listFolder() with NO folderId (C-02), exactly ONE fetch
}
