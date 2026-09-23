// T8 RED reproduction tests (code_fix, §1.6 red-green): authored BEFORE src/player.ts exists — the static
// import of '../src/player.ts' below must fail (TS2307 / ERR_MODULE_NOT_FOUND) = the red proof. This file
// NEVER imports "plyr" (M6: linkedom <video> breaks real Plyr) — every mount passes a stub createPlayer seam,
// and no test relies on a globalThis.Plyr. Plan-pinned symbols (DP-PLAN-v4 T8 Symbol Signatures):
//   PlayerLike{destroy()} · MountOptions{onEnded(), onError(code), createPlayer?} ·
//   PlayerHandle{el, switchSource(src), destroy()} · mountPlayer(container, source, options).
// Pinned deterministic strings — alignment contract for the T8 ui-ux gate (n7 wording):
//   codec table — SUPPORTED extensions: mp4, m4v, m4a, webm, ogg, oga, ogv, flac (plan families MP4/H.264/AAC,
//     WebM/VP9/Opus/AV1, Ogg, FLAC — mp3 deliberately NOT listed by the plan); ANY other or ABSENT extension
//     (mkv, avi, wmv, flv, mts, mp3, no-extension) ⇒ onError("CODEC_UNSUPPORTED"), synchronous at mount.
//   media errors — video.error.code 1|2|3|4 ⇒ onError("MEDIA_ERR_ABORTED" | "MEDIA_ERR_NETWORK" |
//     "MEDIA_ERR_DECODE" | "MEDIA_ERR_SRC_NOT_SUPPORTED") on the video's non-bubbling "error" event.
// Test-side seams (documented for green — not plan-pinned names): video created via
// container.ownerDocument.createElement("video") with setAttribute("src", …); canPlayType consulted ONLY when
// the element provides it (guarded — linkedom has none) with primary MIME "video/mp4"; handle.destroy() calls
// the underlying PlayerLike.destroy() AND removes the mounted video; extension detection reads source.src
// (tests keep source.title consistent with that extension).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Event as DomEvent, parseHTML } from "linkedom";
import { mountPlayer, type MountOptions, type PlayerHandle, type PlayerLike } from "../src/player.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
type Captured = { el: HTMLVideoElement | null; opts: Record<string, unknown> | null; destroys: number };
const cap: Captured = { el: null, opts: null, destroys: 0 };
let container: HTMLElement;
let errors: string[];
let ended: number;
let options: MountOptions;

function fresh(): void {
  container = parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement;
}
function fire(el: HTMLElement, type: string): void {
  el.dispatchEvent(new DomEvent(type) as unknown as Event); // media events never bubble — dispatch on the video itself (real-browser semantics)
}
function videos(): number {
  return container.querySelectorAll("video").length;
}
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
beforeEach(() => {
  fresh();
  cap.el = null;
  cap.opts = null;
  cap.destroys = 0;
  errors = [];
  ended = 0;
  options = {
    onEnded(): void {
      ended += 1;
    },
    onError(code: string): void {
      errors.push(code);
    },
    createPlayer(el: HTMLVideoElement, opts: Record<string, unknown>): PlayerLike {
      cap.el = el;
      cap.opts = opts;
      return {
        destroy(): void {
          cap.destroys += 1;
        },
      };
    },
  };
});

test("M6 stub seam: first mount creates exactly ONE <video> with src as a set ATTRIBUTE, forwards options, exposes handle.el identity — with NO globalThis.Plyr; destroy() calls PlayerLike.destroy once and empties the container", () => {
  assert.equal(typeof (globalThis as { Plyr?: unknown }).Plyr, "undefined", "no globalThis.Plyr exists — the injectable seam must work without real plyr (M6 negative)");
  const handle: PlayerHandle = mountPlayer(container, { src: "/media/clip.mp4" }, options);
  assert.equal(videos(), 1, "first mount on an empty container creates exactly ONE video");
  assert.equal(handle.el.getAttribute("src"), "/media/clip.mp4", "src lives in the ATTRIBUTE (linkedom property-assignment alone would leave getAttribute null — pins the setAttribute path)");
  assert.ok(container.contains(handle.el), "handle.el IS the video mounted inside the container (identity + placement)");
  assert.equal(handle.el, cap.el, "createPlayer received the SAME element the handle exposes (identity)");
  assert.ok(cap.opts !== null, "the options object was forwarded to createPlayer");
  handle.destroy();
  assert.equal(cap.destroys, 1, "handle.destroy() invokes the underlying PlayerLike.destroy exactly once");
  assert.equal(videos(), 0, "destroy tears the mount down — the container holds zero videos afterward");
});

test("switchSource rewrites the src ATTRIBUTE in place: each switch reflected, still ONE video, underlying player never destroyed", () => {
  const handle: PlayerHandle = mountPlayer(container, { src: "/media/one.mp4" }, options);
  handle.switchSource("/media/two.webm");
  assert.equal(handle.el.getAttribute("src"), "/media/two.webm", "first switch lands on the src ATTRIBUTE (setAttribute path, same as mount)");
  handle.switchSource("/media/three.ogg");
  assert.equal(handle.el.getAttribute("src"), "/media/three.ogg", "second switch also lands — the attribute is always current");
  assert.equal(videos(), 1, "switching never spawns a second video element (no remount)");
  assert.equal(cap.destroys, 0, "switching does not tear down the underlying player");
});

test("C-04 forwarded options (RPN 100): iconUrl === '/plyr.svg', blankVideo === '', and ZERO /^https?:/ values anywhere in the object (recursive scan)", () => {
  mountPlayer(container, { src: "/media/clip.mp4" }, options);
  const o = cap.opts as Record<string, unknown>;
  assert.ok(o, "createPlayer received the options object destined for new Plyr(el, opts)");
  assert.equal(o.iconUrl, "/plyr.svg", "(i) iconUrl pinned to the same-origin vendored sprite — plyr's cors-branch/sprite XHR never fires");
  assert.equal(o.blankVideo, "", "(ii) blankVideo pinned to the EMPTY string — never the cdn.plyr.io default blank.mp4");
  const offenders: string[] = [];
  const scan = (v: unknown, path: string): void => {
    if (typeof v === "string") {
      if (/^https?:/.test(v)) offenders.push(`${path}=${v}`);
    } else if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v)) scan(val, `${path}.${k}`);
    }
  };
  scan(o, "opts");
  assert.deepEqual(offenders, [], "(iii) no value anywhere in the forwarded options matches /^https?:/ — no future plyr default egress can leak");
});

test("codec table SUPPORTED set (mp4/m4v/m4a/webm/ogg/oga/ogv/flac): mount never throws and calls onError ZERO times — also the canPlayType-absent guard case (default linkedom video has none)", () => {
  const supported = ["clip.mp4", "clip.m4v", "audio.m4a", "clip.webm", "clip.ogg", "audio.oga", "clip.ogv", "track.flac"];
  for (const name of supported) {
    fresh();
    errors.length = 0;
    assert.doesNotThrow(() => {
      mountPlayer(container, { src: `/media/${name}`, title: name }, options);
    }, `${name} belongs to the supported matrix — mount must not throw`);
    assert.deepEqual(errors, [], `${name} is supported ⇒ zero onError calls`);
  }
  assert.equal(supported.length, 8, "all four plan codec families (MP4/WebM/Ogg/FLAC) represented across 8 extensions");
});

test("codec table UNKNOWN container ⇒ exactly ONE deterministic onError('CODEC_UNSUPPORTED') synchronously at mount — no media event required, no throw", () => {
  const unknown = ["movie.mkv", "clip.avi", "clip.wmv", "clip.flv", "clip.mts", "song.mp3", "no-extension"];
  for (const name of unknown) {
    fresh();
    errors.length = 0;
    assert.doesNotThrow(() => {
      mountPlayer(container, { src: `/media/${name}`, title: name }, options);
    }, `${name} is outside the table — reject via onError, never via throw`);
    assert.deepEqual(errors, ["CODEC_UNSUPPORTED"], `${name} ⇒ exactly ONE fixed code from the table (absent-extension boundary included)`);
  }
  assert.equal(unknown.length, 7, "exotic containers, plan-absent mp3, and the no-extension boundary all reject through the same code");
});

test("canPlayType matrix consult: when the element provides canPlayType, mount queries the PRIMARY MIME 'video/mp4' for an mp4 source (call is guarded — otherwise linkedom's missing canPlayType would crash)", () => {
  const doc = container.ownerDocument as unknown as { createElement: (tag: string) => unknown };
  const realCreate: (tag: string) => unknown = doc.createElement.bind(doc);
  const seen: string[] = [];
  doc.createElement = (tag: string): unknown => {
    const el = realCreate(tag) as HTMLVideoElement;
    if (tag.toLowerCase() === "video") {
      el.canPlayType = (type: string): CanPlayTypeResult => {
        seen.push(type);
        return type === "video/mp4" ? "probably" : "";
      };
    }
    return el;
  };
  mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, options);
  assert.ok(seen.includes("video/mp4"), "canPlayType was consulted with the primary MIME video/mp4 for an mp4 source");
  assert.deepEqual(errors, [], "'probably' answer ⇒ the matrix consult raises no onError");
  assert.equal(videos(), 1, "the patched creation path still mounts exactly one video");
});

test("onError maps video.error.code 1→4 to the FIXED MEDIA_ERR_* strings, one call per error event; error events never cross into onEnded", () => {
  const handle: PlayerHandle = mountPlayer(container, { src: "/media/clip.mp4" }, options);
  const pairs: Array<[number, string]> = [
    [1, "MEDIA_ERR_ABORTED"],
    [2, "MEDIA_ERR_NETWORK"],
    [3, "MEDIA_ERR_DECODE"],
    [4, "MEDIA_ERR_SRC_NOT_SUPPORTED"],
  ];
  for (const [code, name] of pairs) {
    Object.defineProperty(handle.el, "error", { value: { code }, configurable: true }); // linkedom probe: instance defineProperty + dispatch both work
    fire(handle.el, "error");
    assert.equal(errors[errors.length - 1], name, `video.error.code ${code} ⇒ onError("${name}")`);
  }
  assert.equal(errors.length, 4, "four error events ⇒ exactly four onError calls — none dropped, none duplicated");
  assert.equal(ended, 0, "error events never route into onEnded (cross-wiring guard)");
});

test("onEnded fires exactly once per 'ended' event and switchSource does NOT re-bind (2 switches ⇒ a single fire still adds exactly one)", () => {
  const handle: PlayerHandle = mountPlayer(container, { src: "/media/one.mp4" }, options);
  fire(handle.el, "ended");
  assert.equal(ended, 1, "first ended event ⇒ exactly one onEnded call");
  fire(handle.el, "ended");
  assert.equal(ended, 2, "second event ⇒ exactly one MORE call (once per event)");
  handle.switchSource("/media/two.mp4");
  handle.switchSource("/media/three.mp4");
  fire(handle.el, "ended");
  assert.equal(ended, 3, "after two switches one ended event adds EXACTLY one — no listener duplication");
});

test("CSP m6: recursive repo-wide scan of src/*.ts finds ZERO setAttribute('style' sinks (CSSOM only), and src/player.ts is inside the walk", () => {
  const files = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts"));
  assert.ok(files.includes(join(ROOT, "src", "player.ts")), "the gate binds src/player.ts specifically, alongside every current and future src file");
  const hits = files.filter((f) => /setAttribute\(\s*['"]style['"]/.test(readFileSync(f, "utf8")));
  assert.deepEqual(hits, [], "styling goes through CSSOM only — no inline-style attribute sink anywhere under src/");
});

test("plyr enters the graph as a LOCAL bare-specifier import in src/player.ts with the plan-pinned default new Plyr(el, opts), and the source carries zero non-w3.org remote URLs (C-11)", () => {
  const text = readFileSync(join(ROOT, "src", "player.ts"), "utf8");
  assert.match(text, /from\s*["']plyr["']/, "imports the plyr PACKAGE by bare specifier (esbuild bundles it locally) — never a URL module, never a CDN");
  assert.match(text, /new\s+Plyr\s*\(\s*el\s*,\s*opts\s*\)/, "default createPlayer uses the plan-pinned expression new Plyr(el, opts)");
  const urls = text.match(/https?:\/\/[^\s"'`<>()[\]]+/gi) ?? [];
  assert.deepEqual(
    urls.filter((u) => !/^https?:\/\/[^\s/]+\.w3\.org(\/|$)/i.test(u)),
    [],
    "zero non-w3.org remote URLs anywhere in src/player.ts (C-11 authored-source invariant — cite bare hostnames in comments, never schemes)",
  );
});
