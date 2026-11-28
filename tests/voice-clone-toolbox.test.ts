import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";
import { resolveVoicePython } from "../src/python.js";

/**
 * The Python toolbox is driven by the TypeScript side through four
 * subcommands and a stdout protocol. These checks need the voice engine
 * environment (`.venv-voice`); without it they are skipped, not failed.
 */

function enginePython(): string | null {
  try {
    return resolveVoicePython().command;
  } catch {
    return null;
  }
}

const python = enginePython();
const script = path.join("tools", "python", "voice_clone.py");

describe("voice engine toolbox", { skip: python ? false : "voice engine not installed (.venv-voice)" }, () => {
  test("exposes analyze, profile, serve and warmup", () => {
    const result = spawnSync(python!, [script, "--help"], { encoding: "utf8", timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    // Library chatter and help text go to stderr; stdout is reserved for protocol lines.
    assert.equal(result.stdout, "");
    for (const command of ["analyze", "profile", "serve", "warmup"]) {
      assert.match(result.stderr, new RegExp(command));
    }
  });

  test("a missing subcommand is a usage error, not a crash", () => {
    const result = spawnSync(python!, [script], { encoding: "utf8", timeout: 60_000 });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /required: command/);
  });
});
