// T11 harness (C-05 lane (a)): in-process mock Google — ONE origin serves THREE Range-aware endpoints
// plus a token-hit log, so tests/e2e.test.ts can assert the cross-process seam the unit MockAgent cannot
// see (B-03: setGlobalDispatcher() patches only the parent's global fetch — no custom dispatcher exists).
//   POST|GET {base}/oauth2/token  → token JSON (+ RS256-signed id_token for NEW-03(a) + C-06: signature is
//                                   verified against {base}/oauth2/v3/certs JWKS — real kid/n/e JWK)
//   GET {base}/oauth2/v3/certs    → JWKS for the locally-generated RSA keypair (C-06 id_token verification)
import { createServer } from "node:http";
import { createSign, generateKeyPairSync } from "node:crypto";
//   GET {base}/drive/v3/files/:id → Range-aware media: no-Range ⇒ 200 full; satisfiable ⇒ 206 exact slice +
//                                   Content-Range/Content-Length/Accept-Ranges; malformed OR unsatisfiable ⇒
//                                   416 with `bytes */N`; ALL request headers recorded for hygiene assertions.
// Listens on 127.0.0.1:0 (ephemeral port). Fixture = FIXTURE_LEN deterministic bytes (byte i = i % 251).

export const FIXTURE_LEN = 8192; // ≥ 4 KB per plan; deterministic + reproducible in-process by the test
export const HOSTILE_NAME = "<img src=x onerror=alert(1)>"; // literal hostile filename (H-02 sink bait)
export const MEDIA_ID = "vid-e2e000001";
const FIXTURE = Buffer.from(Uint8Array.from({ length: FIXTURE_LEN }, (_v, i) => i % 251));
export const fixtureSlice = (a, b) => FIXTURE.subarray(a, b);
// C-06: real RS256 id_token — signed by a locally-generated keypair whose public JWK is served at /oauth2/v3/certs.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS_KID = "mock-key-1";
const JWKS = JSON.stringify({ keys: [{ kty: "RSA", kid: JWKS_KID, alg: "RS256", use: "sig", ...publicKey.export({ format: "jwk" }) }] });
const b64u = (s) => Buffer.from(s, "utf8").toString("base64url");
const idToken = () => {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: JWKS_KID }));
  const body = b64u(JSON.stringify({ sub: "e2e-sub-1", email: "e2e@localhost.test", iss: "https://accounts.google.com", aud: "e2e-client-id", exp: Math.floor(Date.now() / 1000) + 600 }));
  return `${head}.${body}.${Buffer.from(createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey)).toString("base64url")}`;
};
const ROOT_FILES = [
  { id: MEDIA_ID, name: "movie.mp4", mimeType: "video/mp4", size: String(FIXTURE_LEN) },
  { id: "aud-e2e000002", name: "song.mp3", mimeType: "audio/mpeg", size: "4096" },
  { id: "hst-e2e000003", name: HOSTILE_NAME, mimeType: "video/mp4", size: "128" },
];
const FOLDER_FILES = [{ id: "vid-e2e000004", name: "nested.mp4", mimeType: "video/mp4", size: "2048" }];
const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

/** Range dispatcher: 200 full / 206 slice / 416 malformed-or-unsatisfiable — headers recorded upstream-side. */
function serveMedia(res, range) {
  res.setHeader("Accept-Ranges", "bytes");
  if (typeof range !== "string" || range === "") { // no Range ⇒ 200, full fixture
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(FIXTURE_LEN) });
    res.end(FIXTURE);
    return;
  }
  const m = RANGE_RE.exec(range.trim());
  let start = NaN;
  let end = -1;
  if (m && (m[1] !== "" || m[2] !== "")) { // `bytes = "" - ""` with both empty is malformed ⇒ 416 below
    if (m[1] !== "") { start = Number(m[1]); end = m[2] === "" ? FIXTURE_LEN - 1 : Number(m[2]); }
    else { start = Math.max(0, FIXTURE_LEN - Number(m[2])); end = FIXTURE_LEN - 1; } // bytes=-N suffix form
  }
  if (!Number.isFinite(start) || start > end || start >= FIXTURE_LEN) { // malformed OR unsatisfiable ⇒ 416
    res.writeHead(416, { "content-range": `bytes */${FIXTURE_LEN}` });
    res.end();
    return;
  }
  end = Math.min(end, FIXTURE_LEN - 1); // clamp overshooting ends (RFC range semantics)
  const slice = FIXTURE.subarray(start, end + 1);
  res.writeHead(206, {
    "content-type": "application/octet-stream",
    "content-range": `bytes ${start}-${end}/${FIXTURE_LEN}`,
    "content-length": String(slice.length),
  });
  res.end(slice);
}

/** Start the mock on 127.0.0.1:0 → { port, baseUrl, tokenHits[], upstreamRequests[], close() }. */
export function startMockGoogle() {
  const tokenHits = [];
  const upstreamRequests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock.invalid");
    upstreamRequests.push({ method: req.method ?? "GET", path: `${url.pathname}${url.search}`, headers: { ...req.headers } });
    if (url.pathname === "/oauth2/token" && (req.method === "POST" || req.method === "GET")) {
      tokenHits.push({ method: req.method, url: req.url, origin: `http://${req.headers.host ?? ""}` }); // C-06 seam record
      req.resume(); // drain the form body before answering (keep-alive hygiene)
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "mock-access-token", refresh_token: "mock-refresh", expires_in: 3600, token_type: "Bearer", id_token: idToken() }));
      return;
    }
    if (url.pathname === "/oauth2/v3/certs" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JWKS);
      return;
    }
    if (url.pathname === "/drive/v3/files" && req.method === "GET") {
      const inFolder = (url.searchParams.get("q") ?? "").includes("in parents"); // answer whatever query arrives
      const all = inFolder ? FOLDER_FILES : ROOT_FILES; // folder clause ⇒ folder fixture; else root fixture set
      const pageSize = Number(url.searchParams.get("pageSize") || 50) || 50;
      const offset = Number(url.searchParams.get("pageToken") || 0) || 0; // opaque numeric offset round-trip
      const body = { files: all.slice(offset, offset + pageSize) };
      if (offset + pageSize < all.length) body.nextPageToken = String(offset + pageSize);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    if (req.method === "GET" && /^\/drive\/v3\/files\/[^/]+$/.test(url.pathname)) { serveMedia(res, req.headers.range); return; }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "mock: unknown path" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      tokenHits,
      upstreamRequests,
      close: async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); },
    }));
  });
}
