import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { polishSpeech, probeAudio } from "../src/audio.js";

/** Peak absolute sample value (0..1) in a window of a mono 16-bit WAV. */
function peak(file: string, fromSec: number, toSec: number): number {
  const raw = execFileSync("ffmpeg", [
    "-v", "error", "-ss", String(fromSec), "-t", String(toSec - fromSec),
    "-i", file, "-f", "s16le", "-ac", "1", "-",
  ]);
  let max = 0;
  for (let i = 0; i + 1 < raw.length; i += 2) max = Math.max(max, Math.abs(raw.readInt16LE(i)));
  return max / 32768;
}

describe("speech polish", () => {
  test("a sentence keeps its length but starts and ends softly", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-polish-"));
    const file = path.join(dir, "tone.wav");
    // A loud tone that starts and stops abruptly, like an engine cut-off.
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=220:d=1:sample_rate=24000", "-af", "volume=4", "-c:a", "pcm_s16le", file]);
    const before = await probeAudio(file);
    assert.ok(peak(file, 0.98, 1) > 0.3, "fixture should end abruptly");

    assert.equal(await polishSpeech(file), true);
    const after = await probeAudio(file);
    assert.ok(Math.abs(after.durationMs - before.durationMs) <= 5, `${before.durationMs} -> ${after.durationMs}`);
    assert.equal(after.sampleRate, before.sampleRate);
    assert.ok(peak(file, 0, 0.003) < 0.1, "start should fade in");
    assert.ok(peak(file, 0.995, 1) < 0.1, "end should fade out");
    assert.ok(peak(file, 0.4, 0.6) > 0.3, "the middle stays at full level");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("VOICE_POLISH=0 leaves the file untouched", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-polish-"));
    const file = path.join(dir, "tone.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=220:d=0.3:sample_rate=24000", "-c:a", "pcm_s16le", file]);
    const original = fs.readFileSync(file);
    process.env.VOICE_POLISH = "0";
    try {
      assert.equal(await polishSpeech(file), false);
    } finally {
      delete process.env.VOICE_POLISH;
    }
    assert.ok(fs.readFileSync(file).equals(original));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
