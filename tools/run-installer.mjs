#!/usr/bin/env node
/**
 * Cross-platform installer dispatcher for npm scripts:
 *   node tools/run-installer.mjs voice   →  install/voice.bat (Windows)
 *                                          install/voice.sh  (Linux/macOS)
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const name = process.argv[2];
if (!name || !/^[a-z0-9-]+$/.test(name)) {
  console.error("usage: node tools/run-installer.mjs <installer-name>");
  process.exit(2);
}
const windows = process.platform === "win32";
const file = path.join(process.cwd(), "install", `${name}.${windows ? "bat" : "sh"}`);
if (!fs.existsSync(file)) {
  console.error(`no such installer: ${file}`);
  process.exit(2);
}
const result = windows
  ? spawnSync("cmd", ["/c", file], { stdio: "inherit", windowsHide: false })
  : spawnSync("bash", [file], { stdio: "inherit" });
process.exit(result.status ?? 1);
