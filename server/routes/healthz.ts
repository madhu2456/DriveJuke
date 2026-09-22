import { Router } from "express";
import { proxiedBytes } from "../proxyRange.ts";

/** n2: GET /healthz surfaces the SHARED proxiedBytes counter — read live from proxyRange's single module instance (test pins identity + delta). */
export function createHealthzRouter(): Router {
  const router = Router();
  router.get("/healthz", (_req, res) => { res.json({ ok: true, proxiedBytes: proxiedBytes.n }); });
  return router;
}
