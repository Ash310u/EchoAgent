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

describe("several voices in one worker", () => {
  test("each request is spoken by the voice it names", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const { CloneVoiceEngine } = await import("../src/voice-clone/engine.js");
    const { DEFAULT_SETTINGS } = await import("../src/voice-clone/profile.js");
    const worker = path.join("tests", "fixtures", "voice", "fake-worker.mjs");
    const voices = { ashu: { conds: "ashu.pt", settings: DEFAULT_SETTINGS }, ai: { conds: null, settings: DEFAULT_SETTINGS } };
    const engine = new CloneVoiceEngine("podcast", "", DEFAULT_SETTINGS, process.cwd(), { command: process.execPath, args: [worker] }, voices);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-multi-"));
    try {
      const said = async (voice: string | undefined, file: string) => {
        await engine.synthesize("hello", path.join(dir, file), undefined, undefined, voice);
        return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).voice;
      };
      assert.equal(await said("ai", "a.wav"), "ai");
      assert.equal(await said("ashu", "b.wav"), "ashu");
      assert.equal(await said(undefined, "c.wav"), "ashu");
      await assert.rejects(said("nobody", "d.wav"), /unknown voice/);
    } finally {
      await engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the worker is told which model to load", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const { CloneVoiceEngine } = await import("../src/voice-clone/engine.js");
    const { DEFAULT_SETTINGS } = await import("../src/voice-clone/profile.js");
    const worker = path.join("tests", "fixtures", "voice", "fake-worker.mjs");
    const voices = { ashu: { conds: null, reference: "reference.wav", settings: DEFAULT_SETTINGS } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-model-"));
    const run = async (model?: "standard" | "turbo") => {
      const engine = new CloneVoiceEngine("podcast", "", DEFAULT_SETTINGS, process.cwd(), { command: process.execPath, args: [worker] }, voices, model);
      try {
        const file = path.join(dir, `${model}.wav`);
        await engine.synthesize("[laugh] hello", file, undefined, undefined, "ashu");
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } finally {
        await engine.close();
      }
    };
    try {
      assert.equal((await run()).model, "standard");
      const turbo = await run("turbo");
      assert.equal(turbo.model, "turbo");
      assert.equal(turbo.text, "[laugh] hello");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
