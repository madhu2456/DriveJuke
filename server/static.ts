import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { Application } from "express";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** m16/M-07: skip-if-absent per directory (public/, dist/) so the server boots with either or both missing;
 * m9/n6: createApp registers this LAST — no static file can ever shadow an /api route or /healthz (express.static defaults, §1.15). */
export function registerStatic(app: Application): void {
  const pub = join(ROOT, "public");
  if (existsSync(pub)) app.use(express.static(pub)); // C-04: same-origin /plyr.svg (+ index.html/app.css from T6)
  const dist = join(ROOT, "dist");
  if (existsSync(dist)) app.use(express.static(dist)); // /driveplayer.js + /driveplayer.css
}
