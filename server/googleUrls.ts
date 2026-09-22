import type { AppConfig } from "./config.ts";

/** H-04/B-03: media-download URL built via new URL() + searchParams.set — the id can ONLY land in the pathname (never query/fragment), alt=media is the sole query param. */
export function buildFileUrl(base: string, fileId: string): URL {
  const u = new URL(base);
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/drive/v3/files/${encodeURIComponent(fileId)}`;
  u.search = "";
  u.searchParams.set("alt", "media");
  return u;
}

/** B-03 call site #4 of four: token endpoint as a URL object — carries the C-06 default/non-default seam from cfg.googleTokenUrl. */
export function buildTokenUrl(cfg: AppConfig): URL {
  return new URL(cfg.googleTokenUrl);
}

/** B-05/M5 predicate tail: trashed=false + mimeType clause (folders + video/* + audio/*) — N-02: Google-native Docs/Sheets/Slides and shortcuts are excluded, export-only by design. */
const LIST_MIME = `trashed=false and (mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'video/' or mimeType contains 'audio/')`;

/** M5 hostile-name escaping: backslash FIRST (so quote escapes are never double-mangled), then `'` ⇒ `\'`, then CR/LF stripped — never a raw newline byte upstream. */
function escapeNameValue(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/[\r\n]/g, "");
}

/** T4 files.list builder (co-owned T3/T4, M2): folderId present ⇒ parents clause; absent ⇒ SAME predicate MINUS parents — the C-02 flat whole-library branch, NEVER a 'root' sentinel.
 * N-10 flat / N-12 quota: one page per request (pageSize/pageToken via searchParams.set), the server never loops pages itself. */
export function buildListUrl(cfg: AppConfig, opts: { folderId?: string; q?: string; pageSize?: number; pageToken?: string }): URL {
  const u = new URL(cfg.googleApiBase);
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/drive/v3/files`;
  u.search = "";
  const base = opts.folderId === undefined ? LIST_MIME : `'${opts.folderId}' in parents and ${LIST_MIME}`;
  u.searchParams.set("q", opts.q === undefined ? base : `${base} and name contains '${escapeNameValue(opts.q)}'`);
  if (opts.pageSize !== undefined) u.searchParams.set("pageSize", String(opts.pageSize));
  if (opts.pageToken !== undefined) u.searchParams.set("pageToken", opts.pageToken);
  return u;
}
