import { CONSENT_LINE_ID, type ScriptLine } from "./reading-script.js";

/**
 * Pure decision logic for a voice-profile build. The Python toolbox measures
 * (loudness, noise, transcription); everything that *decides* lives here so
 * it is deterministic and unit-tested:
 *
 *   - which script lines a recorded clip covers;
 *   - whether a clip is clean enough to learn from, and why not;
 *   - which clips become the reference voice and the speaker embedding;
 *   - how ready the recordings are, and what to record next.
 */

export type AudioMetrics = {
  durationSec: number;
  peakDb: number;
  rmsDb: number;
  /** 10th-percentile frame level: room tone between words. */
  noiseFloorDb: number;
  /** 90th-percentile frame level: the voice itself. */
  speechLevelDb: number;
  snrDb: number;
  /** Fraction of samples at or above full scale. */
  clippingRatio: number;
};

export type AnalyzedClip = {
  id: string;
  sourceFile: string;
  clipFile: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  /** What the recogniser heard. */
  text: string;
  avgLogprob: number;
  noSpeechProb: number;
  metrics: AudioMetrics;
  /** Line id implied by the recording's filename (`L042.webm`), if any. */
  expectedLineId: string | null;
};

export type ClipMatch = {
  /** Script lines this clip contributes words to. */
  lineIds: string[];
  /** Script words of each line that were heard in this clip. */
  lineWords: Record<string, number>;
  /** Share of the clip's words that align to the script, 0..1. */
  precision: number;
};

export type ClipVerdict = {
  usable: boolean;
  /** Hard reasons the clip was rejected. */
  rejections: string[];
  /** Soft problems that lower the score. */
  warnings: string[];
  /** 0..1 quality score; higher clips become references first. */
  score: number;
};

export type EvaluatedClip = AnalyzedClip & { match: ClipMatch; verdict: ClipVerdict };

export const QUALITY = {
  /** Short punchy lines ("Wow.") are ~0.6 s; they count for coverage. */
  minClipSec: 0.6,
  maxClipSec: 25,
  /** Reject below this signal-to-noise ratio. */
  minSnrDb: 15,
  /** Warn below this: audible room noise. */
  goodSnrDb: 25,
  maxClippingRatio: 0.005,
  warnClippingRatio: 0.0005,
  minSpeechLevelDb: -45,
  maxNoSpeechProb: 0.6,
  noSpeechLogprob: -0.8,
  minAvgLogprob: -1.2,
  /** A line counts as read when this share of its words was heard in order. */
  lineCoverageRecall: 0.7,
} as const;

/* ------------------------------------------------------------------ */
/* Text matching                                                       */
/* ------------------------------------------------------------------ */

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORDINAL: Record<string, string> = {
  one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth",
};

function below1000(n: number): string[] {
  const words: string[] = [];
  if (n >= 100) {
    words.push(ONES[Math.floor(n / 100)], "hundred");
    n %= 100;
    if (n === 0) return words;
  }
  if (n < 20) words.push(ONES[n]);
  else {
    words.push(TENS[Math.floor(n / 10)]);
    if (n % 10) words.push(ONES[n % 10]);
  }
  return words;
}

/** Cardinal words for 0 … 999,999,999,999. */
export function numberToWords(n: number): string[] {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) return [String(n)];
  if (n === 0) return ["zero"];
  const words: string[] = [];
  for (const [size, name] of [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"]] as const) {
    if (n >= size) {
      words.push(...below1000(Math.floor(n / size)), name);
      n %= size;
    }
  }
  if (n > 0) words.push(...below1000(n));
  return words;
}

