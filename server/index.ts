import { loadConfig } from "./config.ts";
import { TokenStore } from "./tokenStore.ts";
import { createApp } from "./app.ts";

// B-01 fail-fast: loadConfig throws (naming DP_SESSION_KEY) BEFORE construction or listen.
const cfg = loadConfig(process.env);

// C-07 composition site: one TokenStore pinned to cfg.googleTokenUrl so refresh never splits-brain from login.
const tokenStore = new TokenStore(".data/tokens.enc", cfg.tokenKey, { clientId: cfg.clientId, clientSecret: cfg.clientSecret, tokenUrl: cfg.googleTokenUrl });

createApp({ cfg, tokenStore, getAccessToken: () => tokenStore.getAccessToken() }).listen(cfg.port, "127.0.0.1"); // M-03 loopback-only bind — never widen to 0.0.0.0/:: (§1.13)
