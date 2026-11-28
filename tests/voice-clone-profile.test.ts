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

function build(name: string): void {
  writeManifest(manifest(name), root);
  fs.writeFileSync(profilePaths(name, root).conds, "conds");
}

describe("profile store", () => {
  test("names are validated and 'kokoro' is reserved", () => {
    assert.equal(validateProfileName("ashu_2"), "ashu_2");
    assert.throws(() => validateProfileName("../etc"), /not a valid profile name/);
    assert.throws(() => validateProfileName("Kokoro"), /reserved/);
    assert.throws(() => validateProfileName(undefined), /Give the profile a name/);
  });

  test("settings are merged over defaults and clamped", () => {
    assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS);
    const settings = normalizeSettings({ exaggeration: 9, cfgWeight: -1, temperature: "x", seed: 12.6 });
    assert.equal(settings.exaggeration, 2);
    assert.equal(settings.cfgWeight, 0);
    assert.equal(settings.temperature, DEFAULT_SETTINGS.temperature);
    assert.equal(settings.seed, 13);
  });

  test("listing reports built and active profiles", () => {
    build("ashu");
    fs.mkdirSync(profilePaths("draft", root).raw, { recursive: true });
    fs.writeFileSync(path.join(profilePaths("draft", root).raw, "take.wav"), "");
    setActiveProfile("ashu", root);
    const listing = listProfiles(root);
    assert.deepEqual(
      listing.map(item => [item.name, item.built, item.active, item.recordings]),
      [["ashu", true, true, 0], ["draft", false, false, 1]]
    );
  });
});

