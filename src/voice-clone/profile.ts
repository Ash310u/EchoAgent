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

export const DEFAULT_SETTINGS: VoiceSettings = {
  exaggeration: 0.5,
  cfgWeight: 0.5,
  temperature: 0.8,
  seed: 1234,
};

const SETTING_LIMITS: Record<keyof VoiceSettings, [number, number]> = {
  exaggeration: [0.25, 2],
  cfgWeight: [0, 1],
  temperature: [0.05, 2],
  seed: [0, 2 ** 31 - 1],
};

export type SelftestSample = {
  text: string;
  file: string;
  similarity: number;
  durationSec: number;
  generateSec: number;
  attempts: number;
};

export type VoiceManifest = {
  schema: number;
  name: string;
  engine: string;
  createdAt: string;
  updatedAt: string;
  device: string;
  settings: VoiceSettings;
  recordings: { files: number; clips: number; usableClips: number };
  readiness: Readiness;
  reference: { clips: string[]; durationSec: number };
  embedding: { clips: number; recordingConsistency: number };
  selftest: {
    similarity: number;
    grade: SimilarityGrade;
    samples: SelftestSample[];
  };
};

export function voicesRoot(root = process.cwd()): string {
  return path.join(root, "voices");
}

export function validateProfileName(name: string | undefined): string {
  if (!name) throw new Error("Give the profile a name, e.g.  npm run voice:clone -- init ashu");
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name)) {
    throw new Error(
      `"${name}" is not a valid profile name. Use letters, digits, "-" or "_" (max 40 characters).`
    );
  }
  if (name.toLowerCase() === "kokoro") {
    throw new Error(`"kokoro" is reserved: it selects the built-in Kokoro voice.`);
  }
  return name;
}

export type ProfilePaths = {
  dir: string;
  raw: string;
  work: string;
  converted: string;
  clips: string;
  profile: string;
  reference: string;
  selftest: string;
  tests: string;
  manifest: string;
  conds: string;
  speaker: string;
  report: string;
  settings: string;
  readingScript: string;
};

