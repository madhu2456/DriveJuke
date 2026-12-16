// T8 RED reproduction tests (code_fix, §1.6 red-green): authored BEFORE src/player.ts exists — the static
// import of '../src/player.ts' below must fail (TS2307 / ERR_MODULE_NOT_FOUND) = the red proof. This file
// NEVER imports "plyr" (M6: linkedom <video> breaks real Plyr) — every mount passes a stub createPlayer seam,
// and no test relies on a globalThis.Plyr. Plan-pinned symbols (DP-PLAN-v4 T8 Symbol Signatures):
//   PlayerLike{destroy()} · MountOptions{onEnded(), onError(code), createPlayer?} ·
//   PlayerHandle{el, switchSource(src), destroy()} · mountPlayer(container, source, options).
// Pinned deterministic strings — alignment contract for the T8 ui-ux gate (n7 wording):
//   codec table — SUPPORTED extensions: mp4, m4v, m4a, webm, ogg, oga, ogv, flac, mp3 (plan families MP4/H.264/AAC,
//     WebM/VP9/Opus/AV1, Ogg, FLAC plus MP3/audio/mpeg per D2=YES sanctioned amendment — mp3 no longer excluded);
//     ANY other or ABSENT extension (mkv, avi, wmv, flv, mts, no-extension) ⇒ onError("CODEC_UNSUPPORTED"), synchronous at mount.
//   media errors — video.error.code 1|2|3|4 ⇒ onError("MEDIA_ERR_ABORTED" | "MEDIA_ERR_NETWORK" |
//     "MEDIA_ERR_DECODE" | "MEDIA_ERR_SRC_NOT_SUPPORTED") on the video's non-bubbling "error" event.
// Test-side seams (documented for green — not plan-pinned names): video created via
// container.ownerDocument.createElement("video") with setAttribute("src", …); canPlayType consulted ONLY when
// the element provides it (guarded — linkedom has none) with primary MIME "video/mp4"; handle.destroy() calls
// the underlying PlayerLike.destroy() AND removes the mounted video; extension detection reads source.src
// (tests keep source.title consistent with that extension).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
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

test("codec table SUPPORTED set (mp4/m4v/m4a/webm/ogg/oga/ogv/flac/mp3): mount never throws and calls onError ZERO times — also the canPlayType-absent guard case (default linkedom video has none)", () => {
  const supported = ["clip.mp4", "clip.m4v", "audio.m4a", "clip.webm", "clip.ogg", "audio.oga", "clip.ogv", "track.flac", "song.mp3"];
  for (const name of supported) {
    fresh();
    errors.length = 0;
    assert.doesNotThrow(() => {
      mountPlayer(container, { src: `/media/${name}`, title: name }, options);
    }, `${name} belongs to the supported matrix — mount must not throw`);
    assert.deepEqual(errors, [], `${name} is supported ⇒ zero onError calls`);
  }
  assert.equal(supported.length, 9, "all four plan codec families (MP4/WebM/Ogg/FLAC) plus sanctioned MP3 (D2=YES) represented across 9 extensions");
});

test("codec table UNKNOWN container ⇒ exactly ONE deterministic onError('CODEC_UNSUPPORTED') synchronously at mount — no media event required, no throw", () => {
  const unknown = ["movie.mkv", "clip.avi", "clip.wmv", "clip.flv", "clip.mts", "no-extension"]; // sanctioned MP3 amendment (D2=YES): song.mp3 removed — it is now supported
  for (const name of unknown) {
    fresh();
    errors.length = 0;
    assert.doesNotThrow(() => {
      mountPlayer(container, { src: `/media/${name}`, title: name }, options);
    }, `${name} is outside the table — reject via onError, never via throw`);
    assert.deepEqual(errors, ["CODEC_UNSUPPORTED"], `${name} ⇒ exactly ONE fixed code from the table (absent-extension boundary included)`);
  }
  assert.equal(unknown.length, 6, "exotic containers and the no-extension boundary all reject through the same code (mp3 supported since D2 amendment — no longer unknown)");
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
  const hits = files.filter((f) => { const text = readSrcWalked(f); return text !== null && /setAttribute\(\s*['"]style['"]/.test(text); });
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

// SEC-D19-01 (security Step19 ACCEPTED e74d7d6b) — SANCTIONED AMENDMENT, recorded: architect pin 0945de9a
// originally included global resolver candidates; the security remediation supersedes that element (remove
// globals, fail closed on bundled only — bundled candidates proven sufficient in every green harness run).
// H1GUARD resolver-candidate pins are amended to MODULE-ONLY candidates: exact amended pins are the three
// presence assertions in the H1GUARD-amended test below (mod, modRecord?.default, modRecord?.Plyr). Current
// src/player.ts createDefaultPlayer shapes pinned ABSENT by SEC-D19-01 (verbatim today, :54 and :59-60):
//   const winRecord = asRecord(typeof window !== "undefined" ? window : null);
//   (globalThis as unknown as Record<string, unknown>).Plyr,
//   winRecord?.Plyr,
test("H1GUARD amended (SEC-D19-01 sanctioned amendment): default-player resolver candidates are MODULE-ONLY — mod, modRecord?.default, modRecord?.Plyr (exact amended pins)", () => {
  const text = readFileSync(join(ROOT, "src", "player.ts"), "utf8");
  assert.match(text, /function createDefaultPlayer/, "resolver under pin exists (non-vacuity)");
  assert.match(text, /const candidates: unknown\[\] = \[\s*mod,/, "amended pin 1: first candidate is the bare bundled module `mod` (require(\"plyr\")) — retained");
  assert.match(text, /modRecord\?\.default,/, "amended pin 2: module candidate modRecord?.default — retained");
  assert.match(text, /modRecord\?\.Plyr,/, "amended pin 3: module candidate modRecord?.Plyr — retained (global candidates are NOT pinned here; absence is SEC-D19-01 below)");
});

test("SEC-D19-01: src/player.ts resolver contains NO globalThis-Plyr access and NO window.Plyr — verbatim current shapes `(globalThis as unknown as Record<string, unknown>).Plyr`, `winRecord?.Plyr`, `typeof window` feeder — fail closed on bundled module candidates only", () => {
  const text = readFileSync(join(ROOT, "src", "player.ts"), "utf8");
  const start = text.indexOf("function createDefaultPlayer");
  const end = text.indexOf("export function mountPlayer", start);
  assert.ok(start >= 0 && end > start, "resolver segment located between createDefaultPlayer and mountPlayer (non-vacuity)");
  const resolver = text.slice(start, end);
  assert.match(resolver, /require\(\s*["']plyr["']\s*\)/, "segment IS the bundled-module resolver (require('plyr') present — non-vacuity)");
  assert.doesNotMatch(resolver, /globalThis\b[^;\n]*\.Plyr/, "NO globalThis-Plyr access in resolver (today's verbatim shape: (globalThis as unknown as Record<string, unknown>).Plyr)");
  assert.doesNotMatch(resolver, /\bwinRecord\?\.\s*Plyr\b/, "NO winRecord?.Plyr candidate in resolver (today's window indirection — the window.Plyr-equivalent shape at :60)");
  assert.doesNotMatch(resolver, /\bwindow\s*\.\s*Plyr\b/, "NO literal window.Plyr in resolver");
  assert.doesNotMatch(resolver, /typeof\s+window\b/, "NO typeof-window feeder in resolver (today's winRecord line at :54 feeds the window candidate — removed with it)");
});

// --- Step 2 RED (plan 984f27ab, architect cabc31dd ACCEPTED; D1=YES D2=YES): H1GUARD / PLAYSEL / MP3ALLOW ---
// playOnSelect (MountOptions) and PlayerLike.play do not exist yet — cast through unknown so typecheck stays
// green while the runtime assertions go RED for the expected reason (playlist.test.ts D3 cast precedent).
function playOptions(counter: { n: number }, playFn?: () => Promise<void> | void | null): MountOptions {
  return {
    ...options,
    playOnSelect: true,
    createPlayer(el: HTMLVideoElement, opts: Record<string, unknown>): PlayerLike {
      cap.el = el;
      cap.opts = opts;
      const stub: Record<string, unknown> = {
        destroy(): void {
          cap.destroys += 1;
        },
      };
      stub.play = (): Promise<void> | void | null => {
        counter.n += 1;
        return playFn ? playFn() : undefined;
      };
      return stub as unknown as PlayerLike;
    },
  } as unknown as MountOptions;
}

test("H1GUARD factory throw: unbinds handlers, removes <video>, emits exactly one onError('PLAYER_INIT_FAILED'), rethrows original; second mount attempt still <=1 video", () => {
  const boom = new Error("stub factory boom");
  let capturedEl: HTMLVideoElement | null = null;
  const throwing: MountOptions = {
    ...options,
    createPlayer(el: HTMLVideoElement): PlayerLike {
      capturedEl = el;
      throw boom;
    },
  };
  let thrown1: unknown = null;
  try {
    mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, throwing);
  } catch (e) {
    thrown1 = e;
  }
  assert.equal(thrown1, boom, "factory throw ⇒ ORIGINAL error rethrown unwrapped (identity)");
  assert.deepEqual(errors, ["PLAYER_INIT_FAILED"], "factory throw ⇒ exactly ONE onError('PLAYER_INIT_FAILED') for this mount");
  assert.equal(videos(), 0, "factory throw ⇒ el.remove() cleanup — ZERO <video> elements remain in container");
  assert.ok(capturedEl !== null, "stub factory received the mounted element before throwing (non-vacuity)");
  const beforeExtra = errors.length;
  Object.defineProperty(capturedEl, "error", { value: { code: 4 }, configurable: true });
  fire(capturedEl as HTMLElement, "error");
  fire(capturedEl as HTMLElement, "ended");
  assert.equal(errors.length, beforeExtra, "guard unbinds BOTH handlers before teardown — post-failure error/ended dispatches are inert (no spurious onError)");
  assert.equal(ended, 0, "post-failure 'ended' never reaches onEnded (ended handler unbound)");
  let thrown2: unknown = null;
  try {
    mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, throwing);
  } catch (e) {
    thrown2 = e;
  }
  assert.equal(thrown2, boom, "second mount attempt also rethrows the original factory error");
  assert.ok(videos() <= 1, "second failed mount still leaves <=1 <video> in container (no accumulation)");
  assert.deepEqual(errors, ["PLAYER_INIT_FAILED", "PLAYER_INIT_FAILED"], "exactly one PLAYER_INIT_FAILED per failed mount — two failed mounts ⇒ two total, never more");
});

test("H1GUARD codec-precheck already reported: unknown extension + throwing factory => ONLY ['CODEC_UNSUPPORTED'] (exactly one total), zero videos, rethrows original", () => {
  const boom = new Error("stub factory boom after codec precheck");
  const throwing: MountOptions = {
    ...options,
    createPlayer(): PlayerLike {
      throw boom;
    },
  };
  let thrown: unknown = null;
  try {
    mountPlayer(container, { src: "/media/movie.mkv", title: "movie.mkv" }, throwing);
  } catch (e) {
    thrown = e;
  }
  assert.equal(thrown, boom, "factory throw after codec precheck ⇒ ORIGINAL error rethrown");
  assert.deepEqual(errors, ["CODEC_UNSUPPORTED"], "reported flag: codec precheck already emitted CODEC_UNSUPPORTED ⇒ guard emits NO second PLAYER_INIT_FAILED (exactly one total)");
  assert.equal(videos(), 0, "factory throw after precheck ⇒ el.remove() cleanup — ZERO <video> remain");
});

test("PLAYSEL playOnSelect:true calls play exactly once after mount and once per switchSource; absent flag => zero calls; stub without play member never throws", () => {
  const counter = { n: 0 };
  const handle: PlayerHandle = mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, playOptions(counter));
  assert.equal(counter.n, 1, "playOnSelect:true ⇒ play called exactly ONCE immediately after successful mount");
  handle.switchSource("/media/two.mp4");
  assert.equal(counter.n, 2, "one switchSource ⇒ exactly one MORE play call");
  handle.switchSource("/media/three.mp4");
  assert.equal(counter.n, 3, "second switchSource ⇒ exactly one MORE play call (once per switch, never deduped)");
  assert.deepEqual(errors, [], "play attempts on a supported mp4 ⇒ zero onError");
  const counter2 = { n: 0 };
  fresh();
  errors.length = 0;
  const absentFlag: MountOptions = {
    ...options,
    createPlayer(el: HTMLVideoElement, opts: Record<string, unknown>): PlayerLike {
      cap.el = el;
      cap.opts = opts;
      const stub: Record<string, unknown> = {
        destroy(): void {
          cap.destroys += 1;
        },
      };
      stub.play = (): void => {
        counter2.n += 1;
      };
      return stub as unknown as PlayerLike;
    },
  };
  mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, absentFlag);
  assert.equal(counter2.n, 0, "playOnSelect absent ⇒ ZERO play calls after mount");
  fresh();
  errors.length = 0;
  const noPlay = {
    ...options,
    playOnSelect: true,
    createPlayer(el: HTMLVideoElement, opts: Record<string, unknown>): PlayerLike {
      cap.el = el;
      cap.opts = opts;
      return {
        destroy(): void {
          cap.destroys += 1;
        },
      };
    },
  } as unknown as MountOptions;
  let noPlayHandle: PlayerHandle | null = null;
  assert.doesNotThrow(() => {
    noPlayHandle = mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, noPlay);
    (noPlayHandle as PlayerHandle).switchSource("/media/two.mp4");
  }, "stub player WITHOUT a play member + playOnSelect:true ⇒ never throws (typeof-guarded no-op)");
  assert.deepEqual(errors, [], "missing play member ⇒ zero onError");
});

test("PLAYSEL play rejection and sync throw are swallowed: no throw, no onError, no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const rejecting = { n: 0 };
    let handle: PlayerHandle | null = null;
    assert.doesNotThrow(() => {
      handle = mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, playOptions(rejecting, () => Promise.reject(new Error("autoplay blocked"))));
    }, "play() returning a rejected promise at mount ⇒ mountPlayer never throws");
    assert.equal(rejecting.n, 1, "rejected-promise stub: play attempted exactly once at mount");
    assert.doesNotThrow(() => {
      (handle as PlayerHandle).switchSource("/media/two.mp4");
    }, "play() rejecting on switchSource ⇒ switchSource never throws");
    assert.equal(rejecting.n, 2, "rejected-promise stub: play attempted exactly once per switchSource");
    fresh();
    errors.length = 0;
    const throwingPlay = { n: 0 };
    let handle2: PlayerHandle | null = null;
    assert.doesNotThrow(() => {
      handle2 = mountPlayer(container, { src: "/media/clip.mp4", title: "clip.mp4" }, playOptions(throwingPlay, () => {
        throw new Error("sync play boom");
      }));
      (handle2 as PlayerHandle).switchSource("/media/two.mp4");
    }, "play() throwing synchronously ⇒ mount and switchSource never throw");
    assert.equal(throwingPlay.n, 2, "sync-throwing stub: play attempted once at mount + once at switch");
    await new Promise<void>((r) => setImmediate(r));
    await new Promise<void>((r) => setImmediate(r));
    assert.deepEqual(errors, [], "play rejection/throw emits NO onError");
    assert.deepEqual(unhandled, [], "play rejection is caught at the seam ⇒ ZERO unhandled rejections observed");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("MP3ALLOW mp3 supported (D2): song.mp3 mounts with ZERO CODEC_UNSUPPORTED and canPlayType consulted with primary MIME 'audio/mpeg'", () => {
  const doc = container.ownerDocument as unknown as { createElement: (tag: string) => unknown };
  const realCreate: (tag: string) => unknown = doc.createElement.bind(doc);
  const seen: string[] = [];
  doc.createElement = (tag: string): unknown => {
    const el = realCreate(tag) as HTMLVideoElement;
    if (tag.toLowerCase() === "video") {
      el.canPlayType = (type: string): CanPlayTypeResult => {
        seen.push(type);
        return type === "audio/mpeg" ? "probably" : "";
      };
    }
    return el;
  };
  mountPlayer(container, { src: "/media/song.mp3", title: "song.mp3" }, options);
  assert.ok(seen.includes("audio/mpeg"), "canPlayType consulted with primary MIME audio/mpeg for an mp3 source");
  assert.deepEqual(errors, [], "mp3 supported ⇒ ZERO CODEC_UNSUPPORTED onError calls");
  assert.equal(videos(), 1, "mp3 mount creates exactly one <video>");
});
