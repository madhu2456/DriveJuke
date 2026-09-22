import { Readable, Transform, pipeline } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { Request, Response as ExpressResponse } from "express";
import type { AppConfig } from "./config.ts";
import { buildFileUrl } from "./googleUrls.ts";
import { createLogger } from "./logger.ts";

/** n2 shared counter: ONE module instance, surfaced verbatim by GET /healthz (test pins identity + delta). */
export const proxiedBytes: { n: number } = { n: 0 };
/** C-07 seam: TokenStore.getAccessToken-compatible source injected into createApp deps by server/index.ts. */
export type GetAccessToken = (opts?: { forceRefresh?: boolean }) => Promise<string>;
const log = createLogger(); // M-06 single logger — the Authorization/token value is NEVER a log field
/** M-01 response allowlist — set-cookie, access-control-allow-*, x-goog-*, Connection-listed hop-by-hop and upstream Cache-Control (R2/§1.15) are structurally excluded; Content-Length crosses ONLY when upstream sent it ⇒ never combined with chunked framing. */
const PASSTHROUGH_2XX = ["content-type", "accept-ranges", "content-range", "content-length"] as const;
/** Fail-closed synthesized {error} — never written onto a response whose client left (H-07) or that already streamed (M-02). */
function fail(res: ExpressResponse, status: number, error: string): void {
  if (!res.writableEnded && !res.destroyed) res.status(status).json({ error });
}
/** Release an unconsumed upstream body without throwing (M4 discard / M-01 reject) — logged warn, never an empty catch. */
async function discard(up: Response): Promise<void> {
  try { await up.body?.cancel(); } catch (err) { log.warn("proxy_discard_failed", { reason: err instanceof Error ? err.message : String(err) }); }
}
/** T3 same-origin Range proxy: zero disk, zero app-side buffering — stream.pipeline(fromWeb(upstream), counter, res) only (≤512KB bound trivially satisfied by backpressure). */
export async function proxyRange(req: Request, res: ExpressResponse, fileId: string, getAccessToken: GetAccessToken | undefined): Promise<void> {
  const cfg = req.app.get("cfg") as AppConfig | undefined;
  if (!cfg || typeof getAccessToken !== "function") { fail(res, 500, "INTERNAL_ERROR"); return; } // C-07 wiring guard (defensive entrypoint validation)
  const url = buildFileUrl(cfg.googleApiBase, fileId);
  const upstreamAc = new AbortController();
  res.on("close", () => { if (!res.writableFinished) upstreamAc.abort(); }); // H-07 abort gate: gone client ⇒ upstream abort <500ms; finished response (writableFinished=true) aborts nothing
  // M-01 request hygiene: ONLY Range/Accept/Authorization leave + Accept-Encoding identity — Cookie and every other client header stay home.
  const attempt = (token: string): Promise<Response> => fetch(url, { method: req.method, headers: {
    ...(typeof req.headers.range === "string" ? { range: req.headers.range } : {}),
    ...(typeof req.headers.accept === "string" ? { accept: req.headers.accept } : {}),
    authorization: `Bearer ${token}`, "accept-encoding": "identity",
  }, signal: upstreamAc.signal });
  let token: string;
  try { token = await getAccessToken(); } catch { fail(res, 401, "AUTH_REQUIRED"); return; } // no usable token ⇒ fail closed, ZERO upstream dispatch
  let up: Response;
  try { up = await attempt(token); } catch { fail(res, 502, "UPSTREAM_ERROR"); return; } // network death / H-07 abort (fail() no-ops once the client is gone)
  if (up.status === 401) {
    // M4: exactly ONE silent refresh — the SECOND getAccessToken() call; success streams, failure ⇒ 401 AUTH_REQUIRED (never a retry loop).
    await discard(up);
    try { token = await getAccessToken(); } catch { fail(res, 401, "AUTH_REQUIRED"); return; }
    try { up = await attempt(token); } catch { fail(res, 502, "UPSTREAM_ERROR"); return; }
    if (up.status === 401) { await discard(up); fail(res, 401, "AUTH_REQUIRED"); return; }
  }
  log.info("proxy_upstream", { method: req.method ?? "GET", fileId, status: up.status }); // M-06: structured upstream log, token never a field
  if (up.status < 200 || up.status >= 300) {
    // H-03/M-01: status copied VERBATIM (416/403/5xx preserved); upstream Content-Range (bytes */N on 416) relayed; body synthesized — raw Google bodies NEVER forwarded.
    const contentRange = up.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    const code = up.statusText || "UPSTREAM_ERROR";
    await discard(up);
    fail(res, up.status, code);
    return;
  }
  const encoding = up.headers.get("content-encoding");
  if (encoding && encoding.toLowerCase() !== "identity") { await discard(up); fail(res, 502, "UPSTREAM_ERROR"); return; } // M-01: unexpected coding ⇒ 502 BEFORE any byte reaches the client
  res.statusCode = up.status; // H-03 verbatim: upstream 200 stays 200, 206 stays 206 — never synthesized; multi-range passes through untouched
  for (const h of PASSTHROUGH_2XX) { const v = up.headers.get(h); if (v !== null) res.setHeader(h, v); }
  if (!up.body) { res.end(); return; } // H-03 HEAD (and bodyless 2xx): headers relayed, empty body, zero bytes counted
  const body = up.body;
  const counter = new Transform({ transform(chunk: Buffer, _enc, cb) { proxiedBytes.n += chunk.length; cb(null, chunk); } });
  await new Promise<void>((resolve) => {
    pipeline(Readable.fromWeb(body as unknown as WebReadableStream), counter, res, (err) => {
      if (err) log.warn("proxy_stream_error", { fileId, reason: err instanceof Error ? err.message : String(err) }); // M-02: mid-stream death closes res; process keeps serving
      resolve();
    });
  });
}
