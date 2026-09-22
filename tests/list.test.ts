import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { MockAgent, setGlobalDispatcher } from "undici";
import { createApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { buildListUrl } from "../server/googleUrls.ts"; // RED TS2305: T4 adds the no-parents branch/export (M2 co-owned T3/T4)
import { createListRouter } from "../server/routes/list.ts"; // T4 module pin (RED TS2307); route behavior asserted through createApp below
import { signSession } from "../server/session.ts";
import type { TokenStore } from "../server/tokenStore.ts";

const KEY = Buffer.alloc(32, 7);
const FID = "fld-abc123"; // must match ^[A-Za-z0-9_-]{5,}$
const ID = "vid-abc123";
const TOK = "ya29.LIST-TOKEN-1";
const MIME = `(mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'video/' or mimeType contains 'audio/')`;
const FOLDER_Q = (id: string): string => `'${id}' in parents and trashed=false and ${MIME}`; // B-05/M5 exact clause
const ROOT_Q = `trashed=false and ${MIME}`; // C-02 no-parents branch — NEVER a 'root' sentinel
const PNG = { id: "png-00001", name: "shot.png", mimeType: "image/png", size: "111" };
const PDF = { id: "pdf-00001", name: "notes.pdf", mimeType: "application/pdf", size: "222" };
const SHORTCUT = { id: "sht-00001", name: "doc shortcut", mimeType: "application/vnd.google-apps.shortcut" };
const MP4 = { id: "vid-abc123", name: "movie.mp4", mimeType: "video/mp4", size: "12345" }; // C-13 fixture: size is a decimal STRING
const SUB = { id: "fld-sub01", name: "Season 1", mimeType: "application/vnd.google-apps.folder" };
type Up = (q: IncomingMessage, s: ServerResponse) => void;
const reqs: Array<{ m: string; u: string }> = []; // upstream call counter (fetch counter, socket level)
const failLoud: Up = (_q, s) => { s.statusCode = 500; s.end(); }; // any unexpected upstream dispatch fails loudly
let up: Up = failLoud;
const fakeDrive = createServer((q, s) => { reqs.push({ m: q.method ?? "", u: q.url ?? "" }); up(q, s); });
let drive = ""; // GOOGLE_API_BASE: the app's ONLY upstream (loopback fake Drive)
const cleanups: Array<() => Promise<void>> = [];
let mock: MockAgent;

before(async () => {
  fakeDrive.listen(0, "127.0.0.1");
  await once(fakeDrive, "listening");
  drive = `http://127.0.0.1:${(fakeDrive.address() as AddressInfo).port}`;
  // M1 global-fetch patch: loopback test traffic passes through; ANY non-loopback egress hard-fails (never real Google).
  mock = new MockAgent();
  mock.enableNetConnect((h: string) => String(h).includes("127.0.0.1"));
  setGlobalDispatcher(mock);
});
after(async () => {
  await mock.close();
  fakeDrive.closeAllConnections();
  await new Promise<void>((r) => fakeDrive.close(() => r()));
});
afterEach(async () => {
  up = failLoud;
  reqs.length = 0;
  while (cleanups.length) await cleanups.pop()!();
});

async function startApp(): Promise<{ base: string; cookie: string }> {
  const cfg = loadConfig({ PATH: process.env.PATH, DP_SESSION_KEY: KEY.toString("base64"), DRIVEPLAYER_TOKEN_KEY: KEY.toString("base64"), PORT: "3000", GOOGLE_API_BASE: drive });
  const deps = { cfg, tokenStore: {} as TokenStore, getAccessToken: async (): Promise<string> => TOK }; // C-07 seam: same deps shape T3 drives through createApp
  const s = createApp(deps).listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }));
  await once(s, "listening");
  const cookie = `dp_session=${signSession({ email: "u@x.test", exp: Math.floor(Date.now() / 1000) + 3600 }, cfg.sessionKey)}`;
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, cookie };
}
function upstream(i: number): URL { return new URL(reqs[i].u, drive); }
function json(files: unknown[], next?: string): Up {
  return (_q, s) => { s.setHeader("content-type", "application/json"); s.end(JSON.stringify(next === undefined ? { files } : { files, nextPageToken: next })); };
}

test("C-08 ordering + Milestone A gate: unauth ⇒ 401 on BOTH list routes (even malformed folderId), ZERO upstream, no-store on the 401", async () => {
  const { base } = await startApp();
  for (const path of ["/api/folders/x/files", `/api/folders/${FID}/files`, "/api/files?pageSize=50", "/api/files"]) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 401, `${path} unauth ⇒ 401 (requireAuth BEFORE any validation)`);
    assert.deepEqual(await r.json(), { error: "AUTH_REQUIRED" }, `${path} 401 body is exactly {error:AUTH_REQUIRED}`);
  }
  assert.equal(reqs.length, 0, "ZERO upstream calls for every unauthenticated request");
  const h = await fetch(`${base}/api/files?pageSize=50`);
  assert.equal(h.headers.get("cache-control"), "no-store", "R2/§1.15: no-store policy present on 401 (securityHeaders runs first)");
});

test("H-04 validation on both list routes: malformed folderId / root sentinel / bad pageToken / negative pageSize ⇒ 400 {error:bad_request}, ZERO upstream; 5-char boundary passes", async () => {
  const { base, cookie } = await startApp();
  const bad = [
    "/api/folders/x/files", // 1-char fails ^[A-Za-z0-9_-]{5,}$
    "/api/folders/abcd/files", // 4-char lower boundary
    "/api/files?folderId=x",
    "/api/files?folderId=root", // 'root' can NEVER be a sentinel: 4 chars fail the regex ⇒ 400
    `/api/folders/${FID}/files?pageToken=ab!cd`, // ! outside [A-Za-z0-9_+/=-]
    `/api/files?pageToken=${"a".repeat(1025)}`, // >1024
    `/api/folders/${FID}/files?pageSize=-1`,
    "/api/files?pageSize=-1",
  ];
  for (const p of bad) {
    const r = await fetch(`${base}${p}`, { headers: { cookie } });
    assert.equal(r.status, 400, `${p} ⇒ 400`);
    assert.deepEqual(await r.json(), { error: "bad_request" }, `${p} 400 body is exactly {error:bad_request}`);
  }
  assert.equal(reqs.length, 0, "every validation failure dispatches ZERO upstream calls");
  up = json([]);
  const ok = await fetch(`${base}/api/folders/abcde/files`, { headers: { cookie } }); // 5-char boundary
  assert.equal(ok.status, 200, "5-char boundary folderId passes validation");
  assert.equal(reqs.length, 1, "exactly one upstream after the boundary request");
});

test("B-05/M5: exact mimeType q on GET /api/folders/:folderId/files; PNG/PDF/Doc-shortcut/MP4/subfolder ⇒ only subfolder + media returned (fake Drive applies the clause)", async () => {
  up = (q, s) => { // simulate Drive: apply the mimeType predicate only when the exact clause arrived, else return the raw 5-item page
    const query = new URL(q.url ?? "/", drive).searchParams.get("q") ?? "";
    const hasClause = query.includes("mimeType = 'application/vnd.google-apps.folder'") && query.includes("mimeType contains 'video/'") && query.includes("mimeType contains 'audio/'");
    json(hasClause ? [SUB, MP4] : [SUB, MP4, PNG, PDF, SHORTCUT])(q, s);
  };
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/folders/${FID}/files`, { headers: { cookie } });
  assert.equal(r.status, 200, "authenticated folder listing ⇒ 200");
  assert.equal(upstream(reqs.length - 1).searchParams.get("q"), FOLDER_Q(FID), "exact B-05/M5 q string: parents + trashed=false + mimeType clause");
  const body = await r.json() as { files: Array<{ id: string }> };
  assert.deepEqual(body.files.map((f) => f.id), [SUB.id, MP4.id], "only subfolder + media returned — PNG/PDF/Doc-shortcut excluded by the clause");
  assert.equal(reqs.length, 1, "exactly ONE upstream files.list per client request (no recursion)");
});

test("M5/B-05 hostile q escaping: ' ⇒ \\' , backslash ⇒ \\\\ , newline never raw, '&pageSize=' cannot inject a param — exact single upstream q", async () => {
  up = json([]);
  const { base, cookie } = await startApp();
  const r1 = await fetch(`${base}/api/folders/${FID}/files?q=${encodeURIComponent(`x' or name contains 'y`)}`, { headers: { cookie } });
  assert.equal(r1.status, 200, "hostile q accepted after escaping");
  assert.equal(upstream(reqs.length - 1).searchParams.get("q"), `${FOLDER_Q(FID)} and name contains 'x\\' or name contains \\'y'`, "every ' inside the value escaped to \\'");
  await fetch(`${base}/api/folders/${FID}/files?q=${encodeURIComponent("a\\b\nnl")}`, { headers: { cookie } });
  const q2 = upstream(reqs.length - 1).searchParams.get("q") ?? "";
  assert.ok(q2.includes("a\\\\b"), "backslash escaped to \\\\ in upstream q");
  assert.ok(!q2.includes("\n"), "newline escaped/stripped — never a raw newline byte in upstream q");
  await fetch(`${base}/api/folders/${FID}/files?q=${encodeURIComponent("clip&pageSize=999")}`, { headers: { cookie } });
  const u3 = upstream(reqs.length - 1);
  assert.equal(u3.searchParams.getAll("q").length, 1, "exactly ONE upstream q param");
  assert.equal(u3.searchParams.get("q"), `${FOLDER_Q(FID)} and name contains 'clip&pageSize=999'`, "& stays inside the q value — no param split");
  assert.notEqual(u3.searchParams.get("pageSize"), "999", "injected pageSize never materialises as its own param");
  assert.equal(reqs.length, 3, "one upstream call per hostile request");
});

test("C-02 folderless whole-library: auth GET /api/files?pageSize=50 ⇒ 200, upstream q LACKS ' in parents', NEVER 'root', pageSize passthrough, strict {files} body", async () => {
  up = json([]);
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files?pageSize=50`, { headers: { cookie } });
  assert.equal(r.status, 200, "collection route exists at T4 (the T3 404 pin flips to 200)");
  const u = upstream(reqs.length - 1);
  const q = u.searchParams.get("q") ?? "";
  assert.equal(q, ROOT_Q, "folderless q = mimeType predicate MINUS the parents clause");
  assert.ok(!q.includes("' in parents") && !q.includes("root"), "no parents clause and no 'root' sentinel anywhere in upstream q");
  assert.equal(u.searchParams.get("pageSize"), "50", "pageSize passthrough to files.list");
  const body = await r.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body), ["files"], "strict schema: exactly {files} when upstream sent no nextPageToken");
  assert.equal(reqs.length, 1, "exactly ONE upstream call");
});

test("C-02 folderless search: auth GET /api/files?q=clip ⇒ name-contains + NO parents clause, single upstream q param", async () => {
  up = json([]);
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files?q=clip`, { headers: { cookie } });
  assert.equal(r.status, 200, "whole-library search served by GET /api/files ⇒ 200");
  const u = upstream(reqs.length - 1);
  assert.equal(u.searchParams.get("q"), `${ROOT_Q} and name contains 'clip'`, "name-contains appended to the no-parents predicate");
  assert.equal(u.searchParams.getAll("q").length, 1, "exactly ONE upstream q param");
  assert.ok(!(u.searchParams.get("q") ?? "").includes("' in parents"), "q without folderId ⇒ whole-library (no parents clause)");
  assert.equal(reqs.length, 1, "one upstream call");
});

test("Pagination: pageSize + pageToken passthrough, nextPageToken surfaced verbatim, ONE upstream call per client request (no server-side page loop)", async () => {
  up = json([MP4], "NEXT_TOKEN_1");
  const { base, cookie } = await startApp();
  const token = "abc+/def=-_1"; // full ^[A-Za-z0-9_+/=-]{1,1024}$ charset
  const r = await fetch(`${base}/api/folders/${FID}/files?pageSize=25&pageToken=${encodeURIComponent(token)}`, { headers: { cookie } });
  assert.equal(r.status, 200, "paginated request ⇒ 200");
  const u = upstream(reqs.length - 1);
  assert.equal(u.searchParams.get("pageSize"), "25", "pageSize passthrough");
  assert.equal(u.searchParams.get("pageToken"), token, "pageToken passthrough verbatim (+ / = - charset)");
  const body = await r.json() as { files: unknown[]; nextPageToken?: string };
  assert.equal(body.nextPageToken, "NEXT_TOKEN_1", "upstream nextPageToken surfaced to the client");
  assert.equal(reqs.length, 1, "exactly ONE upstream call — server never follows nextPageToken itself");
});

test("m11 pageSize BVA on BOTH list routes: 1→1, 100→100, 0→50, 999→100 upstream; negative ⇒ 400 with zero upstream (shared handleList)", async () => {
  up = json([]);
  const { base, cookie } = await startApp();
  for (const path of [`/api/folders/${FID}/files`, "/api/files"]) {
    for (const [input, want] of [["1", "1"], ["100", "100"], ["0", "50"], ["999", "100"]] as const) {
      const n = reqs.length;
      const r = await fetch(`${base}${path}?pageSize=${input}`, { headers: { cookie } });
      assert.equal(r.status, 200, `${path} pageSize=${input} ⇒ 200`);
      assert.equal(upstream(n).searchParams.get("pageSize"), want, `${path} pageSize=${input} ⇒ upstream pageSize=${want}`);
    }
    const n = reqs.length;
    const neg = await fetch(`${base}${path}?pageSize=-1`, { headers: { cookie } });
    assert.equal(neg.status, 400, `${path} negative pageSize ⇒ 400`);
    assert.equal(reqs.length, n, `${path} negative pageSize dispatches ZERO upstream`);
  }
});

test("R2/§1.15: Cache-Control: no-store over the wire on BOTH list routes (200) and on 401", async () => {
  up = json([]);
  const { base, cookie } = await startApp();
  const folder200 = await fetch(`${base}/api/folders/${FID}/files`, { headers: { cookie } });
  assert.equal(folder200.headers.get("cache-control"), "no-store", "folder route 200 ⇒ no-store");
  const list200 = await fetch(`${base}/api/files?pageSize=50`, { headers: { cookie } });
  assert.equal(list200.headers.get("cache-control"), "no-store", "folderless route 200 ⇒ no-store");
  const folder401 = await fetch(`${base}/api/folders/${FID}/files`);
  const list401 = await fetch(`${base}/api/files`);
  assert.equal(folder401.headers.get("cache-control"), "no-store", "folder route 401 ⇒ no-store (securityHeaders runs first)");
  assert.equal(list401.headers.get("cache-control"), "no-store", "folderless route 401 ⇒ no-store");
});

test("C-02 route disjointness: GET /api/files (list), GET /api/files/:fileId (proxy), GET /api/folders/:folderId/files all coexist without shadowing", async () => {
  up = (q, s) => {
    const u = new URL(q.url ?? "/", drive);
    if (u.pathname === "/drive/v3/files") json([])(q, s); // files.list
    else { s.statusCode = 200; s.end("DATA"); } // alt=media proxy
  };
  const { base, cookie } = await startApp();
  const bad = await fetch(`${base}/api/files/x`, { headers: { cookie } });
  assert.equal(bad.status, 400, "param route still validates fileId — collection did NOT swallow /api/files/x");
  const list = await fetch(`${base}/api/files?pageSize=50`, { headers: { cookie } });
  assert.equal(list.status, 200, "collection route serves the C-02 list");
  assert.equal(upstream(reqs.length - 1).pathname, "/drive/v3/files", "list hits files.list (no id segment)");
  const proxied = await fetch(`${base}/api/files/${ID}`, { headers: { cookie } });
  assert.equal(await proxied.text(), "DATA", "param route still proxies media bytes");
  const pu = upstream(reqs.length - 1);
  assert.equal(pu.pathname, `/drive/v3/files/${ID}`, "proxy hits the per-file URL");
  assert.equal(pu.searchParams.get("alt"), "media", "proxy alt=media intact");
});

test("C-13 + strict schema: size stays a decimal STRING, upstream extra keys stripped, body keys exactly {files[,nextPageToken]}", async () => {
  up = json([{ ...MP4, kind: "drive#file", owners: [{ emailAddress: "u@x.test" }] }, SUB], "NEXT_TOK");
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/files?pageSize=50`, { headers: { cookie } });
  const body = await r.json() as { files: Array<Record<string, unknown>>; nextPageToken?: string };
  assert.deepEqual(Object.keys(body).sort(), ["files", "nextPageToken"], "body keys exactly {files,nextPageToken} — extra keys fail the test");
  const media = body.files[0]!;
  assert.equal(typeof media.size, "string", "C-13: typeof size === 'string' (Drive v3 decimal string)");
  assert.deepEqual(Object.keys(media).sort(), ["id", "mimeType", "name", "size"], "file keys exactly the schema — upstream 'kind'/'owners' stripped");
  assert.deepEqual(Object.keys(body.files[1]!).sort(), ["id", "mimeType", "name"], "size key omitted (not undefined) when absent");
});

test("buildListUrl (M2 co-owned googleUrls.ts): folderId present ⇒ parents q; absent ⇒ no-parents branch with NO 'root'; params via searchParams.set", () => {
  const cfg = loadConfig({ PATH: process.env.PATH, DP_SESSION_KEY: KEY.toString("base64"), DRIVEPLAYER_TOKEN_KEY: KEY.toString("base64"), PORT: "3000" });
  const withFolder = buildListUrl(cfg, { folderId: FID, q: "clip", pageSize: 25, pageToken: "TOK1" });
  assert.equal(withFolder.searchParams.get("q"), `${FOLDER_Q(FID)} and name contains 'clip'`, "folder branch q exact");
  assert.equal(withFolder.searchParams.get("pageSize"), "25", "pageSize via searchParams.set");
  assert.equal(withFolder.searchParams.get("pageToken"), "TOK1", "pageToken via searchParams.set");
  assert.ok(withFolder.pathname.endsWith("/drive/v3/files"), "H-04: list path is drive/v3/files (new URL(), params never in pathname)");
  const folderless = buildListUrl(cfg, { pageSize: 50 });
  assert.equal(folderless.searchParams.get("q"), ROOT_Q, "T4 no-parents branch: predicate minus parents clause");
  assert.ok(!folderless.toString().includes("root"), "no 'root' sentinel anywhere in the folderless URL");
});

test("M4 mirror on list routes (shared handleList): upstream 401 ⇒ exactly ONE silent refresh retry ⇒ 200 listing; persistent 401 ⇒ 401 {error:AUTH_REQUIRED} (NEVER 'Unauthorized'), token calls 2, upstream 2", async () => {
  let tokenCalls = 0;
  const cfg = loadConfig({ PATH: process.env.PATH, DP_SESSION_KEY: KEY.toString("base64"), DRIVEPLAYER_TOKEN_KEY: KEY.toString("base64"), PORT: "3000", GOOGLE_API_BASE: drive });
  const s = createApp({ cfg, tokenStore: {} as TokenStore, getAccessToken: async (): Promise<string> => { tokenCalls++; return TOK; } }).listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })); await once(s, "listening");
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const cookie = `dp_session=${signSession({ email: "u@x.test", exp: Math.floor(Date.now() / 1000) + 3600 }, cfg.sessionKey)}`;
  up = (q, s2) => { if (reqs.length === 1) { s2.statusCode = 401; s2.end(); } else json([MP4])(q, s2); }; // first upstream call 401s, the ONE retry serves the listing
  const r1 = await fetch(`${base}/api/files`, { headers: { cookie } });
  assert.equal(r1.status, 200, "transient upstream 401 ⇒ silent retry ⇒ 200 listing");
  assert.equal(tokenCalls, 2, "exactly ONE silent refresh — the SECOND getAccessToken() call");
  assert.equal(reqs.length, 2, "exactly ONE retry upstream dispatch");
  tokenCalls = 0; up = (_q, s2) => { s2.statusCode = 401; s2.end(); }; // persistent upstream 401
  const n = reqs.length; const r2 = await fetch(`${base}/api/files`, { headers: { cookie } });
  assert.equal(r2.status, 401, "persistent upstream 401 ⇒ 401");
  assert.deepEqual(await r2.json(), { error: "AUTH_REQUIRED" }, "T7 sign-in vocabulary — NOT {error:'Unauthorized'}");
  assert.equal(tokenCalls, 2, "initial + exactly ONE refresh token call");
  assert.equal(reqs.length - n, 2, "exactly TWO upstream dispatches — never a retry loop");
});

test("LOW#3 path-vs-query folderId conflict: query folderId on GET /api/folders/:folderId/files ⇒ 400 {error:bad_request}, ZERO upstream (never a silent path-wins)", async () => {
  const { base, cookie } = await startApp();
  const r = await fetch(`${base}/api/folders/${FID}/files?folderId=other9`, { headers: { cookie } });
  assert.equal(r.status, 400, "conflicting query folderId on the path-scoped route ⇒ 400");
  assert.deepEqual(await r.json(), { error: "bad_request" });
  assert.equal(reqs.length, 0, "conflict dispatches ZERO upstream");
});

test("LOW#4 empty/whitespace-only q treated as ABSENT: ?q= and ?q=%20 ⇒ upstream q has NO name contains clause", async () => {
  up = json([]); const { base, cookie } = await startApp();
  for (const p of ["/api/files?q=", "/api/files?q=%20"]) {
    const r = await fetch(`${base}${p}`, { headers: { cookie } });
    assert.equal(r.status, 200, `${p} ⇒ 200`);
    assert.equal(upstream(reqs.length - 1).searchParams.get("q"), ROOT_Q, `${p} ⇒ no name contains clause (q === ROOT_Q)`);
  }
});

test("m11 pin: non-numeric pageSize (abc) ⇒ 400 {error:bad_request} with ZERO upstream (shared validateListQuery)", async () => {
  const { base, cookie } = await startApp(); const r = await fetch(`${base}/api/files?pageSize=abc`, { headers: { cookie } });
  assert.equal(r.status, 400, "non-numeric pageSize ⇒ 400");
  assert.deepEqual(await r.json(), { error: "bad_request" });
  assert.equal(reqs.length, 0, "non-numeric pageSize dispatches ZERO upstream");
});
