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

describe("active voice resolution", () => {
  test("defaults to Kokoro with no profile chosen", () => {
    assert.deepEqual(resolveActiveVoice(root, {}), { engine: "kokoro", source: "default" });
  });

  test("voices/active.json selects a built profile; use kokoro clears it", () => {
    build("ashu");
    setActiveProfile("ashu", root);
    const voice = resolveActiveVoice(root, {});
    assert.equal(voice.engine, "clone");
    assert.equal(voice.engine === "clone" && voice.source, "voices/active.json");
    setActiveProfile(null, root);
    assert.equal(readActiveProfileName(root), null);
    assert.equal(resolveActiveVoice(root, {}).engine, "kokoro");
  });

  test("SHOWCASE_VOICE wins in both directions", () => {
    build("ashu");
    build("guest");
    setActiveProfile("ashu", root);
    assert.equal(resolveActiveVoice(root, { SHOWCASE_VOICE: "kokoro" }).engine, "kokoro");
    const voice = resolveActiveVoice(root, { SHOWCASE_VOICE: "guest" });
    assert.equal(voice.engine === "clone" && voice.name, "guest");
  });

  test("a chosen but unbuilt profile is an error, never a silent fallback", () => {
    setActiveProfile("ashu", root);
    assert.throws(() => resolveActiveVoice(root, {}), /not built[\s\S]*voice:clone -- build ashu/);
  });

  test("settings.json overrides only the keys it sets", () => {
    build("ashu");
    fs.writeFileSync(profilePaths("ashu", root).settings, JSON.stringify({ exaggeration: 0.7 }));
    const voice = resolveActiveVoice(root, { SHOWCASE_VOICE: "ashu" });
    assert.ok(voice.engine === "clone");
    if (voice.engine === "clone") {
      assert.equal(voice.settings.exaggeration, 0.7);
      assert.equal(voice.settings.seed, DEFAULT_SETTINGS.seed);
    }
  });
});

describe("narrator description", () => {
  test("names the engine and similarity for a clone, and the Kokoro voice otherwise", () => {
    build("ashu");
    const clone = resolveActiveVoice(root, { SHOWCASE_VOICE: "ashu" });
    assert.equal(describeVoice(clone, "am_fenrir"), "clone:ashu (chatterbox, similarity 0.90)");
    assert.equal(describeVoice({ engine: "kokoro", source: "default" }, "am_fenrir"), "kokoro:am_fenrir");
  });
});
