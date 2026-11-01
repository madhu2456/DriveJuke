// T10 auth popup (plan 426-427, M-05): ONE relative win.open("/api/auth/login") (server 302 → Google; DB-2 Option A, no GIS script);
// /api/auth/me polls FIRST at t=1000 then every pollMs (count = floor(elapsed/pollMs)); success resolves with THE Session and STOPS;
// the timeout tick IS the final recheck (call #30 AT 30000 ms) then rejects "auth timeout"; popup.closed is observed ONLY at poll
// boundaries ⇒ "popup closed" (distinct, never conflated, NO synchronous watcher); "focus" ⇒ immediate me() with ZERO timer advance.
export interface Session { email: string; } // exactly the /api/auth/me envelope (server/routes/auth.ts:79)
export interface AuthApi { me(): Promise<Session | null>; logout(): Promise<void>; } // null = 401/AUTH_REQUIRED behind the seam
export interface AuthOpts { pollMs?: number; timeoutMs?: number; } // ALL optional — defaults 1000 ms / 30000 ms
export type AuthWin = EventTarget & { open(url: string): { closed: boolean } | null }; // node EventTarget + popup seam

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
