// T10 auth popup (plan 426-427, M-05): ONE relative win.open("/api/auth/login") (server 302 → Google; DB-2 Option A, no GIS script);
// /api/auth/me polls FIRST at t=1000 then every pollMs (count = floor(elapsed/pollMs)); success resolves with THE Session and STOPS;
// the timeout tick IS the final recheck (call #30 AT 30000 ms) then rejects "auth timeout"; popup.closed is observed ONLY at poll
// boundaries ⇒ "popup closed" (distinct, never conflated, NO synchronous watcher); "focus" ⇒ immediate me() with ZERO timer advance.
// T12-D3 rejection boundary (F1/B1): guarded popup.location.search read at EVERY poll boundary — same-origin ?auth_error=forbidden rejects ≤1 tick, cross-origin SecurityError is caught and polling continues.
export const AUTH_REJECTED_MSG = "access restricted — invite-only"; // T12-D3 ONE literal: popup doc, parent show()/onFatal, tests (DoD single-source, grep src/ = 1)
/** T12-D3 F1 parser: same-origin ?auth_error=forbidden ⇒ AUTH_REJECTED_MSG; "" / any other search ⇒ null (no false rejection). */
export function popupAuthError(search: string): string | null {
  return new URLSearchParams(search).get("auth_error") === "forbidden" ? AUTH_REJECTED_MSG : null;
}
export interface Session { email: string; } // exactly the /api/auth/me envelope (server/routes/auth.ts:79)
export interface AuthApi { me(): Promise<Session | null>; logout(): Promise<void>; } // null = 401/AUTH_REQUIRED behind the seam
export interface AuthOpts { pollMs?: number; timeoutMs?: number; } // ALL optional — defaults 1000 ms / 30000 ms
export interface PopupSeam { closed: boolean; location?: { search?: string } } // OPTIONAL location ⇒ existing node rigs ({ closed: false }) stay assignable — zero T10 pin flips
export type AuthWin = EventTarget & { open(url: string): PopupSeam | null }; // node EventTarget + popup seam (T12-D3: location carries the rejection search)

export function startAuthPopup(win: AuthWin, api: AuthApi, opts?: AuthOpts): Promise<Session> {
  const pollMs = opts?.pollMs ?? 1000, timeoutMs = opts?.timeoutMs ?? 30000;
  const popup = win.open("/api/auth/login"); // EXACTLY one argument — relative, origin-free (zero URLs)
  return new Promise<Session>((resolve, reject) => {
    let settled = false, ticks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer); // settle ALWAYS stops the cadence — zero further me() calls
      win.removeEventListener("focus", onFocus); // teardown: no listener outlives one sign-in attempt
      action();
    };
    const onFocus = (): void => {
      if (settled) return; // immediate recheck at ZERO timer advance; the pending cadence timer stays armed
      void api.me().then((s) => { if (s !== null) finish(() => resolve(s)); }, () => { /* transient /me failure: the armed cadence still owns detection */ });
    };
    const run = async (): Promise<void> => {
      if (settled) return;
      if (popup === null || popup.closed) { finish(() => reject(new Error("auth popup closed"))); return; } // boundary-only detection
      let search = "";
      try { search = popup?.location?.search ?? ""; } catch { /* B1 cross-origin SecurityError: popup still on Google — not yet redirected; poll continues */ }
      const rejected = popupAuthError(search); // boundary-only detection — same cadence philosophy as closed
      if (rejected !== null) { const err = new Error(rejected); err.name = ""; finish(() => reject(err)); return; } // finish() clears the timer ⇒ parent STOPS now; name="" ⇒ String(err) === msg EXACT (R7) while .message carries the shared literal (R8/onFatal)
      ticks += 1;
      let s: Session | null = null;
      try { s = await api.me(); } catch { s = null; } // transient /me failure = "not yet signed in" — cadence unchanged
      if (settled) return;
      if (s !== null) finish(() => resolve(s));
      else if (ticks * pollMs >= timeoutMs) finish(() => reject(new Error("auth timeout"))); // tick #30 IS the final recheck
      else timer = setTimeout(() => { void run(); }, pollMs);
    };
    win.addEventListener("focus", onFocus);
    timer = setTimeout(() => { void run(); }, pollMs); // FIRST me() lands at t=pollMs — never synchronously at start
  });
}

export const SIGNIN_HEADING = "Sign in required";
export const SIGNIN_STATUS_IDLE = "Sign in to browse your Drive library.";
export const SIGNIN_STATUS_PENDING = "Waiting for sign-in...";
export const SIGNIN_BUTTON_LABEL = "Sign in with Google";
/** Failure status for a rejected sign-in attempt: the shared rejected message verbatim, else prefixed retry copy. */
export function signInFailureStatus(message: string): string {
  return message === AUTH_REJECTED_MSG ? AUTH_REJECTED_MSG : `Sign-in failed: ${message}. Try again.`;
}
export interface SignInPromptHandle { element: HTMLElement; button: HTMLButtonElement; reset(statusText: string): void; }
/**
 * Mount the in-page sign-in prompt into `container` (caller guarantees it is empty) and set the idle status
 * on `statusEl`. On resolution only the internal pending flag clears — the button stays disabled and the
 * status stays pending (awaiting-boot state): the caller MUST then dismiss the prompt or call `reset()`.
 */
export function mountSignInPrompt(container: HTMLElement, statusEl: HTMLElement, onSignIn: () => Promise<void>): SignInPromptHandle {
  const doc = container.ownerDocument;
  const element = doc.createElement("div");
  element.className = "signin-prompt";
  const heading = doc.createElement("h1");
  heading.className = "signin-heading";
  heading.textContent = SIGNIN_HEADING;
  const button = doc.createElement("button");
  button.className = "signin-button";
  button.setAttribute("type", "button");
  button.textContent = SIGNIN_BUTTON_LABEL;
  element.append(heading, button);
  container.append(element);
  statusEl.textContent = SIGNIN_STATUS_IDLE;
  let pending = false;
  button.addEventListener("click", () => {
    if (pending) return; // double-click guard (the disabled attribute is the second guard)
    pending = true;
    button.disabled = true;
    statusEl.textContent = SIGNIN_STATUS_PENDING;
    let attempt: Promise<void>;
    try { attempt = onSignIn(); } catch (err) { attempt = Promise.reject(err); }
    void attempt.then(
      () => { pending = false; }, // awaiting-boot (see doc comment): button/status unchanged
      (err: unknown) => {
        pending = false;
        const msg = err instanceof Error ? err.message : String(err);
        statusEl.textContent = signInFailureStatus(msg);
        button.disabled = false;
        button.focus(); // restore focus dropped when the focused button was disabled
      },
    );
  });
  return {
    element,
    button,
    reset(statusText: string): void {
      pending = false;
      button.disabled = false;
      statusEl.textContent = statusText; // caller-supplied status; no focus move (not user-initiated)
    },
  };
}
