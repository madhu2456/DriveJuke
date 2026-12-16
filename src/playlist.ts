// T10 playlist panel (plan 425/428): the CONTAINER ITSELF is the ONE aria-live="polite" region (zero nested live regions); aria-current="true"
// marks EXACTLY ONE current control and MOVES on re-render; H-02: names enter only via textContent (hostile payloads inert); renders REPLACE prior content.
import type { FileItem } from "./api.ts";

export function renderPlaylist(container: HTMLElement, items: FileItem[], index: number, onSelect?: (index: number) => void): void {
  container.setAttribute("aria-live", "polite"); // one scoped live region, armed on the render target itself
  container.replaceChildren(); // stale rows AND stale "Track n of m" announcements die here
  if (!Array.isArray(items) || index < 0 || index >= items.length) {
    container.textContent = "No tracks yet — pick a song from your library to start listening."; // empty-state guidance BEGINNING with preserved "No tracks" substring (existing literal pin stays green); aria-live persists
    return;
  }
  const doc = container.ownerDocument, ul = doc.createElement("ul");
  for (let i = 0; i < items.length; i += 1) {
    const li = doc.createElement("li"), btn = doc.createElement("button");
    btn.setAttribute("type", "button");
    if (i === index) btn.setAttribute("aria-current", "true"); // the ONLY marker — exactly one at any time
    btn.textContent = `Track ${i + 1} of ${items.length}: ${items[i].name}`; // 1-based, character-exact (a11y pin)
    if (onSelect) { const cb = onSelect; btn.addEventListener("click", () => cb(i)); } // exactly once per activation; current row NOT pre-filtered (queue decides no-event); omitted onSelect = inert as today
    li.append(btn);
    ul.append(li);
  }
  container.append(ul);
}
