import express from "express";
import type { Application } from "express";
import type { AppConfig } from "./config.ts";
import { securityHeaders } from "./middleware/securityHeaders.ts";
import type { GetAccessToken } from "./proxyRange.ts";
import { createAuthRouter } from "./routes/auth.ts";
import { createFilesRouter } from "./routes/files.ts";
import { createHealthzRouter } from "./routes/healthz.ts";
import { createListRouter } from "./routes/list.ts";
import { registerStatic } from "./static.ts";
import type { TokenStore } from "./tokenStore.ts";

/** C-07 composition seam: T3 injects getAccessToken into deps; T5 mounts static after all API routes (m9/n6). */
export function createApp(deps: { cfg: AppConfig; tokenStore: TokenStore; getAccessToken?: GetAccessToken }): Application {
  const app = express();
  app.set("sessionKey", deps.cfg.sessionKey); // requireAuth resolves its HMAC key per request (no cookie-parser dep)
  app.set("ownerEmail", deps.cfg.ownerEmail); // T12-D3: allowlist read per request by requireAuth (mirrors the sessionKey seam; "" when unset ⇒ dev-disable preserved)
  app.set("cfg", deps.cfg); // T3: proxyRange resolves googleApiBase per request through this seam (B-03)
  app.use(securityHeaders);
  app.use(createAuthRouter(deps));
  app.use(createFilesRouter({ getAccessToken: deps.getAccessToken })); // C-08: requireAuth BEFORE validateFileId
  app.use(createListRouter({ getAccessToken: deps.getAccessToken })); // T4: /api/files collection + /api/folders/:folderId/files — C-02-disjoint from /api/files/:fileId (segment counts differ; order cannot shadow)
  app.use(createHealthzRouter()); // n2: shared proxiedBytes counter
  registerStatic(app); // T5 m9/n6: static LAST — after every API route so express.static never shadows /api or /healthz
  return app;
}
