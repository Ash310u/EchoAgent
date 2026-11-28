import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CONSENT_LINE_ID,
  countWords,
  lineIdFromFilename,
  loadReadingScript,
  parseReadingScript,
  summarizeScript,
} from "../src/voice-clone/reading-script.js";

describe("reading script", () => {
  test("the shipped script parses with a consent line and three parts", () => {
    const lines = loadReadingScript();
    assert.equal(lines[0].id, CONSENT_LINE_ID);
    assert.equal(new Set(lines.map(line => line.id)).size, lines.length);
    const summary = summarizeScript(lines);
    assert.deepEqual(summary.map(entry => entry.part), ["consent", "core", "narration"]);
  });

  test("the required core stays short to read but long enough to clone from", () => {
    const core = summarizeScript(loadReadingScript()).find(entry => entry.part === "core")!;
    assert.ok(core.minutes >= 2, `core holds only ${core.minutes} min of speech`);
    assert.ok(core.minutes <= 3.5, `core grew to ${core.minutes} min; keep the required reading short`);
  });

  test("every core line is long enough to be useful to the engine", () => {
    for (const line of loadReadingScript().filter(item => item.part === "core")) {
      assert.ok(line.words >= 8, `${line.id} has only ${line.words} words`);
    }
  });

  test("ids from 200 up are the optional extras", () => {
    const lines = parseReadingScript("L000 | consent\nL001 | core line\nL201 | extra paragraph");
    assert.deepEqual(lines.map(line => line.part), ["consent", "core", "narration"]);
  });

  test("headings become the section of the lines below them", () => {
    const lines = parseReadingScript("## Consent\nL000 | a\n### Every sound\nL001 | b");
    assert.deepEqual(lines.map(line => line.section), ["Consent", "Every sound"]);
  });

  test("duplicate ids and a missing consent line are errors", () => {
    assert.throws(() => parseReadingScript("L000 | a\nL001 | b\nL001 | c"), /duplicate/);
    assert.throws(() => parseReadingScript("L001 | b"), /consent/);
  });

  test("words are counted without punctuation-only tokens", () => {
    assert.equal(countWords("Wait — it's free? Yes, 100%."), 5);
  });

  test("line ids are recognised in recorder and hand-named filenames", () => {
    assert.equal(lineIdFromFilename("L042.webm"), "L042");
    assert.equal(lineIdFromFilename("/x/raw/l007-take2.wav"), "L007");
    assert.equal(lineIdFromFilename("my-long-reading.mp3"), null);
    assert.equal(lineIdFromFilename("L0420.wav"), null);
  });
});
