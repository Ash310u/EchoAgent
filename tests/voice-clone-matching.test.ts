import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  alignWords,
  lineRecall,
  matchClips,
  normalizeWords,
  numberToWords,
  spellNumbers,
  wordSimilarity,
  type AnalyzedClip,
  type AudioMetrics,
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

describe("number spelling for matching", () => {
  test("cardinals, thousands and millions", () => {
    assert.deepEqual(numberToWords(0), ["zero"]);
    assert.equal(numberToWords(42).join(" "), "forty two");
    assert.equal(numberToWords(250).join(" "), "two hundred fifty");
    assert.equal(numberToWords(10_000).join(" "), "ten thousand");
    assert.equal(numberToWords(1_000_000).join(" "), "one million");
  });

  test("digits the recogniser writes become the words the script uses", () => {
    assert.equal(spellNumbers("Version 2.0"), "Version two point zero");
    assert.equal(spellNumbers("version 4.7.1"), "version four point seven point one");
    assert.equal(spellNumbers("March 15th"), "March fifteenth");
    assert.equal(spellNumbers("released in 2023"), "released in twenty twenty three");
    assert.equal(spellNumbers("in 2005"), "in two thousand five");
    assert.equal(spellNumbers("40,000 stars"), "forty thousand stars");
    assert.equal(spellNumbers("99% covered"), "ninety nine percent covered");
    assert.equal(spellNumbers("a $5 server"), "a five dollars server");
  });

