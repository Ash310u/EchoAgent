import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { splitForSpeech } from "../src/voice-clone/speak.js";
import { isSameOrigin, safeJoin, sanitizeUploadName } from "../src/voice-clone/studio.js";

describe("speaking long text", () => {
  test("sentences are grouped into pieces under the limit", () => {
    const pieces = splitForSpeech("One. Two is here! Three? Four.", 20);
    assert.deepEqual(pieces, ["One. Two is here!", "Three? Four."]);
  });

  test("an over-long sentence is cut at a comma or space, never mid-word", () => {
    const sentence = "alpha beta gamma, delta epsilon zeta eta theta iota kappa lambda mu";
    const pieces = splitForSpeech(sentence, 30);
    assert.ok(pieces.every(piece => piece.length <= 30));
    assert.equal(pieces.join(" "), sentence);
  });

  test("whitespace is collapsed and empty text gives no pieces", () => {
    assert.deepEqual(splitForSpeech("  Hello\n\n world.  "), ["Hello world."]);
    assert.deepEqual(splitForSpeech("   "), []);
  });
});

describe("studio safety helpers", () => {
  test("cross-origin writes are refused", () => {
    assert.equal(isSameOrigin(undefined, "127.0.0.1:5190"), true);
    assert.equal(isSameOrigin("http://127.0.0.1:5190", "127.0.0.1:5190"), true);
    assert.equal(isSameOrigin("https://evil.example", "127.0.0.1:5190"), false);
    assert.equal(isSameOrigin("garbage", "127.0.0.1:5190"), false);
  });

