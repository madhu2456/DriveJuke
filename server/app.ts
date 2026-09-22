import express from "express";
import type { Application } from "express";
import type { AppConfig } from "./config.ts";
import { securityHeaders } from "./middleware/securityHeaders.ts";
import { createAuthRouter } from "./routes/auth.ts";
import type { TokenStore } from "./tokenStore.ts";

/** C-07 composition seam: T3 injects getAccessToken into deps; T5 mounts static after all API routes (m9/n6). */
export function createApp(deps: { cfg: AppConfig; tokenStore: TokenStore }): Application {
  const app = express();
  app.set("sessionKey", deps.cfg.sessionKey); // requireAuth resolves its HMAC key per request (no cookie-parser dep)
  app.use(securityHeaders);
  app.use(createAuthRouter(deps));
  return app;
}
