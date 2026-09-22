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
