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

