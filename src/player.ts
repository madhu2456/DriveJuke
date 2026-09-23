// T8 player seam — exactly ONE <video> per mount; media events bound once here; plyr sits behind an
// injectable createPlayer so unit runs (M6: linkedom, no DOM globals, no real Plyr) stay hermetic.
// Import decision: plyr's ESM entry touches document AT MODULE SCOPE (its transitionEndEvent detector
// runs document.createElement while loading), so a top-level `import Plyr from "plyr"` would crash
// `node --test` before the seam runs. The default createPlayer resolves the same bare specifier
// lazily instead — never executed under tests, statically inlined by esbuild into the local bundle.
import type Plyr from "plyr";

export interface PlayerLike {
  destroy(): void;
}

export interface MountOptions {
  onEnded(): void;
  onError(code: string): void;
  createPlayer?: (el: HTMLVideoElement, opts: Record<string, unknown>) => PlayerLike;
}

export interface PlayerHandle {
  el: HTMLVideoElement;
  switchSource(src: string): void;
  destroy(): void;
}

/** Plan codec families: MP4/H.264/AAC, WebM/VP9/Opus/AV1, Ogg, FLAC — mp3 is deliberately excluded. */
const PRIMARY_MIME: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", m4a: "audio/mp4", webm: "video/webm",
  ogg: "video/ogg", oga: "audio/ogg", ogv: "video/ogg", flac: "audio/flac",
};

/** Fixed string table: HTMLMediaElement.error.code → the deterministic code surfaced to the UI. */
const MEDIA_ERRORS: Record<number, string> = {
  1: "MEDIA_ERR_ABORTED",
  2: "MEDIA_ERR_NETWORK",
  3: "MEDIA_ERR_DECODE",
  4: "MEDIA_ERR_SRC_NOT_SUPPORTED",
};

/** Extension of the final path segment ("" when absent). Detection reads source.title FIRST, then src. */
function extensionOf(name: string | undefined): string {
  const base = (name ?? "").split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function createDefaultPlayer(el: HTMLVideoElement, opts: Record<string, unknown>): PlayerLike {
  const Plyr = require("plyr") as new (target: HTMLVideoElement, options: Record<string, unknown>) => PlayerLike;
  return new Plyr(el, opts);
}

export function mountPlayer(
  container: HTMLElement,
  source: { src: string; title?: string },
  options: MountOptions,
): PlayerHandle {
  const doc = container.ownerDocument;
  const el = doc.createElement("video");
  el.setAttribute("src", source.src);
  container.appendChild(el);
  const mime = PRIMARY_MIME[extensionOf(source.title) || extensionOf(source.src)];
  if (mime === undefined) {
    options.onError("CODEC_UNSUPPORTED"); // unknown container, or no extension in title or src
  } else if (typeof el.canPlayType === "function" && el.canPlayType(mime) === "") {
    options.onError("CODEC_UNSUPPORTED"); // guarded consult — linkedom's video has no canPlayType
  }
  // F7 (T9 co-owned delta — ui-ux T8 gate finding 2): named handler consts so destroy() can unbind BOTH
  // before player.destroy()/video removal — real plyr blanks src on destroy, firing 'error'; a listener
  // still bound at that point would surface a spurious onError AFTER teardown (detached element goes silent).
  const errorHandler = (): void => {
    options.onError(MEDIA_ERRORS[el.error?.code ?? 0] ?? "MEDIA_ERR_SRC_NOT_SUPPORTED");
  };
  const endedHandler = (): void => {
    options.onEnded();
  };
  el.addEventListener("error", errorHandler);
  el.addEventListener("ended", endedHandler);
  // C-04 (RPN 100): iconUrl and blankVideo are PINNED before every new Plyr call. plyr 3.8.4's
  // defaults ship as bundled config STRINGS — loadSprite:true, iconUrl=cdn.plyr.io/3.8.4/plyr.svg,
  // blankVideo=cdn.plyr.io/static/blank.mp4 — invisible to the C-11 dist injection-pattern scan, so
  // the recursive runtime scan of this object (tests/player.test.ts) plus T11 walkthrough item 3 are
  // the enforcement. With the default iconUrl, controls.inject() fires a sprite XHR to that foreign
  // host, which connect-src 'self' blocks (DevTools CSP violation + blank icons); pinning the
  // same-origin "/plyr.svg" (T5-vendored) keeps that cors-branch request on-origin so icons resolve
  // via <use href="/plyr.svg#plyr-play">, and blankVideo:"" removes the remote default blank clip.
  // Net: no forwarded value may ever match /^https?:/ — no plyr default can egress the origin.
  const opts: Plyr.Options & Record<string, unknown> = { blankVideo: "", iconUrl: "/plyr.svg" };
  const player = (options.createPlayer ?? createDefaultPlayer)(el, opts);
  return {
    el,
    switchSource(src: string): void {
      el.setAttribute("src", src); // in-place rewrite: no rebind, no remount, player stays alive
    },
    destroy(): void {
      el.removeEventListener("error", errorHandler); // F7: unbind BEFORE teardown — post-destroy dispatches are inert
      el.removeEventListener("ended", endedHandler);
      player.destroy();
      el.remove();
    },
  };
}
