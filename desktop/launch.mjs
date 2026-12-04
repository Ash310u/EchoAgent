#!/usr/bin/env node
/**
 * Opens the Voice Studio desktop app:  npm run app
 *
 * - Fetches the Electron binary when npm skipped its download script (newer npm
 *   versions only run install scripts that were approved).
 * - Clears ELECTRON_RUN_AS_NODE, which would make Electron act as plain Node
 *   when this is started from inside another Electron app's terminal.
 * - On Linux, passes --no-sandbox only when Chromium's sandbox helper is not
 *   set up (it must be owned by root with the setuid bit); the app only shows
 *   pages of its own local server.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));

function electronBinary() {
  const pkg = path.dirname(require.resolve("electron/package.json"));
  const pathFile = path.join(pkg, "path.txt");
  if (!fs.existsSync(pathFile) || !fs.existsSync(path.join(pkg, "dist", fs.readFileSync(pathFile, "utf8").trim()))) {
    console.log("Downloading the Electron runtime (one time)…");
    const result = spawnSync(process.execPath, [path.join(pkg, "install.js")], { cwd: pkg, stdio: "inherit" });
    if (result.status !== 0) throw new Error("Could not download Electron. Check the network and run: npm run app");
  }
  return path.join(pkg, "dist", fs.readFileSync(pathFile, "utf8").trim());
}

/** True when Chromium's setuid sandbox helper cannot work, so Electron would refuse to start. */
export function needsNoSandbox(binary, platform = process.platform) {
  if (platform !== "linux") return false;
  try {
    const helper = fs.statSync(path.join(path.dirname(binary), "chrome-sandbox"));
    return !(helper.uid === 0 && (helper.mode & 0o4000));
  } catch {
    return true;
  }
}

const binary = electronBinary();
const args = [root, ...process.argv.slice(2)];
if (needsNoSandbox(binary)) args.unshift("--no-sandbox");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(binary, args, { cwd: root, env, stdio: "inherit" });
child.on("exit", code => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
