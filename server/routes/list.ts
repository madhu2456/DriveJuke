import type { NextFunction, Request, Response as ExpressResponse } from "express";
import { Router } from "express";
import type { AppConfig } from "../config.ts";
import { buildListUrl } from "../googleUrls.ts";
import { createLogger } from "../logger.ts";
import { requireAuth } from "../middleware/requireAuth.ts";
import type { GetAccessToken } from "../proxyRange.ts";

/** H-04 folderId gate: ≥5 chars, base64url/dash charset — the 4-char string 'root' can NEVER be a sentinel, it fails here ⇒ 400 (C-02). */
const FOLDER_ID_RE = /^[A-Za-z0-9_-]{5,}$/;
/** H-04 pageToken gate: full Drive token charset (A-Za-z0-9_+/=-), 1..1024 chars. */
const PAGE_TOKEN_RE = /^[A-Za-z0-9_+/=-]{1,1024}$/;
/** m11 pageSize gate: integer digits only — negative/non-numeric ⇒ 400 before any upstream dispatch. */
const PAGE_SIZE_RE = /^\d+$/;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const log = createLogger(); // M-06 single logger — tokens are never log fields

/** C-08 ordering gate: mounted AFTER requireAuth (unauth ⇒ 401 even for malformed folderId, ZERO upstream); auth + malformed ⇒ 400 {error:"bad_request"}. */
function validateFolderId(req: Request, res: ExpressResponse, next: NextFunction): void {
  const fid = req.params.folderId;
  if (typeof fid !== "string" || !FOLDER_ID_RE.test(fid)) { res.status(400).json({ error: "bad_request" }); return; }
  next();
}

/** Query gate shared by BOTH list routes (m11 BVA via the shared handler): validated folderId/q/pageToken + clamped pageSize stashed on res.locals BEFORE any upstream dispatch. */
function validateListQuery(req: Request, res: ExpressResponse, next: NextFunction): void {
  const q = req.query as Record<string, unknown>;
  const fail = (): void => { res.status(400).json({ error: "bad_request" }); };
  let folderId: string | undefined;
  if (q.folderId !== undefined) {
    if (typeof req.params.folderId === "string") { fail(); return; } // LOW#3: ANY query folderId on the path-scoped route ⇒ unambiguous 400, ZERO upstream — never a silent path-wins conflict
    if (typeof q.folderId !== "string" || !FOLDER_ID_RE.test(q.folderId)) { fail(); return; }
    folderId = q.folderId;
  }
  let pageToken: string | undefined;
  if (q.pageToken !== undefined) {
    if (typeof q.pageToken !== "string" || !PAGE_TOKEN_RE.test(q.pageToken)) { fail(); return; }
    pageToken = q.pageToken;
  }
  let search: string | undefined;
  if (q.q !== undefined) {
    if (typeof q.q !== "string") { fail(); return; }
    search = q.q.trim() === "" ? undefined : q.q; // LOW#4: empty/whitespace-only q ⇒ ABSENT (buildListUrl then omits the name contains clause)
  }
  let pageSize = DEFAULT_PAGE_SIZE; // missing ⇒ 50 default
  if (q.pageSize !== undefined) {
    if (typeof q.pageSize !== "string" || !PAGE_SIZE_RE.test(q.pageSize)) { fail(); return; } // negative/non-numeric ⇒ 400, zero upstream
    const n = Number(q.pageSize);
    pageSize = n === 0 ? DEFAULT_PAGE_SIZE : Math.min(n, MAX_PAGE_SIZE); // m11 BVA: 0⇒50, >100⇒100, 1..100 passthrough
  }
  res.locals.list = { folderId, q: search, pageSize, pageToken };
  next();
}

/** C-02 shared handleList: ONE upstream files.list per client request (no server-side page loop; nextPageToken passed through verbatim),
 * strict body schema `{files:[{id,name,mimeType,size?}],nextPageToken?}` — upstream extra keys stripped, `size` kept as a Drive decimal STRING (C-13), malformed entries dropped. */
export function handleList(deps: { getAccessToken?: GetAccessToken }): (req: Request, res: ExpressResponse) => Promise<void> {
  return async (req, res) => {
    const cfg = req.app.get("cfg") as AppConfig | undefined;
    if (!cfg || typeof deps.getAccessToken !== "function") { res.status(500).json({ error: "INTERNAL_ERROR" }); return; } // C-07 wiring guard (defensive entrypoint validation)
    const list = res.locals.list as { folderId?: string; q?: string; pageSize?: number; pageToken?: string };
    const opts = { ...list, folderId: typeof req.params.folderId === "string" ? req.params.folderId : list.folderId }; // path param (narrowed: Express 5 params are string|string[]) wins on the folder route; query param serves the collection route
    let token: string;
    try { token = await deps.getAccessToken(); } catch (err) { log.warn("list_token_failed", { reason: err instanceof Error ? err.message : String(err) }); res.status(401).json({ error: "AUTH_REQUIRED" }); return; } // fail closed, ZERO upstream
    let up: Response;
    try { up = await fetch(buildListUrl(cfg, opts), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }); } catch (err) { log.warn("list_upstream_failed", { reason: err instanceof Error ? err.message : String(err) }); res.status(502).json({ error: "UPSTREAM_ERROR" }); return; }
    if (up.status === 401) {
      // M4 mirror: exactly ONE silent retry — the SECOND getAccessToken() call (H-01 single-flight bounds it, no stampede); success ⇒ listing, persistent 401/refresh failure ⇒ 401 AUTH_REQUIRED (T7 sign-in vocab), NEVER a retry loop.
      try { await up.body?.cancel(); } catch (err) { log.warn("list_discard_failed", { reason: err instanceof Error ? err.message : String(err) }); }
      try { token = await deps.getAccessToken(); } catch (err) { log.warn("list_token_failed", { reason: err instanceof Error ? err.message : String(err) }); res.status(401).json({ error: "AUTH_REQUIRED" }); return; }
      try { up = await fetch(buildListUrl(cfg, opts), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }); } catch (err) { log.warn("list_upstream_failed", { reason: err instanceof Error ? err.message : String(err) }); res.status(502).json({ error: "UPSTREAM_ERROR" }); return; }
      if (up.status === 401) { try { await up.body?.cancel(); } catch (err) { log.warn("list_discard_failed", { reason: err instanceof Error ? err.message : String(err) }); } res.status(401).json({ error: "AUTH_REQUIRED" }); return; }
    }
    if (up.status < 200 || up.status >= 300) {
      // M-01 policy mirrored: status preserved, synthesized {error} body — raw Google error bodies NEVER forwarded.
      try { await up.body?.cancel(); } catch (err) { log.warn("list_discard_failed", { reason: err instanceof Error ? err.message : String(err) }); }
      res.status(up.status).json({ error: up.statusText || "UPSTREAM_ERROR" });
      return;
    }
    let data: unknown;
    try { data = await up.json(); } catch (err) { log.warn("list_parse_failed", { reason: err instanceof Error ? err.message : String(err) }); res.status(502).json({ error: "UPSTREAM_ERROR" }); return; }
    const payload = (data ?? {}) as { files?: unknown; nextPageToken?: unknown };
    const files: Array<{ id: string; name: string; mimeType: string; size?: string }> = [];
    for (const raw of Array.isArray(payload.files) ? payload.files : []) {
      const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      if (typeof f.id !== "string" || typeof f.name !== "string" || typeof f.mimeType !== "string") continue; // strict C-13: drop malformed entries, never forward upstream shape
      files.push({ id: f.id, name: f.name, mimeType: f.mimeType, ...(typeof f.size === "string" ? { size: f.size } : {}) });
    }
    const body: { files: typeof files; nextPageToken?: string } = { files };
    if (typeof payload.nextPageToken === "string") body.nextPageToken = payload.nextPageToken;
    res.json(body);
  };
}

/** T4 list router — C-02 (lane: second route, no 'root' sentinel):
 * - `GET /api/folders/:folderId/files` (path folderId) and `GET /api/files` (optional folderId query ⇒ per-folder; absent ⇒ flat whole-library default view) share ONE handler and ONE buildListUrl.
 * - requireAuth BEFORE folderId/query validation on BOTH routes (C-08: unauth ⇒ 401 zero upstream even for malformed params).
 * - M-10: `q` + folderId = filter names within that folder; `q` WITHOUT folderId = whole-library search served here (the route exists).
 * - N-10: flat — folder route single level, folderless route flat; no recursion. N-12: files.list ≈100 units/request (5/metadata read), event-driven only — NO polling.
 * - C-02 route disjointness (structural fact): Express 5/path-to-regexp matches segment-by-segment, so `GET /api/files` (0 trailing segments) and `GET /api/files/:fileId` (1 trailing segment) are disjoint patterns — registration order between them cannot shadow. n6/N-05 invariant: API routes stay registered before static middleware (static last, T5). */
export function createListRouter(deps: { getAccessToken?: GetAccessToken }): Router {
  const router = Router();
  router.get("/api/folders/:folderId/files", requireAuth, validateFolderId, validateListQuery, handleList(deps));
  router.get("/api/files", requireAuth, validateListQuery, handleList(deps));
  return router;
}
