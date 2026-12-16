// T5 client build (esbuild): src/main.ts -> dist/drivejuke.js (+ CSS sibling dist/drivejuke.css).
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
const plyrEsmEntryPlugin = { name: "plyr-esm-entry", setup(b) { b.onResolve({ filter: /^plyr$/ }, () => ({ path: fileURLToPath(new URL("../node_modules/plyr/dist/plyr.mjs", import.meta.url)) })); }, };
await build({
  entryPoints: [fileURLToPath(entry)],
  plugins: [plyrEsmEntryPlugin],
  bundle: true,
  format: "esm",
  minify: true,
  outfile: fileURLToPath(new URL("../dist/drivejuke.js", import.meta.url)),
  logLevel: "info",
});
// CSS sibling contract: esbuild emits dist/drivejuke.css whenever the entry graph imports CSS; keep the artifact present for gate:bundle even when it does not.
const css = new URL("../dist/drivejuke.css", import.meta.url);
if (!existsSync(css)) writeFileSync(css, "");
