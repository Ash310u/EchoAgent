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

function manifest(): VoiceManifest {
  const paths = profilePaths("ashu", root);
  return {
    schema: MANIFEST_SCHEMA,
    name: "ashu",
    engine: "chatterbox",
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
    device: "cuda",
    settings: { ...DEFAULT_SETTINGS },
    recordings: { files: 1, clips: 2, usableClips: 1 },
    readiness: READY,
    reference: { clips: ["c1"], durationSec: 10 },
    embedding: { clips: 1, recordingConsistency: 0.8 },
    selftest: {
      similarity: 0.88,
      grade: "strong",
      samples: [{ text: "Hello <world>", file: path.join(paths.selftest, "selftest-01.wav"), similarity: 0.88, durationSec: 3, generateSec: 2, attempts: 1 }],
    },
  };
}

describe("build report", () => {
  test("escapes every HTML-significant character", () => {
    assert.equal(escapeHtml(`<b>"x"&'`), "&lt;b&gt;&quot;x&quot;&amp;&#39;");
  });

  test("an unbuilt report shows the readiness badge and the advice", () => {
    const html = renderReport({ name: "ashu", root, manifest: null, readiness: READY, clips: [] });
    assert.match(html, /Recommended quality/);
    assert.match(html, /\(not built\)/);
    assert.match(html, /record these next\): L024/);
  });

  test("a built report lists the self-test with escaped text and relative audio paths", () => {
    const html = renderReport({ name: "ashu", root, manifest: manifest(), readiness: READY, clips: [] });
    assert.match(html, /Hello &lt;world&gt;/);
    assert.match(html, /src="selftest\/selftest-01\.wav"/);
    assert.match(html, /src="reference\.wav"/);
    assert.doesNotMatch(html, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

