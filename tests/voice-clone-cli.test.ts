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

  test("guide gives the line ranges and the readiness thresholds from the real script", () => {
    const { status, out } = cli("guide");
    assert.equal(status, 0);
    assert.match(out, /Core\s+L001–L024/);
    assert.match(out, /minimum: works/);
    assert.match(out, /recommended \(the whole core\)/);
  });

  test("commands that need a profile name say so instead of guessing", () => {
    assert.match(cli("use").out, /Usage:\s+npm run voice:clone -- use <name\|none>/);
    assert.match(cli("init").out, /Give the profile a name/);
    assert.match(cli("init", "../escape").out, /not a valid profile name/);
  });

  test("an unbuilt profile cannot be tested or chosen", () => {
    assert.match(cli("test", "no-such-profile-xyz").out, /not built yet/);
    assert.match(cli("use", "no-such-profile-xyz").out, /not built yet/);
  });
});
