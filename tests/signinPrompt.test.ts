// S1 RED: 8 pinned sign-in-prompt tests, seam absent pre-S2; namespace read (authD3 pattern) => assertion RED, never import error.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { startAuthPopup, type AuthApi, type AuthWin, type Session } from "../src/auth.ts";
import * as authSeam from "../src/auth.ts";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HEADING = "Sign in required", IDLE = "Sign in to browse your Drive library.", PENDING = "Waiting for sign-in...";
const LABEL = "Sign in with Google", REJECTED = "access restricted — invite-only";
type Handle = { element: HTMLElement; button: HTMLButtonElement; reset: (statusText: string) => void };
type Seam = { mountSignInPrompt?: (c: HTMLElement, s: HTMLElement, f: () => Promise<void>) => Handle; signInFailureStatus?: (m: string) => string; SIGNIN_HEADING?: string; SIGNIN_STATUS_IDLE?: string; SIGNIN_STATUS_PENDING?: string; SIGNIN_BUTTON_LABEL?: string; AUTH_REJECTED_MSG?: string };
const seam = authSeam as unknown as Seam; // pinned shape cast: undefined members => assertion RED below, never a load failure
const fresh = (): HTMLElement => parseHTML('<div id="app"></div>').document.querySelector("#app") as HTMLElement;
const flush = (): Promise<void> => new Promise((r) => setImmediate(r)); // drains microtasks; setImmediate never mocked (playlist pattern)
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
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
type Popup = { closed: boolean; location?: { search?: string } };
function authRig(answer: Session | null): { popup: Popup; openCalls: string[]; ctl: { calls: number; answer: Session | null }; onSignIn: () => Promise<void> } {
  const popup: Popup = { closed: false }, openCalls: string[] = [], ctl = { calls: 0, answer };
  const win = new EventTarget() as unknown as AuthWin;
  win.open = (url: string): Popup => { openCalls.push(url); return popup; };
  const api: AuthApi = { me: (): Promise<Session | null> => { ctl.calls += 1; return Promise.resolve(ctl.answer); }, logout: (): Promise<void> => Promise.resolve() };
  return { popup, openCalls, ctl, onSignIn: async (): Promise<void> => { await startAuthPopup(win, api); } }; // REAL startAuthPopup, defaults 1000/30000
}
function mountPrompt(onSignIn: () => Promise<void>): { container: HTMLElement; statusEl: HTMLElement; handle: Handle } {
  const container = fresh(), statusEl = container.ownerDocument.createElement("div");
  assert.equal(typeof seam.mountSignInPrompt, "function", "mountSignInPrompt exported from src/auth.ts (absent pre-S2 => RED by assertion)");
  return { container, statusEl, handle: seam.mountSignInPrompt!(container, statusEl, onSignIn) };
}
test("S1-1 mount: h1 exact, idle status on passed statusEl, exactly one enabled type=button with exact accessible name, appended into container, ZERO sign-in/open before click", () => {
  const r = authRig(null); let signins = 0;
  const { container, statusEl, handle } = mountPrompt(async (): Promise<void> => { signins += 1; await r.onSignIn(); });
  assert.equal(container.querySelector("h1")?.textContent, HEADING, "heading is an h1 with EXACT text 'Sign in required'");
  assert.equal(statusEl.textContent, IDLE, "passed statusEl carries EXACT idle literal on mount");
  const buttons = [...container.querySelectorAll("button")];
  assert.equal(buttons.length, 1, "EXACTLY ONE button rendered");
  const btn = buttons[0] as HTMLButtonElement;
  assert.equal(btn.getAttribute("type"), "button", "native button carries type=button");
  assert.equal(btn.disabled, false, "button starts enabled");
  assert.equal(btn.textContent?.trim(), LABEL, "button accessible name (its text) is EXACTLY 'Sign in with Google'");
  assert.ok(handle.element.contains(btn), "handle.element wraps the rendered button");
  assert.ok(container.contains(handle.element), "prompt element appended into the passed container");
  assert.equal(signins, 0, "ZERO onSignIn invocations before any click");
  assert.deepEqual(r.openCalls, [], "ZERO win.open calls before any click (no auto-popup on mount)");
});

test("S1-2 click: invokes real startAuthPopup exactly once openCalls=[/api/auth/login], button disabled + pending status while pending", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null); let signins = 0;
  const m = mountPrompt(async (): Promise<void> => { signins += 1; await r.onSignIn(); });
  m.handle.button.click(); await flush();
  assert.equal(signins, 1, "ONE click => onSignIn invoked EXACTLY once");
  assert.deepEqual(r.openCalls, ["/api/auth/login"], "real startAuthPopup opened EXACTLY ['/api/auth/login'] once");
  assert.equal(m.handle.button.disabled, true, "button DISABLED while sign-in pending");
  assert.equal(m.statusEl.textContent, PENDING, "status shows EXACT pending literal while pending");
});

test("S1-3 popup-closed rejection at first boundary: exact failure status, button re-enabled same label, second click re-opens (count 2)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null); const m = mountPrompt(r.onSignIn);
  m.handle.button.click(); r.popup.closed = true;
  t.mock.timers.tick(1000); await flush(); // first poll boundary observes closed
  assert.equal(m.statusEl.textContent, "Sign-in failed: auth popup closed. Try again.", "EXACT popup-closed failure status (formatter prefix, no double period)");
  assert.equal(m.handle.button.disabled, false, "button RE-ENABLED after popup-closed rejection (retryable)");
  assert.equal(m.handle.button.textContent?.trim(), LABEL, "button label unchanged after rejection");
  m.handle.button.click();
  assert.equal(r.openCalls.length, 2, "second click RE-INVOKES open (count 2)");
  assert.deepEqual(r.openCalls, ["/api/auth/login", "/api/auth/login"], "both opens are the EXACT relative login path");
});

test("S1-4 timeout rejection (30 ticks, me always null): exact timeout status, button re-enabled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null); const m = mountPrompt(r.onSignIn);
  m.handle.button.click();
  for (let i = 0; i < 30; i++) { t.mock.timers.tick(1000); await flush(); }
  assert.equal(r.ctl.calls, 30, "30 poll ticks ran (me always null) before the timeout boundary rejected");
  assert.equal(m.statusEl.textContent, "Sign-in failed: auth timeout. Try again.", "EXACT timeout failure status");
  assert.equal(m.handle.button.disabled, false, "button RE-ENABLED after timeout (retryable)");
});

test("S1-5 AUTH_REJECTED_MSG rejection: status EXACTLY 'access restricted — invite-only' (verbatim, no prefix), button re-enabled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const r = authRig(null); r.popup.location = { search: "?auth_error=forbidden" };
  const m = mountPrompt(r.onSignIn);
  m.handle.button.click(); t.mock.timers.tick(1000); await flush();
  assert.equal(m.statusEl.textContent, REJECTED, "forbidden rejection renders AUTH_REJECTED_MSG VERBATIM — zero prefix/suffix");
  assert.equal(m.handle.button.disabled, false, "button RE-ENABLED after forbidden rejection");
});

test("S1-6 double-click while pending invokes onSignIn EXACTLY once", () => {
  let signins = 0;
  const m = mountPrompt((): Promise<void> => { signins += 1; return new Promise<void>(() => {}); }); // never settles => stays pending
  m.handle.button.click(); m.handle.button.click();
  assert.equal(signins, 1, "second click while pending invokes ZERO additional onSignIn calls");
  assert.equal(m.handle.button.disabled, true, "button disabled while pending (double-click guard state visible)");
  assert.equal(m.statusEl.textContent, PENDING, "status still the EXACT pending literal after double-click");
});

test("S1-7 formatter pins + main.ts source pins + no-auto-popup absence pin (onFatal slice, single startAuthPopup(, no const signIn) + each bound literal exactly once across src/", () => {
  assert.equal(typeof seam.signInFailureStatus, "function", "signInFailureStatus exported from src/auth.ts");
  assert.deepEqual([seam.SIGNIN_HEADING, seam.SIGNIN_STATUS_IDLE, seam.SIGNIN_STATUS_PENDING, seam.SIGNIN_BUTTON_LABEL], [HEADING, IDLE, PENDING, LABEL], "four bound constants carry EXACT planner literals");
  assert.equal(seam.signInFailureStatus!(REJECTED), REJECTED, "formatter returns AUTH_REJECTED_MSG VERBATIM (no prefix)");
  assert.equal(seam.signInFailureStatus!("auth popup closed"), "Sign-in failed: auth popup closed. Try again.", "formatter prefixes other messages EXACTLY 'Sign-in failed: <msg>. Try again.'");
  assert.equal(seam.signInFailureStatus!("auth timeout"), "Sign-in failed: auth timeout. Try again.", "formatter timeout rendering EXACT");
  const main = readFileSync(join(ROOT, "src", "main.ts"), "utf8");
  assert.ok(main.length >= 50, "src/main.ts is a real file (non-vacuity guard for the absence pins)");
  assert.ok(main.includes("mountSignInPrompt(promptHost"), "prompt mounts on promptHost (above player), never on the browse slot");
  assert.ok(!main.includes("mountSignInPrompt(slot"), "prompt is NEVER mounted into slot");
  assert.match(main, /append\([^)]*promptHost[^)]*status[^)]*box/, "append order promptHost,status,box — prompt above the .player box");
  assert.ok(main.includes(".reset("), "boot-failure reset wiring present (.reset()");
  assert.ok(main.includes("promptHost.replaceChildren()"), "prompt dismiss/clear via promptHost.replaceChildren()");
  assert.match(main, /popupAuthError\(window\.location\.search\)/, "forbidden boot branch popupAuthError(window.location.search) preserved");
  assert.match(main, /403|FORBIDDEN/, "403 branch preserved");
  assert.match(main, /401|AUTH_REQUIRED/, "401 branch preserved");
  const onStart = main.indexOf("const onFatal"), onEnd = main.indexOf("};", onStart), slice = main.slice(onStart, onEnd);
  assert.ok(onStart >= 0 && onEnd > onStart, "onFatal slice locatable (const onFatal ... next };");
  assert.ok(slice.includes("showSignInPrompt()"), "401 branch mounts the prompt via showSignInPrompt()");
  assert.ok(!slice.includes("startAuthPopup("), "ABSENCE PIN: onFatal NEVER initiates a popup directly (gesture-only sign-in)");
  assert.equal((main.match(/startAuthPopup\(/g) ?? []).length, 1, "EXACTLY ONE startAuthPopup( in main.ts (inside the click callback only)");
  assert.doesNotMatch(main, /const signIn\b/, "old auto-popup function 'const signIn' deleted");
  const allSrc = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts")).map((f) => readSrcWalked(f)).filter((t): t is string => t !== null).join("\n");
  for (const lit of [HEADING, IDLE, PENDING, LABEL, REJECTED]) assert.equal(allSrc.split(lit).length - 1, 1, `bound literal occurs EXACTLY ONCE across src/ (single-source): ${lit}`);
});

test("S1-8 awaiting-boot: onSignIn resolves => button STILL disabled + pending status; reset(IDLE) => enabled idle status; click invokes second time (count 2)", async () => {
  let signins = 0;
  const m = mountPrompt((): Promise<void> => { signins += 1; return Promise.resolve(); });
  m.handle.button.click(); await flush();
  assert.equal(signins, 1, "first click invoked onSignIn EXACTLY once");
  assert.equal(m.handle.button.disabled, true, "awaiting-boot: button STILL disabled after onSignIn RESOLVES (caller must dismiss/reset)");
  assert.equal(m.statusEl.textContent, PENDING, "awaiting-boot: status STILL the EXACT pending literal after resolution");
  assert.equal(typeof m.handle.reset, "function", "handle.reset exported on the prompt handle");
  m.handle.reset(IDLE);
  assert.equal(m.handle.button.disabled, false, "reset(IDLE) RE-ENABLES the button (retryable after boot failure)");
  assert.equal(m.statusEl.textContent, IDLE, "reset renders the caller-supplied EXACT idle status");
  m.handle.button.click();
  assert.equal(signins, 2, "click after reset invokes onSignIn a SECOND time (count 2)");
});

test("S1-9 C1 boot-success generation guard: let promptGen = 0, boot captures const bootGen = promptGen and dismisses only under bootGen === promptGen, promptGen++ >= 2 (mount + attempt)", () => {
  const main = readFileSync(join(ROOT, "src", "main.ts"), "utf8");
  assert.ok(main.length >= 50, "src/main.ts is a real file (non-vacuity guard)");
  assert.ok(main.includes("let promptGen = 0"), "generation token declared: let promptGen = 0");
  const bootStart = main.indexOf("const boot"), bootEnd = main.indexOf("popupAuthError", bootStart);
  assert.ok(bootStart >= 0 && bootEnd > bootStart, "boot slice locatable (const boot ... popupAuthError branch)");
  const bootSlice = main.slice(bootStart, bootEnd);
  assert.ok(bootSlice.includes("const bootGen = promptGen"), "boot captures const bootGen = promptGen at entry");
  assert.ok(bootSlice.includes("bootGen === promptGen"), "boot-success dismiss guarded by bootGen === promptGen");
  const captureIdx = bootSlice.indexOf("const bootGen = promptGen"), guardIdx = bootSlice.indexOf("bootGen === promptGen"), dismissIdx = bootSlice.indexOf("dismissSignInPrompt()");
  assert.ok(captureIdx >= 0 && guardIdx > captureIdx, "bootGen capture precedes the generation guard inside boot slice");
  assert.ok(dismissIdx > guardIdx, "dismissSignInPrompt() inside boot slice occurs AFTER the bootGen === promptGen guard (guarded, not unconditional)");
  assert.ok((main.match(/promptGen\+\+/g) ?? []).length >= 2, "promptGen++ occurs >= 2 times in main.ts (mount/showSignInPrompt + each onSignIn attempt)");
});

test("S1-10 C1 403 signingIn guard: onFatal 403 branch dismisses only under if (!signingIn) before dismissSignInPrompt()", () => {
  const main = readFileSync(join(ROOT, "src", "main.ts"), "utf8");
  assert.ok(main.length >= 50, "src/main.ts is a real file (non-vacuity guard)");
  const onStart = main.indexOf("const onFatal"), onEnd = main.indexOf("};", onStart), slice = main.slice(onStart, onEnd);
  assert.ok(onStart >= 0 && onEnd > onStart, "onFatal slice locatable (const onFatal ... next };)");
  const idx403 = slice.indexOf("403");
  assert.ok(idx403 >= 0, "403 handling present inside onFatal slice");
  const after = slice.slice(idx403, idx403 + 300);
  assert.ok(after.includes("if (!signingIn)"), "403 branch gated by if (!signingIn) within 300 chars after 403");
  const guardIdx = after.indexOf("if (!signingIn)"), dismissIdx = after.indexOf("dismissSignInPrompt()");
  assert.ok(dismissIdx >= 0, "dismissSignInPrompt() present in 403 branch window");
  assert.ok(guardIdx >= 0 && guardIdx < dismissIdx, "if (!signingIn) precedes dismissSignInPrompt() in 403 branch (guarded, not unconditional)");
});
