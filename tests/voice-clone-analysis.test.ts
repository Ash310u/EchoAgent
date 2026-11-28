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

