// T7 media queue (B-06(c), consumed by T9): enqueue = media selection; next/prev CLAMP (never wrap,
// never negative); empty queue = safe no-op. Every selection dispatches `dp:track` on globalThis.window
// with detail {item, index} — the window seam is READ AT dispatch time (fresh EventTarget per test).
import type { FileItem } from "./api.ts";
const items: FileItem[] = [];
let current = -1; // sentinel: -1 ⇒ empty (initial state AND after clear())
function emitTrack(): void {
  if (current < 0) return;
  const target = (globalThis as unknown as { window?: EventTarget }).window;
  if (!target) return;
  const item = items[current];
  target.dispatchEvent(new CustomEvent("dp:track", { detail: { item, index: current } }));
}
export const queue = {
  enqueue(item: FileItem): void {
    items.push(item);
    current = items.length - 1; // selection lands on the item just enqueued
    emitTrack();
  },
  next(): void {
    if (current >= items.length - 1) return; // at last (and empty) ⇒ clamp: no move, no event
    current += 1;
    emitTrack();
  },
  prev(): void {
    if (current <= 0) return; // at first (and empty) ⇒ clamp: no move, no event
    current -= 1;
    emitTrack();
  },
  jump(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= items.length || index === current) return; // clamp: no move, no event (empty ⇒ index >= items.length)
    current = index;
    emitTrack();
  },
  clear(): void {
    items.length = 0;
    current = -1; // emits nothing (per-test isolation)
  },
  get index(): number {
    return current; // -1 when empty; clamped in-bounds otherwise
  },
  get length(): number {
    return items.length;
  },
};
