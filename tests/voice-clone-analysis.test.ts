import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  QUALITY,
  READINESS,
  alignWords,
  assessReadiness,
  compressIdRanges,
  evaluateClip,
  evaluateClips,
  gradeSimilarity,
  matchClips,
  normalizeWords,
  numberToWords,
  selectEmbeddingClips,
  selectReferenceClips,
  spellNumbers,
  type AnalyzedClip,
  type AudioMetrics,
  type EvaluatedClip,
} from "../src/voice-clone/analysis.js";
import { parseReadingScript } from "../src/voice-clone/reading-script.js";

const SCRIPT = parseReadingScript(`
## Consent
L000 | My name is [say your name], and I am recording my own voice to create a voice profile for my videos.
## Part A
### A1
L001 | The birch canoe slid on the smooth planks.
L002 | Glue the sheet to the dark blue background.
L003 | Version two point zero landed on March fifteenth.
L004 | Wow.
## Part B
L201 | Today's repository is a command line tool that turns any website into clean, structured data.
`);

const CLEAN: AudioMetrics = {
  durationSec: 4,
  peakDb: -3,
  rmsDb: -20,
  noiseFloorDb: -65,
  speechLevelDb: -18,
  snrDb: 47,
  clippingRatio: 0,
};

let counter = 0;
function clip(text: string, overrides: Partial<AnalyzedClip> = {}): AnalyzedClip {
  counter += 1;
  const durationSec = overrides.durationSec ?? 4;
  return {
    id: `c${String(counter).padStart(3, "0")}`,
    sourceFile: "take.wav",
    clipFile: `/tmp/c${counter}.wav`,
    startSec: counter * 10,
    endSec: counter * 10 + durationSec,
    durationSec,
    text,
    avgLogprob: -0.05,
    noSpeechProb: 0.05,
    metrics: { ...CLEAN, durationSec },
    expectedLineId: null,
    ...overrides,
  };
}


describe("clip quality gates", () => {
  const match = { lineIds: ["L001"], lineWords: { L001: 8 }, precision: 1 };

  test("a clean clip is usable with a high score", () => {
    const verdict = evaluateClip(clip("x"), match);
    assert.equal(verdict.usable, true);
    assert.deepEqual(verdict.rejections, []);
    assert.ok(verdict.score > 0.9);
  });

  test("noise, clipping, low level and runaway length are rejected with reasons", () => {
    const noisy = evaluateClip(clip("x", { metrics: { ...CLEAN, snrDb: 10 } }), match);
    assert.match(noisy.rejections.join(), /too noisy/);
    const clipped = evaluateClip(clip("x", { metrics: { ...CLEAN, clippingRatio: 0.02 } }), match);
    assert.match(clipped.rejections.join(), /distorted/);
    const quiet = evaluateClip(clip("x", { metrics: { ...CLEAN, speechLevelDb: -50 } }), match);
    assert.match(quiet.rejections.join(), /too quiet/);
    const long = evaluateClip(clip("x", { durationSec: 30 }), match);
    assert.match(long.rejections.join(), /too long/);
  });

  test("mild noise is a warning, not a rejection", () => {
    const verdict = evaluateClip(clip("x", { metrics: { ...CLEAN, snrDb: 20 } }), match);
    assert.equal(verdict.usable, true);
    assert.match(verdict.warnings.join(), /background noise/);
  });

  test("the no-speech flag alone does not reject confident words (short punchy lines)", () => {
    const confident = evaluateClip(clip("Wow.", { durationSec: 0.8, noSpeechProb: 0.62, avgLogprob: -0.01 }), match);
    assert.equal(confident.usable, true);
    const silence = evaluateClip(clip("uh", { noSpeechProb: 0.9, avgLogprob: -1.1 }), match);
    assert.match(silence.rejections.join(), /no clear speech/);
  });

  test("a line-by-line take that reads the wrong line is rejected", () => {
    const [evaluated] = evaluateClips(
      [clip("Glue the sheet to the dark blue background.", { expectedLineId: "L001", sourceFile: "L001.webm" })],
      SCRIPT
    );
    assert.equal(evaluated.verdict.usable, false);
    assert.match(evaluated.verdict.rejections.join(), /does not match line L001/);
  });

  test("a line-by-line take split by a pause is judged as a whole", () => {
    const evaluated = evaluateClips(
      [
        clip("The birch canoe slid", { expectedLineId: "L001", sourceFile: "L001.webm", startSec: 0 }),
        clip("on the smooth planks.", { expectedLineId: "L001", sourceFile: "L001.webm", startSec: 3 }),
      ],
      SCRIPT
    );
    assert.ok(evaluated.every(item => item.verdict.usable));
  });
});

