import type { NextFunction, Request, Response } from "express";
import { verifySession } from "../session.ts";

/** Cookie-header parser shared with routes/auth.ts (no cookie-parser dependency). */
export function readCookie(header: string | undefined, name: string): string {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/** N-13/F5: HMAC valid AND exp > now (defense-in-depth: non-number exp fails closed) else 401. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const key = req.app.get("sessionKey") as Buffer | undefined;
  const raw = readCookie(req.headers.cookie, "dp_session");
  const session = key && raw ? verifySession(raw, key) : null;
  if (!session || typeof session.exp !== "number" || session.exp <= Math.floor(Date.now() / 1000)) { res.status(401).json({ error: "AUTH_REQUIRED" }); return; }
  const owner = req.app.get("ownerEmail") as string | undefined;
  if (owner !== "" && session.email !== owner) { // F5: NO `owner !== undefined` guard — a MISSING registry key ⇒ undefined ⇒ 403-for-all = fail-CLOSED (mirrors sessionKey's fail-closed read)
    res.status(403).json({ error: "FORBIDDEN" }); return;
  }
  res.locals.session = session;
  next();
}
