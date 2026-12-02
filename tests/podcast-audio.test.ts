import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { speakerGains } from "../src/podcast/mix.js";
import { castSpeakers, episodeFolder } from "../src/podcast/pipeline.js";
import { pruneClips, renderClips } from "../src/podcast/render.js";
import { buildTimeline, exaggerationFor, PAUSES } from "../src/podcast/timeline.js";
import type { Speaker, Turn } from "../src/podcast/types.js";
import { DEFAULT_SETTINGS } from "../src/voice-clone/profile.js";

const speakers: Speaker[] = [
  { id: "S1", name: "Ashu", voice: "ashu", role: "host" },
  { id: "S2", name: "Alex", voice: "ai", role: "guest" },
];
const voices = { ashu: { baseExaggeration: 0.5, identity: "ashu-v1" }, ai: { baseExaggeration: 0.5, identity: "ai" } };
const turn = (speaker: string, text: string, scene = 0, energy = 0.5): Turn => ({ speaker, text, energy, sources: [], scene });

describe("timeline", () => {
  const turns = [
    turn("S1", "Hello there, this is the start."),
    turn("S2", "And this is the reply."),
    turn("S2", "Plus an afterthought from the same person."),
    turn("S1", "A new part begins here.", 1, 0.8),
  ];

  test("clips keep the script order, with voices and pauses", () => {
    const clips = buildTimeline(turns, speakers, voices);
    assert.deepEqual(clips.map(clip => clip.voice), ["ashu", "ai", "ai", "ashu"]);
    assert.deepEqual(clips.map(clip => clip.pauseBeforeMs), [0, PAUSES.reply, PAUSES.sameSpeaker, PAUSES.scene]);
    assert.deepEqual(clips.map(clip => clip.index), [0, 1, 2, 3]);
  });

  test("a long turn becomes several clips by the same speaker", () => {
    const long = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i + 1} of a long turn.`).join(" ");
    const clips = buildTimeline([turn("S1", long), turn("S2", "Short reply here.")], speakers, voices);
    assert.ok(clips.length >= 3);
    assert.ok(clips.slice(0, -1).every(clip => clip.voice === "ashu" && clip.turn === 0));
    assert.equal(clips[1].pauseBeforeMs, PAUSES.sameTurn);
    assert.ok(clips.every(clip => clip.spokenText.length <= 260));
  });

  test("a clip's key changes only when its sound would change", () => {
    const [a] = buildTimeline([turn("S1", "Same words.")], speakers, voices);
    const [b] = buildTimeline([turn("S1", "Same words.")], speakers, voices);
    const [c] = buildTimeline([turn("S1", "Same words.", 0, 0.8)], speakers, voices);
    const [d] = buildTimeline([turn("S1", "Same words.")], speakers, { ...voices, ashu: { baseExaggeration: 0.5, identity: "ashu-v2" } });
    assert.equal(a.key, b.key);
    assert.notEqual(a.key, c.key);
    assert.notEqual(a.key, d.key);
  });

  test("hyphens between words become spaces before the engine", () => {
    const [clip] = buildTimeline([turn("S1", "Retrieval-Augmented Generation is open-domain.")], speakers, voices);
    assert.equal(clip.spokenText, "Retrieval Augmented Generation is open domain.");
    assert.equal(clip.text, "Retrieval-Augmented Generation is open-domain.");
  });

  test("energy moves the delivery within safe limits", () => {
    assert.equal(exaggerationFor(0.5, 0.5), 0.5);
    assert.equal(exaggerationFor(0.5, 0.8), 0.68);
    assert.equal(exaggerationFor(0.25, 0.3), 0.25);
  });
});

describe("cast and mix", () => {
  test("two to four different voices, named after the voice by default", () => {
    assert.deepEqual(castSpeakers(["ashu", "ai"], []).map(speaker => speaker.name), ["Ashu", "Alex"]);
    assert.throws(() => castSpeakers(["ashu"], []), /2 to 4/);
    assert.throws(() => castSpeakers(["ai", "ai"], []), /different voice/);
    assert.throws(() => castSpeakers(["ashu", "ai"], ["Sam", "sam"]), /different name/);
  });

  test("each speaker gets one gain from the median of their clips", () => {
    const gains = speakerGains([
      { speaker: "S1", lufs: -20 }, { speaker: "S1", lufs: -22 }, { speaker: "S1", lufs: -21 },
      { speaker: "S2", lufs: -14 }, { speaker: "S2", lufs: -90 },
    ], -16);
    assert.deepEqual(gains, { S1: 5, S2: -2 });
  });

  test("episode folders are readable and safe", () => {
    const now = new Date("2026-12-02T05:30:00Z");
    assert.equal(episodeFolder("https://arxiv.org/abs/1706.03762", now), "20261202-0530-1706-03762");
    assert.equal(episodeFolder("../My Paper (final).PDF", now), "20261202-0530-my-paper-final");
  });
});

describe("clip rendering", () => {
  test("every clip is voiced once, in order, by the right voice", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-render-"));
    const worker = { command: process.execPath, args: [path.join("tests", "fixtures", "voice", "fake-worker.mjs")] };
    const engineVoices = {
      ashu: { conds: "ashu.pt", settings: DEFAULT_SETTINGS, ...voices.ashu },
      ai: { conds: null, settings: DEFAULT_SETTINGS, ...voices.ai },
    };
    const clips = buildTimeline([turn("S1", "First line here."), turn("S2", "Second line here.")], speakers, voices);
    const previous = process.env.VOICE_POLISH;
    process.env.VOICE_POLISH = "0";
    try {
      const files = await renderClips({ clips, voices: engineVoices, dir, command: worker });
      const sent = files.map(file => JSON.parse(fs.readFileSync(file, "utf8")));
      assert.deepEqual(sent.map(request => request.voice), ["ashu", "ai"]);
      assert.deepEqual(sent.map(request => request.text), ["First line here.", "Second line here."]);

      const progress: number[] = [];
      await renderClips({ clips, voices: engineVoices, dir, command: { command: "missing-command", args: [] }, progress: done => progress.push(done) });
      assert.deepEqual(progress, [2]);

      fs.writeFileSync(path.join(dir, "stale.wav"), "");
      assert.equal(pruneClips(dir, clips), 1);
      assert.deepEqual(fs.readdirSync(dir).sort(), clips.map(clip => `${clip.key}.wav`).sort());
    } finally {
      if (previous === undefined) delete process.env.VOICE_POLISH;
      else process.env.VOICE_POLISH = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
