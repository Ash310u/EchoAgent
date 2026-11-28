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

/** "2023" read as a year: "twenty twenty three"; 2000–2009: "two thousand …". */
function yearWords(n: number): string[] {
  if (n >= 2000 && n <= 2009) return numberToWords(n);
  const high = Math.floor(n / 100);
  const low = n % 100;
  return [...below1000(high), ...(low === 0 ? ["hundred"] : low < 10 ? ["oh", ONES[low]] : below1000(low))];
}

function ordinalWords(n: number): string[] {
  const words = numberToWords(n);
  const last = words[words.length - 1];
  words[words.length - 1] =
    ORDINAL[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return words;
}

/**
 * The recogniser writes numbers as digits ("Version 2.0", "10,000",
 * "15th", "99%", "$5"); the script spells them. Spell them the way the
 * script does, for matching only.
 */
export function spellNumbers(text: string): string {
  return text
    .replace(/\$(\d[\d,]*)/g, (_m, digits: string) => `${digits} dollars`)
    .replace(/(\d+(?:\.\d+)+)/g, (match: string) =>
      match
        .split(".")
        .map(part => (part.length > 1 && part.startsWith("0") ? part.split("").map(d => ONES[Number(d)]).join(" ") : numberToWords(Number(part)).join(" ")))
        .join(" point ")
    )
    .replace(/(\d+)(st|nd|rd|th)\b/gi, (_m, digits: string) => ordinalWords(Number(digits)).join(" "))
    .replace(/\b(\d{1,3}(?:,\d{3})+|\d+)\b/g, (match: string) => {
      const n = Number(match.replace(/,/g, ""));
      const isYear = !match.includes(",") && match.length === 4 && n >= 1900 && n <= 2099;
      return (isYear ? yearWords(n) : numberToWords(n)).join(" ");
    })
    .replace(/%/g, " percent");
}

export function normalizeWords(text: string): string[] {
  return spellNumbers(text)
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(word => word && word !== "and");
}

/** Longest common subsequence length of two word lists. */
export function lcsLength(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1]
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[b.length];
}

/** Symmetric word similarity (Dice over the LCS), 0..1. */
export function wordSimilarity(a: string, b: string): number {
  const left = normalizeWords(a);
  const right = normalizeWords(b);
  if (left.length === 0 && right.length === 0) return 1;
  return (2 * lcsLength(left, right)) / (left.length + right.length);
}

/** Matrix-size guard: ~50M cells is ~100 MB of Uint16 and well under a second. */
const MAX_ALIGNMENT_CELLS = 50_000_000;

/**
 * Align a heard word stream to a reference word stream (LCS with
 * backtracking). Returns, for each heard word, the index of the reference
 * word it matched, or -1.
 */
export function alignWords(heard: string[], reference: string[]): Int32Array {
  const result = new Int32Array(heard.length).fill(-1);
  const rows = heard.length;
  const cols = reference.length;
  if (rows === 0 || cols === 0) return result;
  const width = cols + 1;
  const table = new Uint16Array((rows + 1) * width);
  for (let i = 1; i <= rows; i += 1) {
    for (let j = 1; j <= cols; j += 1) {
      table[i * width + j] =
        heard[i - 1] === reference[j - 1]
          ? table[(i - 1) * width + j - 1] + 1
          : Math.max(table[(i - 1) * width + j], table[i * width + j - 1]);
    }
  }
  // Backtrack preferring to skip *reference* words on ties: among equally
  // long alignments this picks the earliest script position for each heard
  // word, so a recording that stops early never "borrows" common words
  // ("the", "one") from lines further down the script.
  let i = rows;
  let j = cols;
  while (i > 0 && j > 0) {
    const here = table[i * width + j];
    if (table[i * width + j - 1] === here) {
      j -= 1;
    } else if (heard[i - 1] === reference[j - 1] && here === table[(i - 1) * width + j - 1] + 1) {
      result[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else {
      i -= 1;
    }
  }
  return result;
}

type Reference = { words: string[]; lineOf: string[] };

function buildReference(lines: ScriptLine[]): Reference {
  const words: string[] = [];
  const lineOf: string[] = [];
  for (const line of lines) {
    for (const word of normalizeWords(line.text)) {
      words.push(word);
      lineOf.push(line.id);
    }
  }
  return { words, lineOf };
}

/**
 * Which script words did each clip read? Clips are aligned *per recording*,
 * as one continuous word stream, so a line split across clips at a comma
 * pause still counts as read. A line-by-line recording (`L042.webm`) is only
 * aligned to its own line.
 */
export function matchClips(
  clips: Pick<AnalyzedClip, "text" | "expectedLineId" | "sourceFile" | "startSec">[],
  lines: ScriptLine[]
): ClipMatch[] {
  const matches: ClipMatch[] = clips.map(() => ({ lineIds: [], lineWords: {}, precision: 0 }));
  const full = buildReference(lines);
  const bySource = new Map<string, number[]>();
  clips.forEach((clip, index) => {
    const list = bySource.get(clip.sourceFile) ?? [];
    list.push(index);
    bySource.set(clip.sourceFile, list);
  });

  for (const indices of bySource.values()) {
    indices.sort((a, b) => clips[a].startSec - clips[b].startSec);
    const expected = clips[indices[0]].expectedLineId;
    const reference = expected ? buildReference(lines.filter(line => line.id === expected)) : full;
    const heard: string[] = [];
    const owner: number[] = [];
    for (const index of indices) {
      for (const word of normalizeWords(clips[index].text)) {
        heard.push(word);
        owner.push(index);
      }
    }
    if (heard.length * reference.words.length > MAX_ALIGNMENT_CELLS) {
      throw new Error(
        `A single recording is too long to align (${heard.length} words). Split it into files of ~20 minutes.`
      );
    }
    const aligned = alignWords(heard, reference.words);
    const heardPerClip = new Map<number, number>();
    const matchedPerClip = new Map<number, number>();
    aligned.forEach((refIndex, position) => {
      const clip = owner[position];
      heardPerClip.set(clip, (heardPerClip.get(clip) ?? 0) + 1);
      if (refIndex < 0) return;
      matchedPerClip.set(clip, (matchedPerClip.get(clip) ?? 0) + 1);
      const lineId = reference.lineOf[refIndex];
      const words = matches[clip].lineWords;
      words[lineId] = (words[lineId] ?? 0) + 1;
    });
    const lineLength = new Map<string, number>();
    reference.lineOf.forEach(id => lineLength.set(id, (lineLength.get(id) ?? 0) + 1));
    for (const index of indices) {
      const match = matches[index];
      // Drop stray matches: a couple of common words landing in an unrelated
      // line are alignment noise, not a reading of that line.
      for (const [lineId, count] of Object.entries(match.lineWords)) {
        const length = lineLength.get(lineId) ?? 0;
        if (count < Math.min(length, Math.max(3, Math.ceil(length * 0.3)))) {
          matchedPerClip.set(index, (matchedPerClip.get(index) ?? 0) - count);
          delete match.lineWords[lineId];
        }
      }
      match.lineIds = Object.keys(match.lineWords).sort();
      match.precision = (matchedPerClip.get(index) ?? 0) / Math.max(1, heardPerClip.get(index) ?? 0);
    }
  }
  return matches;
}

/**
 * Share of each line's words heard across the given clips, 0..1. The
 * consent line's bracketed name placeholder is not part of its words, so the
 * speaker's own name never stops it from matching.
 */
export function lineRecall(clips: { match: ClipMatch }[], lines: ScriptLine[]): Map<string, number> {
  const heard = new Map<string, number>();
  for (const clip of clips) {
    for (const [lineId, count] of Object.entries(clip.match.lineWords)) {
      heard.set(lineId, (heard.get(lineId) ?? 0) + count);
    }
  }
  const recall = new Map<string, number>();
  for (const line of lines) {
    const total = normalizeWords(line.text).length;
    recall.set(line.id, total === 0 ? 0 : Math.min(1, (heard.get(line.id) ?? 0) / total));
  }
  return recall;
}

/* ------------------------------------------------------------------ */
/* Clip quality                                                        */
/* ------------------------------------------------------------------ */

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** 1 inside the 4–10 s sweet spot, tapering to 0 at the hard limits. */
function durationFit(seconds: number): number {
  if (seconds >= 4 && seconds <= 10) return 1;
  if (seconds < 4) return clamp01((seconds - QUALITY.minClipSec) / (4 - QUALITY.minClipSec));
  return clamp01((QUALITY.maxClipSec - seconds) / (QUALITY.maxClipSec - 10));
}

export function evaluateClip(
  clip: AnalyzedClip,
  match: ClipMatch,
  /** For line-by-line takes: did the whole take read its line? */
  expectedLineRead = true
): ClipVerdict {
  const rejections: string[] = [];
  const warnings: string[] = [];
  const m = clip.metrics;

  if (clip.durationSec < QUALITY.minClipSec) {
    rejections.push(`too short (${clip.durationSec.toFixed(1)}s)`);
  }
  if (clip.durationSec > QUALITY.maxClipSec) {
    rejections.push(`too long (${clip.durationSec.toFixed(1)}s) — pause between lines`);
  }
  if (m.clippingRatio > QUALITY.maxClippingRatio) {
    rejections.push("distorted: the input is clipping — lower the mic gain");
  } else if (m.clippingRatio > QUALITY.warnClippingRatio) {
    warnings.push("a few clipped peaks — lower the mic gain slightly");
  }
  if (m.snrDb < QUALITY.minSnrDb) {
    rejections.push(`too noisy (SNR ${m.snrDb.toFixed(0)} dB, need ≥ ${QUALITY.minSnrDb})`);
  } else if (m.snrDb < QUALITY.goodSnrDb) {
    warnings.push(`audible background noise (SNR ${m.snrDb.toFixed(0)} dB)`);
  }
  if (m.speechLevelDb < QUALITY.minSpeechLevelDb) {
    rejections.push(`too quiet (${m.speechLevelDb.toFixed(0)} dBFS) — move closer to the mic`);
  }
  // Whisper's own silence rule: the segment-level no-speech flag alone is
  // unreliable for runs of short lines, so it only counts when the words
  // were also low-confidence.
  if (clip.noSpeechProb > QUALITY.maxNoSpeechProb && clip.avgLogprob < QUALITY.noSpeechLogprob) {
    rejections.push("no clear speech detected");
  }
  if (clip.avgLogprob < QUALITY.minAvgLogprob) {
    rejections.push("speech was unclear to the recogniser (mumbled or overlapping)");
  }
  if (clip.expectedLineId && !expectedLineRead) {
    rejections.push(`does not match line ${clip.expectedLineId} — re-record that line`);
  }

  const snrPart = clamp01((m.snrDb - QUALITY.minSnrDb) / 20);
  const confidencePart = clamp01((clip.avgLogprob - QUALITY.minAvgLogprob) / 1.0);
  const score =
    0.4 * snrPart +
    0.25 * confidencePart +
    0.2 * match.precision +
    0.15 * durationFit(clip.durationSec) -
    (warnings.length > 0 ? 0.05 : 0);

  return {
    usable: rejections.length === 0,
    rejections,
    warnings,
    score: Math.round(clamp01(score) * 1000) / 1000,
  };
}

export function evaluateClips(clips: AnalyzedClip[], lines: ScriptLine[]): EvaluatedClip[] {
  const matches = matchClips(clips, lines);
  // A line-by-line take is judged as a whole: the speaker may pause mid-line.
  const takeRecall = new Map<string, number>();
  for (const [index, clip] of clips.entries()) {
    if (!clip.expectedLineId) continue;
    const words = matches[index].lineWords[clip.expectedLineId] ?? 0;
    takeRecall.set(clip.sourceFile, (takeRecall.get(clip.sourceFile) ?? 0) + words);
  }
  const lineLength = new Map(lines.map(line => [line.id, normalizeWords(line.text).length]));
  return clips.map((clip, index) => {
    const match = matches[index];
    const expectedRead =
      !clip.expectedLineId ||
      (takeRecall.get(clip.sourceFile) ?? 0) / Math.max(1, lineLength.get(clip.expectedLineId) ?? 1) >=
        QUALITY.lineCoverageRecall;
    return { ...clip, match, verdict: evaluateClip(clip, match, expectedRead) };
  });
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

export const REFERENCE = {
  /** The engine conditions on roughly the first 10 s of reference audio. */
  targetSec: 10,
  maxSec: 14,
  maxClips: 3,
  embeddingClips: 40,
} as const;

function byScore(a: EvaluatedClip, b: EvaluatedClip): number {
  return b.verdict.score - a.verdict.score || a.id.localeCompare(b.id);
}

/**
 * The reference voice: the best clip, topped up with the next-best clips
 * from the *same* recording (same mic and room) until ~10 s.
 */
export function selectReferenceClips(clips: EvaluatedClip[]): EvaluatedClip[] {
  const usable = clips
    .filter(clip => clip.verdict.usable && clip.durationSec >= 3 && !clip.match.lineIds.includes(CONSENT_LINE_ID))
    .sort(byScore);
  if (usable.length === 0) return [];
  const chosen = [usable[0]];
  let total = usable[0].durationSec;
  const sameSource = usable.filter(
    clip => clip !== usable[0] && clip.sourceFile === usable[0].sourceFile
  );
  const others = usable.filter(
    clip => clip !== usable[0] && clip.sourceFile !== usable[0].sourceFile
  );
  for (const clip of [...sameSource, ...others]) {
    if (total >= REFERENCE.targetSec || chosen.length >= REFERENCE.maxClips) break;
    if (total + clip.durationSec > REFERENCE.maxSec) continue;
    chosen.push(clip);
    total += clip.durationSec;
  }
  return chosen;
}

/** The clips averaged into the speaker embedding (identity, not style). */
export function selectEmbeddingClips(clips: EvaluatedClip[]): EvaluatedClip[] {
  return clips
    .filter(clip => clip.verdict.usable && clip.durationSec >= 2)
    .sort(byScore)
    .slice(0, REFERENCE.embeddingClips);
}

/* ------------------------------------------------------------------ */
/* Readiness                                                           */
/* ------------------------------------------------------------------ */

export type ReadinessLevel = "insufficient" | "minimum" | "recommended" | "excellent";

/**
 * Thresholds on *clean speech*: the summed length of usable clips, without
 * the pauses between lines. The engine copies a voice from ~10 s of
 * reference and confirms identity from a few dozen clips, so quality and
 * variety matter far more than length. Measured on test speakers: 3.9 min of
 * clean speech cloned as well as 12.8 min.
 *
 * Reading the core (~3 min) yields ~2.5 min of clean speech.
 */
export const READINESS = {
  /** Consent + about the first 10 core lines. */
  minimumSec: 60,
  /** The core, with room for a few rejected takes. */
  recommendedSec: 120,
  /** Core + extras. */
  excellentSec: 210,
} as const;

export type Readiness = {
  level: ReadinessLevel;
  /** Ready to build at all. */
  buildable: boolean;
  consent: boolean;
  usableSec: number;
  rejectedSec: number;
  coreCoverage: number;
  narrationCoverage: number;
  missingCoreLines: string[];
  advice: string[];
};

/** `["L001","L002","L003","L007"]` → `"L001–L003, L007"`. */
export function compressIdRanges(ids: string[]): string {
  const numbers = [...new Set(ids)]
    .map(id => Number(id.slice(1)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const label = (n: number) => `L${String(n).padStart(3, "0")}`;
  const ranges: string[] = [];
  for (let i = 0; i < numbers.length; i += 1) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j += 1;
    ranges.push(i === j ? label(numbers[i]) : `${label(numbers[i])}–${label(numbers[j])}`);
    i = j;
  }
  return ranges.join(", ");
}

export function assessReadiness(clips: EvaluatedClip[], lines: ScriptLine[]): Readiness {
  const usable = clips.filter(clip => clip.verdict.usable);
  const usableSec = usable.reduce((sum, clip) => sum + clip.durationSec, 0);
  const rejectedSec = clips
    .filter(clip => !clip.verdict.usable)
    .reduce((sum, clip) => sum + clip.durationSec, 0);
  // Consent counts from any clip that reads it, clean or not: it is a
  // statement, not training audio.
  const consent = (lineRecall(clips, lines).get(CONSENT_LINE_ID) ?? 0) >= QUALITY.lineCoverageRecall;
  const usableRecall = lineRecall(usable, lines);
  const covered = new Set(
    [...usableRecall].filter(([, recall]) => recall >= QUALITY.lineCoverageRecall).map(([id]) => id)
  );
  const core = lines.filter(line => line.part === "core");
  const narration = lines.filter(line => line.part === "narration");
  const coverage = (subset: ScriptLine[]) =>
    subset.length === 0 ? 0 : subset.filter(line => covered.has(line.id)).length / subset.length;
  const coreCoverage = coverage(core);
  const narrationCoverage = coverage(narration);
  const missingCoreLines = core.filter(line => !covered.has(line.id)).map(line => line.id);

  let level: ReadinessLevel = "insufficient";
  if (consent && usableSec >= READINESS.minimumSec) level = "minimum";
  if (level === "minimum" && usableSec >= READINESS.recommendedSec) level = "recommended";
  if (level === "recommended" && usableSec >= READINESS.excellentSec) level = "excellent";

  const advice: string[] = [];
  if (!consent) {
    advice.push(
      `Record the consent line ${CONSENT_LINE_ID} ("My name is …, and I am recording my own voice …"). The build will not run without it.`
    );
  }
  const minutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));
  if (usableSec < READINESS.minimumSec) {
    advice.push(
      `Only ${(usableSec / 60).toFixed(1)} min of clean speech. Record at least ${minutes(READINESS.minimumSec - usableSec)} more minute(s); ${READINESS.recommendedSec / 60} minutes (the whole core) is recommended.`
    );
  } else if (usableSec < READINESS.recommendedSec) {
    advice.push(
      `${(usableSec / 60).toFixed(1)} min of clean speech works, but about ${minutes(READINESS.recommendedSec - usableSec)} more minute(s) gets the recommended quality.`
    );
  }
  if (missingCoreLines.length > 0 && coreCoverage < 1) {
    advice.push(`Core lines not yet captured cleanly (record these next): ${compressIdRanges(missingCoreLines)}.`);
  }
  if (level === "recommended" && narration.length > 0 && narrationCoverage < 0.5) {
    advice.push(
      `Optional: read the extras (${compressIdRanges(narration.map(line => line.id))}) for a steadier narration voice.`
    );
  }
  const noisy = clips.filter(clip => clip.verdict.rejections.some(reason => reason.startsWith("too noisy"))).length;
  if (noisy > 0 && noisy >= clips.length / 4) {
    advice.push(
      `${noisy} clip(s) were too noisy. Record in a quieter room (turn off fans, close windows) with the mic about 15–20 cm away.`
    );
  }
  const distorted = clips.filter(clip => clip.verdict.rejections.some(reason => reason.startsWith("distorted"))).length;
  if (distorted > 0) {
    advice.push(`${distorted} clip(s) were distorted. Lower the microphone input level.`);
  }

  return {
    level,
    buildable: level !== "insufficient",
    consent,
    usableSec: Math.round(usableSec * 10) / 10,
    rejectedSec: Math.round(rejectedSec * 10) / 10,
    coreCoverage: Math.round(coreCoverage * 1000) / 1000,
    narrationCoverage: Math.round(narrationCoverage * 1000) / 1000,
    missingCoreLines,
    advice,
  };
}

/* ------------------------------------------------------------------ */
/* Self-test similarity                                                */
/* ------------------------------------------------------------------ */

export type SimilarityGrade = "strong" | "good" | "weak" | "poor";

/**
 * Cosine similarity between the speaker embedding of generated speech and
 * the profile's own recordings. Thresholds are calibrated against the
 * engine's voice encoder (see docs/voice-cloning.md §Quality).
 */
export const SIMILARITY = { strong: 0.85, good: 0.75, weak: 0.65 } as const;

export function gradeSimilarity(similarity: number): SimilarityGrade {
  if (similarity >= SIMILARITY.strong) return "strong";
  if (similarity >= SIMILARITY.good) return "good";
  if (similarity >= SIMILARITY.weak) return "weak";
  return "poor";
}
