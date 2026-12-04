/**
 * Bundle the Voice Studio server into one JavaScript file for the packaged
 * desktop app, so it runs on Electron's own Node without tsx or node_modules.
 *
 *   node desktop/build-server.mjs     →  desktop/dist/studio.mjs
 */
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "desktop", "dist", "studio.mjs");

await build({
  entryPoints: [path.join(root, "src", "voice-clone", "studio.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
});
console.log(`Bundled the server: ${path.relative(root, outfile)}`);
