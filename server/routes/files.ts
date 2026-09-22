import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth.ts";
import { proxyRange, type GetAccessToken } from "../proxyRange.ts";

/** H-04: ≥5 chars, base64url charset only — Express decodes %2F/?/quote/newline payloads BEFORE this gate, so validation runs on the decoded id. */
const FILE_ID_RE = /^[A-Za-z0-9_-]{5,}$/;

/** C-08 gate ordering: mounted AFTER requireAuth (unauth ⇒ 401 even for malformed ids, ZERO upstream); auth + invalid id ⇒ 400 {error:"bad_request"}, zero upstream. */
export function validateFileId(req: Request, res: Response, next: NextFunction): void {
  const fileId = req.params.fileId;
  if (typeof fileId !== "string" || !FILE_ID_RE.test(fileId)) { res.status(400).json({ error: "bad_request" }); return; }
  next();
}

/** C-08 pinned: router.get("/api/files/:fileId", requireAuth, validateFileId, handler). NO /api/files collection route here — T4 owns it (404 preserved at T3). */
export function createFilesRouter(deps: { getAccessToken?: GetAccessToken }): Router {
  const router = Router();
  router.get("/api/files/:fileId", requireAuth, validateFileId, async (req, res) => {
    // validateFileId (immediately above) guaranteed a decoded string id before next(); the cast only narrows Express 5's string|string[] params union.
    await proxyRange(req, res, req.params.fileId as string, deps.getAccessToken);
  });
  return router;
}
