// T5 bundle gate (m8 / M-11): gzip(dist/driveplayer.js) + gzip(dist/driveplayer.css) <= Number(process.env.BUNDLE_GATE_BYTES || 153600).
// NEW-4 falsy-empty guard: `||` (NOT `??`) — BUNDLE_GATE_BYTES="" must resolve to 153600 (Number("") === 0 would brick the gate).
// M-11 read-only contract: this gate NEVER writes, moves, or mutates any repository file in any branch; it only measures and exits.
// ORCHESTRATOR RESOLUTION 1: pre-T6 (src/main.ts absent AND dist artifacts absent) => exit 0 no-op notice; from T6 on, src/main.ts
// present makes BOTH artifacts mandatory — a missing artifact is a failed build (exit 1), preserving release-gate strength.
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const entry = new URL("../src/main.ts", import.meta.url);
const js = new URL("../dist/driveplayer.js", import.meta.url);
const css = new URL("../dist/driveplayer.css", import.meta.url);
const haveJs = existsSync(js);
const haveCss = existsSync(css);
const limit = Number(process.env.BUNDLE_GATE_BYTES || 153600); // NEW-4 `||` idiom: '' => 153600 default; M3: parsed limit validated fail-closed BEFORE any comparison (total > NaN is always false)
if (!Number.isFinite(limit)) { console.error(`bundleGate: FAIL invalid BUNDLE_GATE_BYTES="${process.env.BUNDLE_GATE_BYTES}" (expected a finite byte count)`); process.exit(1); }
if (!existsSync(entry) && !haveJs && !haveCss) {
  console.log("bundleGate: src/main.ts and dist artifacts absent — pre-T6 no-op pass");
  process.exit(0);
}
if (!haveJs || !haveCss) {
  console.error(`bundleGate: FAIL missing dist artifact(s): driveplayer.js=${haveJs} driveplayer.css=${haveCss} (run npm run build; src/main.ts exists => artifacts are mandatory)`);
  process.exit(1);
}
const gzJs = gzipSync(readFileSync(js)).length;
const gzCss = gzipSync(readFileSync(css)).length;
const total = gzJs + gzCss;
if (total > limit) {
  console.error(`bundleGate: FAIL gzip(driveplayer.js)=${gzJs} B + gzip(driveplayer.css)=${gzCss} B = ${total} B > BUNDLE_GATE_BYTES=${limit} B`);
  process.exit(1);
}
console.log(`bundleGate: OK gzip(driveplayer.js)=${gzJs} B + gzip(driveplayer.css)=${gzCss} B = ${total} B <= ${limit} B`);
