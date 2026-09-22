import express from "express";
import { loadConfig } from "./config.ts";

// B-01 fail-fast: loadConfig throws (naming DP_SESSION_KEY) BEFORE any listen when env is incomplete.
const cfg = loadConfig(process.env);

// T1 minimal boot (M-03: loopback-only bind); T2 replaces this bare app with createApp({ cfg, tokenStore }).
express().listen(cfg.port, "127.0.0.1");
