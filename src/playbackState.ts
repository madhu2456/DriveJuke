// T9 playback state (plan 407-410): dp:track pick handler (B-06(c); F2 hybrid src ruling — a literal
// non-empty item.src wins, else the same-origin proxy path "/api/files/" + encodeURIComponent(item.id)),
// throttled timeupdate persistence (LEADING edge — the first timeupdate always writes; Date.now is the
// ONLY clock because Node 22 mock timers fake Date alone and performance is unfakeable; writes are
// SYNCHRONOUS at dispatch, boundary >= 5000 ms INCLUSIVE), a dirty-gated forced pagehide flush, and the
// N-09 seek guard + resume-gate (orchestrator ruling, D2 option (a)): attach arms resumePending via a GET
// (ZERO store writes); while armed, timeupdate persistence is SUPPRESSED (observed CT recorded as dirty
// only); pagehide flush bypasses BOTH the throttle AND the gate; the FIRST loadedmetadata lifts the gate
// unconditionally — resume itself is EXACTLY ONE Number-parsed write per loadedmetadata that reads
// store.get(keyFor()) AT EVENT TIME — the file-id-keyed cache (§1.15: TTL N/A, no invalidation) is never
// cached at attach ⇒ no cross-track resume leak. Persistence flows ONLY
// through the KeyValueStore param; the browser-storage adapter is T10's composition root (F6) and must
// never be exported from here. No remote URLs; no inline-style or HTML sinks.
import type { PlayerHandle } from "./player.ts";

export interface KeyValueStore {
  get(k: string): string | null;
  set(k: string, v: string): void;
}

/** Window seam: addEventListener/removeEventListener/dispatchEvent — structurally satisfied by node EventTarget. */
export interface WindowLike {
  addEventListener(type: string, listener: (ev: Event) => void): void;
  removeEventListener(type: string, listener: (ev: Event) => void): void;
  dispatchEvent(event: Event): boolean;
}

export function attachPlaybackState(handle: PlayerHandle, store: KeyValueStore, keyFor: () => string, win: WindowLike): void {
  const el = handle.el;
  let lastWrite = Number.NEGATIVE_INFINITY; // NEVER Date.now() at attach — pins the t=0 leading write
  let dirty = false; // a timeupdate write was WITHHELD (throttle) or SUPPRESSED (resume gate) ⇒ pagehide must force it out
  let pendingCT = 0; // latest observed currentTime behind a non-writing timeupdate — the forced pagehide flush value
  let resumePending = store.get(keyFor()) !== null; // resume gate armed by a GET only — attach performs ZERO store.set

  const persistNow = (): void => {
    store.set(keyFor(), String(el.currentTime)); // key AND value both read at write time (call-time keyFor)
    lastWrite = Date.now();
    dirty = false;
  };

  el.addEventListener("timeupdate", () => {
    if (resumePending) {
      dirty = true; // armed: NO store.set — record the observed CT; only a pagehide flush may write while gated
      pendingCT = el.currentTime;
    } else if (Date.now() - lastWrite >= 5000) persistNow(); // boundary INCLUSIVE (>= 5000), synchronous, no timers
    else {
      dirty = true;
      pendingCT = el.currentTime;
    }
  });

  win.addEventListener("pagehide", () => {
    if (dirty) { // forced flush BYPASSES the 5 s throttle AND the resume gate; dirty-gated ⇒ no spurious write
      store.set(keyFor(), String(pendingCT));
      dirty = false;
    }
  });

  win.addEventListener("dp:track", (ev) => {
    const item = (ev as CustomEvent<{ item?: unknown }>).detail?.item;
    if (typeof item !== "object" || item === null) return; // defensive boundary: a malformed pick carries no track
    const rec = item as { src?: unknown; id?: unknown };
    let next: string | null = null;
    if (typeof rec.src === "string" && rec.src !== "") {
      next = rec.src; // F2 primary: the literal non-empty src (tests 1-2, 8)
    } else if (typeof rec.id === "string" && rec.id !== "") {
      next = "/api/files/" + encodeURIComponent(rec.id); // F2 hybrid: same-origin proxy path, percent-encoded (src/api.ts discipline)
    }
    if (next === null) return; // no usable src AND no id: no switch, no persistence-state reset
    handle.switchSource(next);
    lastWrite = Date.now(); // persistence state RESET for the new track — next accepted write lands under the NEW keyFor()
    dirty = false;
    resumePending = store.get(keyFor()) !== null; // re-arm the gate for the NEW key — call-time read, zero carryover (N-09)
  });

  el.addEventListener("loadedmetadata", () => {
    const value = store.get(keyFor()); // AT EVENT TIME, never cached at attach — the CURRENT key decides (N-09)
    if (value !== null) el.currentTime = Number(value); // existence check, NOT truthiness — stored "0" seeks to NUMBER 0
    resumePending = false; // the FIRST loadedmetadata lifts the gate unconditionally — later seeds apply on their own loadedmetadata
  });
}
