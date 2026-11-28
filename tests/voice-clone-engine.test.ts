import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { lineSplitter, parseProtocolLine } from "../src/voice-clone/engine.js";

describe("engine protocol", () => {
  test("only prefixed JSON object lines are protocol messages", () => {
    assert.deepEqual(parseProtocolLine('@@voice {"ready": true}'), { ready: true });
    assert.equal(parseProtocolLine("Sampling: 10%|█"), null);
    assert.equal(parseProtocolLine("@@voice not json"), null);
    assert.equal(parseProtocolLine("@@voice [1,2]"), null);
  });

  test("the line splitter buffers partial chunks", () => {
    const lines: string[] = [];
    const feed = lineSplitter(line => lines.push(line));
    feed("@@voice {\"a\"");
    feed(":1}\nnext");
    feed(" line\n");
    assert.deepEqual(lines, ['@@voice {"a":1}', "next line"]);
  });
});

describe("engine lifecycle", () => {
  test("closing the idle worker does not end the parent process early", async () => {
    const { spawnSync } = await import("node:child_process");
    const script = path.join("tests", "fixtures", "voice", "engine-lifecycle.ts");
    const result = spawnSync(process.execPath, ["--import", "tsx", script], { encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /synthesized\s+after-close/);
  });
});
