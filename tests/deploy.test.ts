import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const conf = readFileSync(join(ROOT, "deploy/nginx/drivejuke.madhudadi.in.conf"), "utf8");
const unit = readFileSync(join(ROOT, "deploy/systemd/drivejuke.service"), "utf8");
const flow = readFileSync(join(ROOT, ".github/workflows/deploy.yml"), "utf8");
const times = (s: string, t: string): number => s.split(t).length - 1;

test("D4a vhost literals: server_name, 1m body cap, authlimit, acme, TLS, loopback proxy", () => {
  for (const lit of ["server_name drivejuke.madhudadi.in", "client_max_body_size 1m", "limit_req zone=authlimit", "location /api/auth/", "proxy_buffering off", "X-Forwarded-For", "X-Forwarded-Proto", "root /var/www/certbot", "ssl_certificate "]) assert.ok(conf.includes(lit), `conf missing: ${lit}`);
  assert.equal(times(conf, "proxy_pass http://127.0.0.1:3003;"), 2, "slash-protection: both locations proxy verbatim to 127.0.0.1:3003 with NO URI path (C.8)");
  assert.ok(!conf.includes("0.0.0.0") && !unit.includes("0.0.0.0"), "file-wide negative: no 0.0.0.0 in vhost or unit");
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
  assert.ok(flow.includes("PREV_SHA=$(git -C /opt/driveplayer rev-parse HEAD"), "PREV_SHA captured BEFORE sync");
  assert.ok(flow.includes('git reset --hard "$PREV_SHA"') && flow.includes("exit 1"), "rollback branch + fail-exit");
  assert.ok(flow.includes("concurrency:") && flow.includes("cancel-in-progress: false"), "concurrency guard with cancel-in-progress: false");
});

test("D4a workflow invariants (2/2): sudo -n, bootstrap, healthz, build->gates->restart, name-only secrets", () => {
  assert.ok(flow.includes("sudo -n systemctl restart drivejuke") && !flow.includes("sudo systemctl"), "scoped NOPASSWD sudo -n restart; bare sudo systemctl absent");
  assert.ok(flow.includes("git init") && flow.includes("https://github.com/madhu2456/DriveJuke.git") && flow.includes("git checkout -B main origin/main"), "clone/bootstrap-if-absent present");
  const curls = flow.split("\n").filter((l) => l.includes("curl"));
  assert.equal(curls.length, 2, "healthz poll + final health check");
  assert.ok(curls.every((l) => l.includes("--max-time 5") && l.includes("/healthz")), "both healthz curls carry --max-time 5");
  assert.ok(flow.includes("if ! curl") && flow.includes("/healthz >/dev/null"), "healthz final assert gates rollback");
  assert.ok(flow.includes("fingerprint"), "host-key fingerprint note present");
  assert.ok(flow.indexOf("npm run build") < flow.indexOf("gate:bundle") && flow.indexOf("gate:bundle") < flow.indexOf("gate:cdn") && flow.indexOf("gate:cdn") < flow.indexOf("sudo -n systemctl restart drivejuke"), "order: build -> BOTH gates -> restart (restart target contains drivejuke)");
  assert.ok(flow.includes("cd /opt/driveplayer") && unit.includes("WorkingDirectory=/opt/driveplayer"), "workflow cd matches unit WorkingDirectory=/opt/driveplayer");
  for (const s of ["secrets.SSH_PRIVATE_KEY", "secrets.SERVER_HOST", "secrets.SERVER_USER"]) assert.ok(flow.includes(s), `name-only secret ref missing: ${s}`);
  assert.ok(!/BEGIN [A-Z ]* PRIVATE KEY/.test(flow), "no private-key material in workflow");
  const ips = flow.match(/\b\d+\.\d+\.\d+\.\d+\b/g) ?? [];
  assert.ok(ips.every((ip) => ip === "127.0.0.1"), `only loopback healthz IP permitted in workflow, found: ${ips}`);
});

const doc = readFileSync(join(ROOT, "docs/deploy.md"), "utf8");
const SUDOERS = "madhu ALL=(root) NOPASSWD: /usr/bin/systemctl restart drivejuke, /usr/bin/systemctl reload nginx";

test("D4b anchors: docs/deploy.md carries every D4b Symbol-Signature literal", () => {
  for (const lit of ["152.53.254.183", "/etc/nginx/sites-available/drivejuke.madhudadi.in", "client_max_body_size 1m", "limit_req zone=authlimit", "proxy_buffering off", "Full (strict)", "v24.14.1", "Restart=on-failure", "NODE_ENV=production", "mode 600", "PORT=3003", "PUBLIC_ORIGIN=https://drivejuke.madhudadi.in", "OWNER_EMAIL", "BUNDLE_GATE_BYTES=153600", "https://drivejuke.madhudadi.in/api/auth/callback", "nginx -t", "systemd-analyze verify", "/?auth_error=forbidden", "access restricted — invite-only", "redirect_uri=[^&]*", "copy-model", "planner amendment", "curl --resolve", "SSH_PRIVATE_KEY", "workflow_dispatch", "git init", "https://github.com/madhu2456/DriveJuke.git", "NOPASSWD", "/etc/sudoers.d/drivejuke", "visudo -cf", "sudo -n", "fingerprint", "npm ci", "npm run build", "npm run gate:bundle", "npm run gate:cdn", "USER-EXECUTED"]) assert.ok(doc.includes(lit), `deploy.md missing: ${lit}`);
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
});

test("D4b DoD: secret sweep 0, silent-boot-green cites, staging warning, boxed F2 warning", () => {
  assert.equal((doc.match(/(DP_SESSION_KEY|DRIVEJUKE_TOKEN_KEY|GOOGLE_CLIENT_SECRET)=[A-Za-z0-9+/]/g) ?? []).length, 0, "secret sweep: no key=value material in runbook");
  assert.ok(doc.includes("static.ts:13-15") && doc.includes("healthz.ts:7") && doc.includes("gates are the health signal"), "silent-boot-green failure mode documented (static.ts:13-15 / healthz.ts:7 / gates are the health signal)");
  assert.ok(doc.includes("NO `.gitignore`") && doc.includes("explicit-path staging is mandatory"), "staging-discipline / no-.gitignore warning present");
  const edge = doc.slice(doc.indexOf("## Edge/TLS notes"));
  assert.ok(edge.includes("Flexible") && edge.includes("infinite"), "boxed Flexible-loop warning co-occurs in the Edge/TLS section");
});

test("D4b cross-artifact: exact sudoers rule, first-deploy clone commands, healthz parity, secret names by name only", () => {
  assert.ok(doc.includes(SUDOERS), "Gate 0 item 21: exact scoped NOPASSWD rule");
  assert.ok(doc.includes("git remote add origin https://github.com/madhu2456/DriveJuke.git") && doc.includes("git checkout -B main origin/main"), "first-deploy clone/bootstrap commands present");
  assert.ok(doc.includes("http://127.0.0.1:3003/healthz") && flow.includes("http://127.0.0.1:3003/healthz"), "healthz path runbook <-> workflow parity (app route GET /healthz)");
  for (const s of ["SSH_PRIVATE_KEY", "SERVER_HOST", "SERVER_USER"]) assert.ok(doc.includes(s), `secret name missing: ${s}`);
});
