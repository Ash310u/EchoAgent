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

function evaluated(text: string, overrides: Partial<AnalyzedClip> = {}, score = 0.9): EvaluatedClip {
  const base = clip(text, overrides);
  const [match] = matchClips([base], SCRIPT);
  return { ...base, match, verdict: { usable: true, rejections: [], warnings: [], score } };
}

describe("reference and embedding selection", () => {
  test("prefers the best clip, tops up from the same recording, skips consent and short clips", () => {
    const clips = [
      evaluated("My name is Sam, and I am recording my own voice to create a voice profile for my videos.", { durationSec: 6 }, 0.99),
      evaluated("The birch canoe slid on the smooth planks.", { durationSec: 5, sourceFile: "a.wav" }, 0.95),
      evaluated("Glue the sheet to the dark blue background.", { durationSec: 4, sourceFile: "b.wav" }, 0.94),
      evaluated("Version two point zero landed on March fifteenth.", { durationSec: 4, sourceFile: "a.wav" }, 0.8),
      evaluated("Wow.", { durationSec: 1, sourceFile: "a.wav" }, 0.97),
    ];
    const chosen = selectReferenceClips(clips).map(item => item.text);
    assert.deepEqual(chosen, [
      "The birch canoe slid on the smooth planks.",
      "Version two point zero landed on March fifteenth.",
      "Glue the sheet to the dark blue background.",
    ]);
  });

  test("embedding uses usable clips of 2 s or more, best first", () => {
    const clips = [
      evaluated("a", { durationSec: 1.5 }, 0.99),
      evaluated("b", { durationSec: 3 }, 0.5),
      evaluated("c", { durationSec: 3 }, 0.7),
    ];
    assert.deepEqual(selectEmbeddingClips(clips).map(item => item.text), ["c", "b"]);
  });
});

describe("readiness", () => {
  const consent = () =>
    evaluated("My name is Sam, and I am recording my own voice to create a voice profile for my videos.", { durationSec: 6 });

  test("no consent line: not buildable, and the advice says so first", () => {
    const readiness = assessReadiness([evaluated("The birch canoe slid on the smooth planks.", { durationSec: 400 })], SCRIPT);
    assert.equal(readiness.consent, false);
    assert.equal(readiness.buildable, false);
    assert.match(readiness.advice[0], /consent line L000/);
  });

  test("levels follow clean-speech minutes", () => {
    const level = (seconds: number) =>
      assessReadiness([consent(), evaluated("The birch canoe slid on the smooth planks.", { durationSec: seconds })], SCRIPT).level;
    assert.equal(level(30), "insufficient");
    assert.equal(level(READINESS.minimumSec), "minimum");
    assert.equal(level(READINESS.recommendedSec), "recommended");
  });

  test("excellent is reached by clean minutes alone; extras are optional", () => {
    const readiness = assessReadiness(
      [consent(), evaluated("The birch canoe slid on the smooth planks.", { durationSec: READINESS.excellentSec })],
      SCRIPT
    );
    assert.equal(readiness.level, "excellent");
  });

  test("a recommended profile is pointed at the optional extras by their real ids", () => {
    const readiness = assessReadiness(
      [consent(), evaluated("The birch canoe slid on the smooth planks.", { durationSec: READINESS.recommendedSec })],
      SCRIPT
    );
    assert.ok(readiness.advice.some(item => /extras \(L201\)/.test(item)));
  });

  test("rejected clips do not count toward coverage or minutes, and missing lines are listed", () => {
    const bad = evaluated("Glue the sheet to the dark blue background.", { durationSec: 200 });
    bad.verdict = { usable: false, rejections: ["too noisy (SNR 9 dB, need ≥ 15)"], warnings: [], score: 0 };
    const readiness = assessReadiness([consent(), bad], SCRIPT);
    assert.equal(readiness.usableSec, 6);
    assert.equal(readiness.rejectedSec, 200);
    assert.ok(readiness.missingCoreLines.includes("L002"));
    assert.ok(readiness.advice.some(item => /too noisy/.test(item)));
  });

  test("id ranges compress for readable advice", () => {
    assert.equal(compressIdRanges(["L003", "L001", "L002", "L007", "L009", "L010"]), "L001–L003, L007, L009–L010");
  });
});

describe("similarity grades", () => {
  test("calibrated against same/different speakers", () => {
    // Measured: clone vs its own speaker 0.91–0.92; vs another speaker 0.55–0.64.
    assert.equal(gradeSimilarity(0.914), "strong");
    assert.equal(gradeSimilarity(0.8), "good");
    assert.equal(gradeSimilarity(0.7), "weak");
    assert.equal(gradeSimilarity(0.635), "poor");
  });

  test("thresholds stay ordered", () => {
    assert.ok(QUALITY.minSnrDb < QUALITY.goodSnrDb);
  });
});
