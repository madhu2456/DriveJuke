// T5 client build (esbuild): src/main.ts -> dist/driveplayer.js (+ CSS sibling dist/driveplayer.css).
// ORCHESTRATOR RESOLUTION 1 — absence-tolerant pre-T6: no src/main.ts => one-line notice, exit 0, dist/ NOT created.
// Post-T6 strict: real bundle; an esbuild failure rejects (unhandled => non-zero exit), so gate:bundle sees a failed build.
import { existsSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const entry = new URL("../src/main.ts", import.meta.url);
if (!existsSync(entry)) {
  console.log("build: src/main.ts absent — skipping client build");
  process.exit(0);
}
await build({
  entryPoints: [fileURLToPath(entry)],
  bundle: true,
  format: "esm",
  minify: true,
  outfile: fileURLToPath(new URL("../dist/driveplayer.js", import.meta.url)),
  logLevel: "info",
});
// CSS sibling contract: esbuild emits dist/driveplayer.css whenever the entry graph imports CSS; keep the artifact present for gate:bundle even when it does not.
const css = new URL("../dist/driveplayer.css", import.meta.url);
if (!existsSync(css)) writeFileSync(css, "");
