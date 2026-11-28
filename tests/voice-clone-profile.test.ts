import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  DEFAULT_SETTINGS,
  MANIFEST_SCHEMA,
  describeVoice,
  listProfiles,
  normalizeSettings,
  profilePaths,
  readActiveProfileName,
  resolveActiveVoice,
  setActiveProfile,
  validateProfileName,
  writeManifest,
  type VoiceManifest,
} from "../src/voice-clone/profile.js";

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-profile-test-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function manifest(name: string): VoiceManifest {
  return {
    schema: MANIFEST_SCHEMA,
    name,
    engine: "chatterbox",
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
    device: "cuda",
    settings: { ...DEFAULT_SETTINGS },
    recordings: { files: 1, clips: 10, usableClips: 9 },
    readiness: {
      level: "recommended",
      buildable: true,
      consent: true,
      usableSec: 400,
      rejectedSec: 5,
      coreCoverage: 0.95,
      narrationCoverage: 0,
      missingCoreLines: [],
      advice: [],
    },
    reference: { clips: ["c1"], durationSec: 10 },
    embedding: { clips: 9, recordingConsistency: 0.8 },
    selftest: { similarity: 0.9, grade: "strong", samples: [] },
  };
}

