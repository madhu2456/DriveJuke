import "plyr/dist/plyr.css"; // ui-ux T8 carry: LOCAL plyr CSS rides the bundle into dist/drivejuke.css (never an app.css @import)
// DriveJuke boot — T10 composition root (plan 419): list → queue → mount → playbackState → keys → auth.
// Step-0 selection flow: the ONE queue.enqueue( per media selection lives inside mountBrowse's frozen T7 handler
// (src/ui.ts); this root binds ONLY the dp:track fan-out — NEVER an enqueue-on-dp:track handler (it would loop).
import { listFolder, type FileItem } from "./api.ts";
import { startAuthPopup, popupAuthError, AUTH_REJECTED_MSG, SIGNIN_STATUS_IDLE, mountSignInPrompt, type AuthApi, type Session, type SignInPromptHandle } from "./auth.ts";
import { bindKeys } from "./input.ts";
import { attachPlaybackState, type KeyValueStore } from "./playbackState.ts";
import { mountPlayer, type PlayerHandle } from "./player.ts";
import { renderPlaylist } from "./playlist.ts";
import { queue } from "./queue.ts";
import { mountBrowse } from "./ui.ts";

// plan §0 "accurate unsupported message": onError code → honest human text (the first-wins gate renders ONE per track)
const TEXT: Record<string, string> = {
  CODEC_UNSUPPORTED: "unsupported media: this container or codec is not supported", MEDIA_ERR_ABORTED: "media loading was aborted", MEDIA_ERR_NETWORK: "network error while loading the media",
  MEDIA_ERR_DECODE: "the media could not be decoded", MEDIA_ERR_SRC_NOT_SUPPORTED: "unsupported media source: this file cannot be played",
  PLAYER_INIT_FAILED: "the player could not be started",
};

/** F2 mirror of the T9 pick handler: a literal non-empty item.src wins, else the same-origin proxy path. */
const srcOf = (it: FileItem): string => { const s = (it as { src?: unknown }).src; return typeof s === "string" && s !== "" ? s : `/api/files/${encodeURIComponent(it.id)}`; };

const app = document.getElementById("app");
if (app === null) throw new Error("missing #app mount root"); // fail-fast: the T6 shell pins exactly one #app
const box = document.createElement("div"), status = document.createElement("div"), panel = document.createElement("div"), slot = document.createElement("div"), promptHost = document.createElement("div"), bar = document.createElement("div"), nowPlaying = document.createElement("div"), hint = document.createElement("div");
const prevBtn = document.createElement("button"), nextBtn = document.createElement("button");
box.className = "player"; // .player CSS reservation (aspect-ratio) holds the layout before the lazy first mount
status.setAttribute("role", "status"); // a11y ADV-1: ONE status element carries boot/auth/player failures
promptHost.className = "signin-host";
bar.className = "player-bar";
prevBtn.type = "button"; prevBtn.textContent = "Previous"; prevBtn.setAttribute("aria-label", "Previous track"); prevBtn.addEventListener("click", () => queue.prev());
nextBtn.type = "button"; nextBtn.textContent = "Next"; nextBtn.setAttribute("aria-label", "Next track"); nextBtn.addEventListener("click", () => queue.next());
prevBtn.disabled = true;
nextBtn.disabled = true;
nowPlaying.className = "now-playing"; nowPlaying.textContent = ""; nowPlaying.tabIndex = -1;
hint.className = "shortcut-hint"; hint.textContent = "Press n for next track and p for previous track";
bar.append(prevBtn, nextBtn, nowPlaying, hint);
app.append(promptHost, status, box, bar, panel, slot); // prompt host + status + player box + player bar + playlist panel (aria-live) + browse slot

const items: FileItem[] = []; // ruling ① ordered mirror — src/queue.ts exposes NO items accessor (O(1) index reads)
let handle: PlayerHandle | null = null; // lazy FIRST-selection mount: an empty boot src would spuriously fire CODEC_UNSUPPORTED
let errorShown = false; // FIRST-WINS per track: the first onError renders; follow-on codes are ignored until dp:track
let signingIn = false; // ONE sign-in attempt at a time — repeated 401s never stack popups
const show = (text: string): void => { status.textContent = text; }; // textContent only — H-02 inert rendering
const store: KeyValueStore = { get: (k) => localStorage.getItem(k), set: (k, v) => { localStorage.setItem(k, v); } }; // F6 adapter
const keyFor = (): string => `dp:resume:${items[queue.index]?.id ?? ""}`; // DB-3 prefix, file-id-keyed via O(1) index lookup
const onPlayerError = (code: string): void => { if (!errorShown) { errorShown = true; show(TEXT[code] ?? `${code}: playback failed`); } };

window.addEventListener("dp:track", (ev) => {
  const d = (ev as CustomEvent<{ item: FileItem; index: number }>).detail;
  items[d.index] = d.item; // enqueues arrive in order (0,1,2…) ⇒ the mirror stays dense; queue state is already mutated
  errorShown = false; // the new track re-arms the first-wins error gate
  const focusInPanel = panel.contains(document.activeElement);
  renderPlaylist(panel, items, d.index, (i) => queue.jump(i)); // (c) highlight re-render on EVERY track change (enqueue / next / prev)
  if (focusInPanel) panel.querySelectorAll("button")[d.index]?.focus();
  nowPlaying.textContent = d.item.name; // every track, before the mount guard below
  const activeBar = document.activeElement === prevBtn ? prevBtn : document.activeElement === nextBtn ? nextBtn : null;
  prevBtn.disabled = d.index <= 0;
  nextBtn.disabled = d.index >= queue.length - 1;
  if (activeBar !== null && activeBar.disabled) nowPlaying.focus();
  if (handle !== null) return; // subsequent tracks: playbackState's OWN dp:track listener performs switchSource
  try {
    handle = mountPlayer(box, { src: srcOf(d.item), title: d.item.name }, { onEnded: () => queue.next(), onError: onPlayerError, playOnSelect: true });
  } catch { // guard already reported via onError (PLAYER_INIT_FAILED, first-wins) — no second render
    handle = null; return;
  }
  attachPlaybackState(handle, store, keyFor, window); // perf-T9 attach-once, AFTER mount — never per track/render
});
bindKeys(window, { onNext: () => queue.next(), onPrev: () => queue.prev() }); // N/P advance + clamp (plan 424)
renderPlaylist(panel, [], -1, (i) => queue.jump(i)); // arm the aria-live panel at boot: "No tracks" until the first selection
const api: AuthApi = { me: async (): Promise<Session | null> => { const r = await fetch("/api/auth/me"); return r.ok ? ((await r.json()) as Session) : null; }, logout: async (): Promise<void> => { await fetch("/api/auth/logout", { method: "POST" }); } }; // 401 ⇒ null behind the seam; C-19: logout is POST (state-changing)

const onFatal = (err: unknown): void => { // A-1 router: boot/async rejections land in the role=status renderer
  const msg = err instanceof Error ? err.message : String(err);
  if (/401|AUTH_REQUIRED/.test(msg)) {
    if (signInHandle !== null && !signingIn && signInHandle.button.disabled) signInHandle.reset(SIGNIN_STATUS_IDLE);
    else showSignInPrompt();
    return;
  } // api.ts carries `HTTP 401` on the MESSAGE (there is no .status)
  if (/403|FORBIDDEN/.test(msg)) { if (!signingIn) dismissSignInPrompt(); show(AUTH_REJECTED_MSG); return; } // T12-D3 F1(iii): api.ts carries `HTTP 403` on the MESSAGE — stale-session defense-in-depth, shared literal
  if (signInHandle !== null && !signingIn && signInHandle.button.disabled) signInHandle.reset(msg);
  else show(msg);
};
let signInHandle: SignInPromptHandle | null = null;
let promptGen = 0;
const onSignIn = async (): Promise<void> => {
  if (signingIn) return;
  promptGen++;
  signingIn = true;
  try { await startAuthPopup(window, api); } finally { signingIn = false; }
  boot();
};
const showSignInPrompt = (): void => {
  if (signInHandle !== null) return;
  promptHost.replaceChildren();
  signInHandle = mountSignInPrompt(promptHost, status, onSignIn);
  promptGen++;
};
const dismissSignInPrompt = (): void => { signInHandle = null; promptHost.replaceChildren(); };
const boot = (): void => {
  const bootGen = promptGen;
  void listFolder() // composition LIST step (plan 419), doubling as the auth gate (unauthenticated ⇒ HTTP 401 throw)
    .then(() => { if (bootGen === promptGen) { dismissSignInPrompt(); show(""); } const root = document.createElement("div"); slot.replaceChildren(root); mountBrowse(root); }) // fresh child per mount: click listeners never stack
    .catch(onFatal);
};
window.addEventListener("unhandledrejection", (ev) => { ev.preventDefault(); onFatal(ev.reason); }); // nav-time 401s route to the same prompt
const rejectedBoot = popupAuthError(window.location.search); // T12-D3 F1(ii): popup at /?auth_error=forbidden ⇒ suppression (boot() would 401 ⇒ NESTED sign-in chain)
if (rejectedBoot !== null) show(rejectedBoot); else boot(); // initial list probe: 401 ⇒ sign-in popup, success ⇒ mountBrowse
