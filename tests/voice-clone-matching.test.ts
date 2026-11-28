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

  test("normalisation drops punctuation, apostrophes, 'and' and the name placeholder", () => {
    assert.deepEqual(normalizeWords("It's open-source, and FREE!"), ["its", "open", "source", "free"]);
    assert.deepEqual(normalizeWords("My name is [say your name]."), ["my", "name", "is"]);
  });
});

describe("alignment", () => {
  test("maps heard words onto the reference in order, skipping insertions", () => {
    const aligned = alignWords(["the", "uh", "birch", "canoe"], ["the", "birch", "canoe", "slid"]);
    assert.deepEqual([...aligned], [0, -1, 1, 2]);
  });

  test("a line split across clips at a comma pause is still fully covered", () => {
    const parts = [clip("Glue the sheet,"), clip("to the dark blue background.")];
    const matches = matchClips(parts, SCRIPT);
    const words = (matches[0].lineWords.L002 ?? 0) + (matches[1].lineWords.L002 ?? 0);
    assert.equal(words, normalizeWords(SCRIPT.find(line => line.id === "L002")!.text).length);
    assert.equal(matches[0].precision, 1);
  });

  test("numbers read aloud match their spelled-out line", () => {
    const [match] = matchClips([clip("Version 2.0 landed on March 15th.")], SCRIPT);
    assert.deepEqual(match.lineIds, ["L003"]);
    assert.equal(match.precision, 1);
  });

  test("a line-by-line take is aligned only to its own line", () => {
    const [match] = matchClips(
      [clip("The birch canoe slid on the smooth planks.", { expectedLineId: "L002", sourceFile: "L002.webm" })],
      SCRIPT
    );
    assert.equal(match.lineIds.includes("L001"), false);
    assert.ok(match.precision < 0.5);
  });

  test("common words at the end of a take are not borrowed by later lines", () => {
    const script = parseReadingScript(`
L000 | My name is [say your name].
L024 | Follow for a new open source discovery every day, and I'll see you in the next one.
L201 | That's the next one. It's fast, it's free, and you will see it is the one.
`);
    const [match] = matchClips(
      [clip("Follow for a new open source discovery every day, and I'll see you in the next one.")],
      script
    );
    assert.deepEqual(match.lineIds, ["L024"]);
    assert.equal(match.precision, 1);
  });

  test("ad-libbed speech has low precision", () => {
    const [match] = matchClips([clip("I really like pizza on rainy afternoons.")], SCRIPT);
    assert.ok(match.precision < 0.3);
  });
});

describe("line recall", () => {
  test("words heard across several clips add up per line, capped at the whole line", () => {
    const parts = [clip("The birch canoe slid"), clip("on the smooth planks."), clip("The birch canoe slid on the smooth planks.")];
    const matches = matchClips(parts, SCRIPT);
    const recall = lineRecall(matches.map(match => ({ match })), SCRIPT);
    assert.equal(recall.get("L001"), 1);
    assert.equal(recall.get("L002"), 0);
  });

  test("word similarity is symmetric and 1 for identical text", () => {
    assert.equal(wordSimilarity("Glue the sheet.", "glue THE sheet"), 1);
    assert.equal(wordSimilarity("a b c d", "a b"), wordSimilarity("a b", "a b c d"));
  });
});
