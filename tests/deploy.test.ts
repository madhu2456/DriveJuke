import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Step 6: literals moved to the canonical .com host + NEWPORT 3004 (Steps 12/13/15 planned reds). The .com.conf is
// read lazily (empty string until Step 12 creates it) so each vhost literal fails on its own assertion with clear
// attribution instead of an ENOENT module-load crash that would suppress every other deploy test. Step 12 must
// create deploy/nginx/drivejuke.madhudadi.com.conf for the file to load green. D4b-block below carries the NEWPORT/
// .com strict-healthz contract (supersedes the old curl-shape pins). The pre-existing D5-appended test at file end is preserved.
// Direct-origin RED phase (SEC-DIRECT-01/02/03/05/06): pins below require the Spaceship-only vhost/docs state
// (LE cert paths, origin STS without preload, limit_req_status 429, case-insensitive auth location, no Cloudflare
// terms in runbooks). Failures are intended until devops (vhost) and content (docs) land their rewrites.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const confPath = join(ROOT, "deploy/nginx/drivejuke.madhudadi.com.conf");
const conf = existsSync(confPath) ? readFileSync(confPath, "utf8") : "";
const unit = readFileSync(join(ROOT, "deploy/systemd/drivejuke.service"), "utf8");
const flow = readFileSync(join(ROOT, ".github/workflows/deploy.yml"), "utf8");
const times = (s: string, t: string): number => s.split(t).length - 1;

test("D4a vhost literals (direct-origin): server_name, 1m body cap, authlimit, acme, LE TLS, loopback proxy", () => {
  for (const lit of ["server_name drivejuke.madhudadi.com", "client_max_body_size 1m", "limit_req zone=authlimit", "proxy_buffering off", "X-Forwarded-For", "X-Forwarded-Proto", "root /var/www/certbot", "ssl_certificate "]) assert.ok(conf.includes(lit), `conf missing: ${lit}`);
  assert.equal(times(conf, "server_name drivejuke.madhudadi.com"), 2, "server_name literal in BOTH server blocks, canonical .com only (no simultaneous .in+.com)");
  assert.equal(times(conf, "proxy_pass http://127.0.0.1:3004;"), 2, "slash-protection: both locations proxy verbatim to 127.0.0.1:3004 (NEWPORT) with NO URI path (C.8)");
  assert.ok(!conf.includes("madhudadi.in"), "zero .in residue in the renamed vhost");
  assert.ok(!conf.includes("127.0.0.1:3003"), "zero 3003 residue: chatbot port never reused");
  assert.ok(!conf.includes("0.0.0.0") && !unit.includes("0.0.0.0"), "file-wide negative: no 0.0.0.0 in vhost or unit");
  // Direct-origin positive pins (SEC-DIRECT-01/02/05/06) — red until the vhost rewrite lands (devops-owned).
  for (const lit of ["location ~* ^/api/auth/", "/etc/letsencrypt/live/drivejuke.madhudadi.com/fullchain.pem", "/etc/letsencrypt/live/drivejuke.madhudadi.com/privkey.pem", "Strict-Transport-Security", "max-age=63072000; includeSubDomains", "limit_req_status 429"]) assert.ok(conf.includes(lit), `conf missing direct-origin literal: ${lit}`);
  assert.ok(!conf.includes("location /api/auth/ {"), "conf must not retain prefix-only auth location selection form: location /api/auth/ {");
  assert.ok(!conf.includes("/etc/ssl/madhudadi.com"), "conf must not retain CF-era cert path: /etc/ssl/madhudadi.com");
  assert.ok(!conf.includes("includeSubDomains; preload"), "conf STS value must not carry preload token: includeSubDomains; preload");
});

test("D4a provenance: all THREE artifact file-headers cite copy-model + G2-2 (M-2)", () => {
  for (const [i, src] of [conf, unit, flow].entries()) {
    const header = src.split("\n").slice(0, i === 2 ? 3 : 4).join("\n");
    assert.ok(header.includes("copy-model") && header.includes("G2-2"), `artifact #${i} header must cite copy-model and G2-2`);
  }
});

test("D4a unit literals: absolute node, env-file entry, restart policy, ExecStart-scoped --watch negative", () => {
  for (const lit of ["/home/madhu/.nvm/versions/node/v24.14.1/bin/node", "--env-file=.env server/index.ts", "Restart=on-failure", "After=network.target", "Environment=NODE_ENV=production", "User=madhu", "WorkingDirectory=/opt/driveplayer"]) assert.ok(unit.includes(lit), `unit missing: ${lit}`);
  assert.doesNotMatch(unit, /^\s*ExecStart=.*--watch/m, "ExecStart-scoped negative: NO --watch in the prod unit");
});

test("D4a secret sweep: grep -E (SECRET|_KEY)=. over deploy/ is empty", () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const f of walk(join(ROOT, "deploy"))) assert.doesNotMatch(readFileSync(f, "utf8"), /(SECRET|_KEY)=./, `secret material in ${f}`);
});

test("D4a workflow invariants (1/2): never-push, test-gates-deploy, bounded jobs, rollback", () => {
  assert.equal(times(flow, "git push"), 0, "constraint 13: pipeline NEVER pushes (USER-initiated only)");
  assert.ok(flow.indexOf("test:") < flow.indexOf("deploy:"), "test job FIRST in file order");
  assert.ok(flow.indexOf("npm ci") < flow.indexOf("npm run typecheck") && flow.indexOf("npm run typecheck") < flow.indexOf("npm run test"), "test job: npm ci -> npm run typecheck -> npm run test");
  assert.ok(flow.includes("49933ea5288caeca8642d1e84afbd3f7d6820020"), "setup-node SHA-pinned 49933ea5 # v4.4.0");
  assert.ok(flow.includes("needs: [test]") && flow.includes("if: github.ref == 'refs/heads/main'") && flow.includes("environment: production"), "deploy gated: needs + main-ref if + environment");
  assert.equal(times(flow, "timeout-minutes: 15"), 2, "timeout-minutes: 15 exactly twice");
  assert.ok(flow.includes('PREV_SHA=$(git -C /opt/driveplayer rev-parse --verify -q HEAD 2>/dev/null || echo "")'), "PREV_SHA captured BEFORE sync (--verify -q: empty on first deploy, not literal HEAD)");
  assert.equal(times(flow, "rev-parse HEAD"), 0, "bare rev-parse HEAD absent (bare form prints literal HEAD on unborn HEAD, defeating || echo \"\" fallback)");
  assert.ok(flow.includes('git reset --hard "$PREV_SHA"') && flow.includes("exit 1"), "rollback branch + fail-exit");
  assert.ok(flow.includes("concurrency:") && flow.includes("cancel-in-progress: false"), "concurrency guard with cancel-in-progress: false");
});

test("D4a workflow invariants (2/2): sudo -n, bootstrap, healthz, build->gates->restart, name-only secrets", () => {
  assert.ok(flow.includes("sudo -n systemctl restart drivejuke") && !flow.includes("sudo systemctl"), "scoped NOPASSWD sudo -n restart; bare sudo systemctl absent");
  assert.ok(flow.includes("git init") && flow.includes("https://github.com/madhu2456/DriveJuke.git") && flow.includes("git checkout -B main origin/main"), "clone/bootstrap-if-absent present");
  const curls = flow.split("\n").filter((l) => l.includes("curl"));
  assert.equal(curls.length, 2, "healthz poll + final health check");
  assert.ok(curls.every((l) => l.includes("--max-time 5") && l.includes("/healthz")), "both healthz curls carry --max-time 5");
  // Step 6 strict healthz (supersedes old curl-shape pins): HTTP 200 AND ok:true body, fail on 3xx.
  assert.ok(flow.includes('"ok":true'), "workflow must assert the ok:true body literal (identity, not mere reachability)");
  assert.ok(flow.includes("%{http_code}"), "workflow must capture %{http_code} for the 200-equality shape");
  assert.ok(flow.includes('"200"'), "workflow must require HTTP 200 equality (3xx incl. 307 fails)");
  assert.equal(times(flow, "http://127.0.0.1:3004/healthz"), 2, "both healthz curls target NEWPORT 3004");
  assert.ok(!curls.some((l) => l.includes("curl -sf") && l.includes("/healthz")), "NO bare curl -sf healthz acceptance line (307 false-green)");
  assert.ok(flow.includes("if !") && flow.includes("/healthz"), "healthz final assert gates rollback");
  assert.ok(flow.includes("fingerprint"), "host-key fingerprint note present");
  assert.ok(flow.indexOf("npm run build") < flow.indexOf("gate:bundle") && flow.indexOf("gate:bundle") < flow.indexOf("gate:cdn") && flow.indexOf("gate:cdn") < flow.indexOf("sudo -n systemctl restart drivejuke"), "order: build -> BOTH gates -> restart (restart target contains drivejuke)");
  assert.ok(flow.includes("cd /opt/driveplayer") && unit.includes("WorkingDirectory=/opt/driveplayer"), "workflow cd matches unit WorkingDirectory=/opt/driveplayer");
  for (const s of ["secrets.SSH_PRIVATE_KEY", "secrets.SERVER_HOST", "secrets.SERVER_USER", "secrets.SERVER_HOST_FINGERPRINT"]) assert.ok(flow.includes(s), `name-only secret ref missing: ${s}`);
  assert.ok(!/BEGIN [A-Z ]* PRIVATE KEY/.test(flow), "no private-key material in workflow");
  const ips = flow.match(/\b\d+\.\d+\.\d+\.\d+\b/g) ?? [];
  assert.ok(ips.every((ip) => ip === "127.0.0.1"), `only loopback healthz IP permitted in workflow, found: ${ips}`);
});

const doc = readFileSync(join(ROOT, "docs/deploy.md"), "utf8");
const SUDOERS = "madhu ALL=(root) NOPASSWD: /usr/bin/systemctl restart drivejuke, /usr/bin/systemctl reload nginx";

test("D4b anchors: docs/deploy.md carries every D4b Symbol-Signature literal", () => {
  for (const lit of ["152.53.254.183", "/etc/nginx/sites-available/drivejuke.madhudadi.com", "client_max_body_size 1m", "limit_req zone=authlimit", "proxy_buffering off", "v24.14.1", "Restart=on-failure", "NODE_ENV=production", "mode 600", "PORT=3004", "PUBLIC_ORIGIN=https://drivejuke.madhudadi.com", "OWNER_EMAIL", "BUNDLE_GATE_BYTES=153600", "https://drivejuke.madhudadi.com/api/auth/callback", "nginx -t", "systemd-analyze verify", "/?auth_error=forbidden", "access restricted — invite-only", "redirect_uri=[^&]*", "copy-model", "planner amendment", "curl --resolve", "SSH_PRIVATE_KEY", "workflow_dispatch", "git init", "https://github.com/madhu2456/DriveJuke.git", "NOPASSWD", "/etc/sudoers.d/drivejuke", "visudo -cf", "sudo -n", "fingerprint", "npm ci", "npm run build", "npm run gate:bundle", "npm run gate:cdn", "USER-EXECUTED"]) assert.ok(doc.includes(lit), `deploy.md missing: ${lit}`);
  assert.ok(!doc.includes("drivejuke.madhudadi.in"), "zero .in residue in docs/deploy.md (single canonical .com)");
  assert.ok(!doc.includes("PORT=3003"), "zero PORT=3003 residue in docs/deploy.md");
  // Direct-origin anchors replacing the removed "Full (strict)" pin — red until the runbook rewrite lands (content-owned).
  for (const lit of ["/etc/letsencrypt/live/drivejuke.madhudadi.com/fullchain.pem", "/etc/letsencrypt/live/drivejuke.madhudadi.com/privkey.pem", "Strict-Transport-Security", "max-age=63072000; includeSubDomains", "location ~* ^/api/auth/", "limit_req_status 429"]) assert.ok(doc.includes(lit), `deploy.md missing direct-origin literal: ${lit}`);
});

test("D4b structure: Gate 0 = 21 numbered points, 9 ops items in order, npm chain order, NO --watch only", () => {
  const g0 = doc.slice(doc.indexOf("## Gate 0"), doc.indexOf("## 1..9"));
  assert.equal((g0.match(/^\d+\. /gm) ?? []).length, 21, "Gate 0 carries all 21 numbered points");
  const ops = doc.slice(doc.indexOf("## 1..9"), doc.indexOf("## Environment inventory"));
  let prev = -1;
  for (const m of ["**DNS:**", "**vhost:**", "**TLS:**", "**systemd:**", "**env file:**", "**app prerequisites:**", "**validation gate:**", "**deploy flow:**", "**build/bootstrap:**"]) {
    const i = ops.indexOf(m);
    assert.ok(i > prev, `ops item missing or out of order: ${m}`);
    prev = i;
  }
  assert.ok(doc.indexOf("npm ci") < doc.indexOf("npm run build") && doc.indexOf("npm run build") < doc.indexOf("npm run gate:bundle") && doc.indexOf("npm run gate:bundle") < doc.indexOf("npm run gate:cdn"), "literal sequence npm ci -> npm run build -> npm run gate:bundle -> npm run gate:cdn");
  for (const line of doc.split("\n")) if (line.includes("--watch")) assert.ok(line.includes("NO `--watch`"), `--watch outside a NO-prohibition: ${line}`);
  assert.ok(ops.includes("location ~* ^/api/auth/"), "ops item 2 (vhost) must describe the case-insensitive auth location: location ~* ^/api/auth/");
  assert.ok(!ops.includes("location /api/auth/"), "ops item 2 (vhost) must not claim the prefix-only auth location: location /api/auth/");
});

test("D4b DoD: secret sweep 0, silent-boot-green cites, staging warning, direct-origin TLS notes", () => {
  assert.equal((doc.match(/(DP_SESSION_KEY|DRIVEJUKE_TOKEN_KEY|GOOGLE_CLIENT_SECRET)=[A-Za-z0-9+/]/g) ?? []).length, 0, "secret sweep: no key=value material in runbook");
  assert.ok(doc.includes("static.ts:13-15") && doc.includes("healthz.ts:7") && doc.includes("gates are the health signal"), "silent-boot-green failure mode documented (static.ts:13-15 / healthz.ts:7 / gates are the health signal)");
  assert.ok(!doc.includes("NO `.gitignore` exists") && doc.includes("explicit-path staging is mandatory"), "Step 6/9: .gitignore now ships (SEC-STAGING-01); explicit-path staging remains mandatory");
  assert.ok(doc.includes(".gitignore"), "runbook must reference the shipped .gitignore");
  const origin = doc.slice(doc.indexOf("## Origin/TLS notes"));
  assert.ok(doc.includes("## Origin/TLS notes"), "deploy.md missing direct-origin section heading: ## Origin/TLS notes");
  for (const lit of ["Spaceship", "HTTP-01", "certbot", "/etc/letsencrypt/live/drivejuke.madhudadi.com/fullchain.pem", "/etc/letsencrypt/live/drivejuke.madhudadi.com/privkey.pem", "Strict-Transport-Security", "max-age=63072000; includeSubDomains", "limit_req_status 429", "$binary_remote_addr", "direct-IP", "location ~* ^/api/auth/", "case-insensitive"]) assert.ok(origin.includes(lit), `Origin/TLS notes section missing direct-origin literal: ${lit}`);
  assert.ok(!origin.includes("location /api/auth/"), "Origin/TLS notes must not claim the prefix-only auth location: location /api/auth/");
  assert.ok(!origin.includes("includeSubDomains; preload"), "Origin/TLS notes STS value must not carry preload token: includeSubDomains; preload");
});

test("D4b cross-artifact: exact sudoers rule, first-deploy clone commands, healthz parity, secret names by name only", () => {
  assert.ok(doc.includes(SUDOERS), "Gate 0 item 21: exact scoped NOPASSWD rule");
  assert.ok(doc.includes("git remote add origin https://github.com/madhu2456/DriveJuke.git") && doc.includes("git checkout -B main origin/main"), "first-deploy clone/bootstrap commands present");
  assert.ok(doc.includes("http://127.0.0.1:3004/healthz") && flow.includes("http://127.0.0.1:3004/healthz"), "healthz path runbook <-> workflow parity at NEWPORT 3004 (app route GET /healthz)");
  for (const s of ["SSH_PRIVATE_KEY", "SERVER_HOST", "SERVER_USER", "SERVER_HOST_FINGERPRINT"]) assert.ok(doc.includes(s), `secret name missing: ${s}`);
});

const setup = readFileSync(join(ROOT, "docs/setup.md"), "utf8");

test("D5 anchors: docs/setup.md duality + privacy qualification + register write-back literals", () => {
  assert.ok(setup.includes("PUBLIC_ORIGIN"), "setup.md missing PUBLIC_ORIGIN (L12 env keys + duality)");
  assert.ok(times(setup, "OWNER_EMAIL") >= 2, `setup.md OWNER_EMAIL count ${times(setup, "OWNER_EMAIL")} < 2 (env inventory + F3 privacy/erasure)`);
  assert.ok(setup.includes("trust proxy"), "setup.md missing P2 no-trust-proxy revisit trigger");
  assert.ok(setup.includes("no-reverse-proxy-v1"), "setup.md missing literal superseded token no-reverse-proxy-v1");
  assert.ok(setup.includes("proxy_pass"), "setup.md missing live verbatim proxy_pass rule");
});

// Direct-origin global sweep (SEC-DIRECT-03/07): no Cloudflare-era term remains in either runbook (content-owned red).
test("Direct-origin sweep: no Cloudflare-era term in docs/deploy.md or docs/setup.md", () => {
  const terms: [string, RegExp][] = [
    ["Cloudflare", /\bCloudflare\b/i],
    ["Full (strict)", /Full \(strict\)/],
    ["CF-CacheStatus", /\bCF-CacheStatus\b/],
    ["Development Mode", /\bDevelopment Mode\b/i],
    ["edge HSTS", /\bedge[ -]HSTS\b/i],
    ["edge cache", /\bedge cache\b/i],
    ["edge must never cache", /\bedge must never cache\b/i],
    ["edge-side", /\bedge-side\b/i],
    ["Edge/TLS", /\bEdge\/TLS\b/],
  ];
  for (const [name, src] of [["docs/deploy.md", doc], ["docs/setup.md", setup]] as [string, string][]) for (const [label, re] of terms) assert.ok(!re.test(src), `${name} still contains forbidden Cloudflare-era term: ${label}`);
});

test("D4a PREV_SHA first-deploy semantics", () => {
  const capture = 'PREV_SHA=$(git -C /opt/driveplayer rev-parse --verify -q HEAD 2>/dev/null || echo "")';
  const captureIdx = flow.indexOf(capture);
  const syncIdx = flow.indexOf("git fetch origin main && git reset --hard origin/main");
  const guardIdx = flow.indexOf('if [ -n "$PREV_SHA" ]');
  assert.ok(captureIdx >= 0, `corrected PREV_SHA capture present: ${capture}`);
  assert.ok(syncIdx >= 0, "sync literal present: git fetch origin main && git reset --hard origin/main");
  assert.ok(guardIdx >= 0, 'guard literal present: if [ -n "$PREV_SHA" ]');
  assert.ok(captureIdx < syncIdx, "PREV_SHA captured BEFORE sync (git fetch/reset --hard origin/main)");
  assert.ok(captureIdx < guardIdx, 'PREV_SHA captured BEFORE rollback guard (if [ -n "$PREV_SHA" ])');
  assert.ok(flow.includes('if [ -n "$PREV_SHA" ]'), "rollback guard retained");
  assert.ok(flow.includes('git reset --hard "$PREV_SHA"'), "rollback reset retained");
  assert.ok(flow.includes("exit 1"), "fail-exit retained after guarded rollback");
});

test("D4a fail-closed host-key verification (C1)", () => {
  assert.equal(times(flow, ">> ~/.ssh/known_hosts"), 0, "no blind known_hosts append: >> ~/.ssh/known_hosts absent");
  assert.equal(times(flow, "ssh-keyscan -H"), 0, "no bare ssh-keyscan -H append form");
  assert.ok(flow.includes('SERVER_HOST_FINGERPRINT: ${{ secrets.SERVER_HOST_FINGERPRINT }}'), "env maps SERVER_HOST_FINGERPRINT from secrets");
  assert.ok(flow.includes('ssh-keyscan -t ed25519 -H "$SERVER_HOST" > ~/.ssh/known_hosts.scan'), "keyscan to temp scan file only");
  assert.ok(flow.includes("ssh-keygen -lf ~/.ssh/known_hosts.scan"), "fingerprint extracted via ssh-keygen -lf on scan file");
  assert.ok(flow.includes("| awk '{print $2}'"), "field 2 (SHA256 token) extracted via awk");
  assert.ok(flow.includes('[ "$ACTUAL_FINGERPRINT" != "$SERVER_HOST_FINGERPRINT" ]'), "exact compare actual vs expected fingerprint");
  assert.ok(flow.includes("host-key fingerprint mismatch: aborting before SSH connect"), "mismatch abort message before connect");
  assert.ok(flow.includes("mv ~/.ssh/known_hosts.scan ~/.ssh/known_hosts"), "verified scan installed via mv");
  assert.ok(flow.includes("chmod 600 ~/.ssh/known_hosts"), "known_hosts installed mode 600");
  const sshIdx = flow.indexOf("ssh -i ~/.ssh/id_ed25519");
  assert.ok(sshIdx >= 0, "ssh connect line present");
  assert.ok(flow.indexOf('[ "$ACTUAL_FINGERPRINT" != "$SERVER_HOST_FINGERPRINT" ]') < sshIdx, "compare/mismatch exit precedes ssh connect");
  assert.ok(flow.indexOf("mv ~/.ssh/known_hosts.scan ~/.ssh/known_hosts") < sshIdx, "mv install precedes ssh connect");
  assert.ok(doc.includes("SERVER_HOST_FINGERPRINT"), "doc names SERVER_HOST_FINGERPRINT secret");
  assert.ok(doc.includes("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub"), "doc gives out-of-band fingerprint command");
  assert.ok(doc.includes("SHA256:"), "doc describes SHA256 fingerprint token");
  assert.ok(!doc.includes("known_hosts append"), "doc must not retain known_hosts append wording");
});

// nvm-sourcing RED (fix_round 1/3): the remote `bash -s` heredoc session must load nvm before its
// first `npm ci` (and thus also cover the rollback `npm ci` in the same session), because the server
// node lives under nvm and is absent from the non-login SSH PATH. Verbatim bound forms for developer,
// inserted after `cd /opt/driveplayer`:
//   export NVM_DIR="$HOME/.nvm"
//   [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
// Ordering is scoped to the remote session (after `cd /opt/driveplayer`): the workflow-global first
// `npm ci` is the runner test job, which precedes the SSH heredoc and must not anchor this pin.
test("D4a workflow nvm-sourcing: NVM_DIR export + guarded nvm.sh source before first remote npm ci", () => {
  const exportRe = /export\s+NVM_DIR="\$HOME\/\.nvm"/;
  const sourceRe = /\[\s*-s\s+"\$NVM_DIR\/nvm\.sh"\s*\]\s*&&\s*\.\s+"\$NVM_DIR\/nvm\.sh"/;
  const cdIdx = flow.indexOf("cd /opt/driveplayer");
  const exportIdx = flow.search(exportRe);
  const sourceIdx = flow.search(sourceRe);
  const remoteNpmCiIdx = cdIdx >= 0 ? flow.indexOf("npm ci", cdIdx) : -1;
  assert.match(flow, exportRe, 'remote script must contain verbatim bound form: export NVM_DIR="$HOME/.nvm"');
  assert.match(flow, sourceRe, 'remote script must contain verbatim bound form: [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"');
  assert.ok(cdIdx >= 0, "anchor present: cd /opt/driveplayer (remote session start for npm-ci scoping)");
  assert.ok(remoteNpmCiIdx >= 0, "remote npm ci present after cd /opt/driveplayer");
  assert.ok(cdIdx < exportIdx, "NVM_DIR export occurs after cd /opt/driveplayer (bound insertion point, inside remote session)");
  assert.ok(exportIdx < sourceIdx, "NVM_DIR export precedes nvm.sh sourcing");
  assert.ok(sourceIdx < remoteNpmCiIdx, "nvm.sh sourcing occurs BEFORE first npm ci in the remote bash -s session");
});
