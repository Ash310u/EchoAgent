import fs from "node:fs";
import path from "node:path";
import type { Readiness, SimilarityGrade } from "./analysis.js";

/**
 * On-disk layout of voice profiles (all under the gitignored `voices/`):
 *
 *   voices/
 *     active.json                 {"profile": "<name>"} — set by `voice:clone use`
 *     <name>/
 *       raw/                      your recordings, any format, any length
 *       reading-script.md         the text to read (copied by `init`)
 *       settings.json             optional delivery overrides (see VoiceSettings)
 *       work/                     converted audio, clips, analysis (regenerable)
 *       profile/
 *         voice.json              the manifest below
 *         conds.pt                cached engine conditioning
 *         speaker.npy             speaker embedding averaged over many clips
 *         reference/              the reference clips actually used
 *         selftest/               generated self-test sentences
 *         report.html             human-readable build report
 */

export const MANIFEST_SCHEMA = 1;
export const ENGINE_ID = "chatterbox";

export type VoiceSettings = {
  /** Emotion / energy, 0.25 (flat) … 1.0 (dramatic). Engine default 0.5. */
  exaggeration: number;
  /** How strictly pacing follows the reference, 0 … 1. Lower = faster, looser. */
  cfgWeight: number;
  /** Sampling temperature; lower is steadier, higher is livelier. */
  temperature: number;
  /** Fixed seed: the same sentence always sounds the same. */
  seed: number;
};

