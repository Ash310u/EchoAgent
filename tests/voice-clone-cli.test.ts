import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";

/**
 * `npm run voice:clone` from the outside. Only commands that read are run
 * here, so a developer's real voices/ folder is never touched.
 */

function cli(...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/voice-clone/cli.ts", ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, SHOWCASE_VOICE: "" },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

describe("voice:clone command line", () => {
  test("help lists every command", () => {
    const { status, out } = cli("help");
    assert.equal(status, 0);
    for (const command of ["voice:setup", "voice:studio", "record", "check", "guide", "init", "status", "build", "test", "use", "list"]) {
      assert.match(out, new RegExp(command));
    }
  });

  test("guide and help point at Voice Studio as the easiest way", () => {
    assert.match(cli("help").out, /Easiest: npm run voice:studio/);
    assert.match(cli("guide").out, /Easiest: npm run voice:clone -- record <name>/);
  });

  test("an unknown command prints the help and exits with 2", () => {
    const { status, out } = cli("frobnicate");
    assert.equal(status, 2);
    assert.match(out, /Unknown command "frobnicate"/);
  });

