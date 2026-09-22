import type { NextFunction, Request, Response } from "express";

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"; // m6 pinned policy
const PROXY_PREFIX = "/api/files/";

/** m6 CSP + nosniff on every response; R2/§1.15: /api/* and /healthz → no-store, proxy bytes /api/files/{id} → private, no-store, static untouched (express.static, T5). */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  // finalhandler (Express's default 404/error writer) force-overwrites CSP with `default-src 'none'` — pin so the m6 policy survives on EVERY response.
  const setHeader = res.setHeader.bind(res) as (name: number | string, value: number | string | readonly string[]) => Response;
  res.setHeader = ((name: number | string, value: number | string | readonly string[]) =>
    String(name).toLowerCase() === "content-security-policy" ? res : setHeader(name, value)) as typeof res.setHeader;
  // F-2: Express routes case-insensitively — lower-case the path for the POLICY check ONLY (routing untouched) so /API/... still gets its Cache-Control.
  const p = req.path.toLowerCase();
  if (p === "/healthz" || p.startsWith("/api/")) {
    const id = p.startsWith(PROXY_PREFIX) ? p.slice(PROXY_PREFIX.length) : "";
    res.setHeader("Cache-Control", id ? "private, no-store" : "no-store");
  }
  next();
}
