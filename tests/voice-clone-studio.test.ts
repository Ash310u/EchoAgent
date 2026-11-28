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

  test("studio files never escape the profile folder", () => {
    const base = path.join(os.tmpdir(), "voices", "ashu");
    assert.equal(safeJoin(base, "profile/report.html"), path.join(base, "profile", "report.html"));
    assert.equal(safeJoin(base, "../other/raw/x.wav"), null);
    assert.equal(safeJoin(base, "/etc/passwd"), null);
  });

  test("uploaded filenames are sanitised and must be audio", () => {
    assert.equal(sanitizeUploadName("my reading (final).m4a"), "my_reading_final_.m4a");
    assert.equal(sanitizeUploadName("../../evil.wav"), "evil.wav");
    assert.equal(sanitizeUploadName("notes.txt"), null);
    assert.equal(sanitizeUploadName(".wav"), null);
  });
});

describe("studio HTTP API", () => {
  let project = "";
  let server: ChildProcess | null = null;
  let base = "";

  before(async () => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), "voice-studio-test-"));
    fs.mkdirSync(path.join(project, "docs", "voice"), { recursive: true });
    fs.copyFileSync(path.join("docs", "voice", "reading-script.md"), path.join(project, "docs", "voice", "reading-script.md"));
    fs.mkdirSync(path.join(project, "tools", "voice"), { recursive: true });
    fs.copyFileSync(path.join("tools", "voice", "studio.html"), path.join(project, "tools", "voice", "studio.html"));
    const fixture = path.resolve("tests", "fixtures", "voice", "studio-server.ts");
    server = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fixture], {
      cwd: project,
      env: { ...process.env, STUDIO_TEST_PORT: String(20000 + Math.floor(Math.random() * 20000)), VOICE_PYTHON: "", SHOWCASE_VOICE: "" },
    });
    base = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`studio did not start: ${output}`)), 30_000);
      server!.stdout!.on("data", chunk => {
        output += chunk;
        const match = /READY (\S+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(match[1].replace(/\/$/, ""));
        }
      });
      server!.stderr!.on("data", chunk => (output += chunk));
    });
  });

