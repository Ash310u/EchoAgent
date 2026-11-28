import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { EvaluatedClip, Readiness } from "../src/voice-clone/analysis.js";
import { BuildBlockedError, SELFTEST_SENTENCES, analyzeRecordings } from "../src/voice-clone/build.js";
import { DEFAULT_SETTINGS, MANIFEST_SCHEMA, profilePaths, type VoiceManifest } from "../src/voice-clone/profile.js";
import { loadReadingScript } from "../src/voice-clone/reading-script.js";
import { escapeHtml, renderReport } from "../src/voice-clone/report.js";

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-report-test-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const READY: Readiness = {
  level: "recommended",
  buildable: true,
  consent: true,
  usableSec: 150,
  rejectedSec: 4,
  coreCoverage: 0.96,
  narrationCoverage: 0,
  missingCoreLines: ["L024"],
  advice: ["Core lines not yet captured cleanly (record these next): L024."],
};

function clip(id: string, usable: boolean, text: string): EvaluatedClip {
  const paths = profilePaths("ashu", root);
  return {
    id,
    sourceFile: path.join(paths.raw, "take.wav"),
    clipFile: path.join(paths.clips, `${id}.wav`),
    startSec: 1,
    endSec: 5,
    durationSec: 4,
    text,
    avgLogprob: -0.1,
    noSpeechProb: 0.1,
    metrics: { durationSec: 4, peakDb: -3, rmsDb: -20, noiseFloorDb: -60, speechLevelDb: -18, snrDb: 42, clippingRatio: 0 },
    expectedLineId: null,
    match: { lineIds: ["L001"], lineWords: { L001: 10 }, precision: 1 },
    verdict: usable
      ? { usable: true, rejections: [], warnings: [], score: 0.9 }
      : { usable: false, rejections: ["too noisy (SNR 9 dB, need ≥ 15)"], warnings: [], score: 0 },
  };
}

