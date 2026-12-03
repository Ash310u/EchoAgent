import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { speakerGains } from "../src/podcast/mix.js";
import { castSpeakers, checkEngine, checkTone, episodeFolder } from "../src/podcast/pipeline.js";
import { pruneClips, renderClips } from "../src/podcast/render.js";
import { normalizeTags, stripTags, tagsIn } from "../src/podcast/tags.js";
import { buildTimeline, DYNAMIC_PAUSES, exaggerationFor, gainFor, PAUSES, temperatureFor } from "../src/podcast/timeline.js";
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

  test("energy makes lines louder or softer, and Turbo livelier or steadier", () => {
    assert.equal(gainFor(0.5), 0);
    assert.equal(gainFor(0.8), 3);
    assert.equal(gainFor(0.3), -2);
    assert.equal(gainFor(0.1), -3);
    assert.equal(temperatureFor(0.5), 0.8);
    assert.ok(temperatureFor(0.8) > 0.8 && temperatureFor(0.3) < 0.8);
  });

  test("the rhythm follows the mood: laughs land fast, calm lines wait", () => {
    const clips = buildTimeline(
      [
        turn("S1", "So they trained it on the whole internet.", 0, 0.7),
        turn("S2", "[laugh] Of course they did.", 0, 0.7),
        turn("S1", "And it still could not count letters.", 0, 0.7),
        turn("S2", "Which is pretty funny, honestly.", 0, 0.7),
        turn("S1", "But here is the serious part.", 0, 0.3),
      ],
      speakers,
      voices,
      "turbo"
    );
    assert.deepEqual(clips.map(clip => clip.pauseBeforeMs), [0, DYNAMIC_PAUSES.laugh, DYNAMIC_PAUSES.banter, DYNAMIC_PAUSES.banter, DYNAMIC_PAUSES.thoughtful]);
  });

  test("sound tags reach Turbo, but never the standard engine", () => {
    const line = [turn("S1", "Wait, really? [chuckle] That is bold.")];
    assert.equal(buildTimeline(line, speakers, voices, "turbo")[0].spokenText, "Wait, really? [chuckle] That is bold.");
    assert.equal(buildTimeline(line, speakers, voices)[0].spokenText, "Wait, really? That is bold.");
    const [turbo] = buildTimeline(line, speakers, voices, "turbo");
    assert.equal(turbo.temperature, 0.8);
    assert.equal(buildTimeline(line, speakers, voices)[0].temperature, undefined);
  });

  test("a tag on its own joins the sentence next to it", () => {
    const long = `${Array.from({ length: 6 }, (_, i) => `This is sentence number ${i + 1} of a long turn, padded with words.`).join(" ")} [laugh]`;
    const clips = buildTimeline([turn("S1", long)], speakers, voices, "turbo");
    assert.ok(clips.every(clip => /[a-z]/i.test(stripTags(clip.spokenText))));
    assert.ok(clips[clips.length - 1].spokenText.endsWith("[laugh]"));
  });

  test("only known sound tags survive", () => {
    assert.equal(normalizeTags("[Laugh] No way. [applause] Really [SIGH]."), "[laugh] No way. Really [sigh].");
    assert.deepEqual(tagsIn("[laugh] ok [chuckle] [dance]"), ["laugh", "chuckle"]);
  });
});

describe("cast and mix", () => {
  test("two to four speakers, named after the voice by default; a voice may play several", () => {
    assert.deepEqual(castSpeakers(["ashu", "ai"], []).map(speaker => speaker.name), ["Ashu", "Alex"]);
    assert.throws(() => castSpeakers(["ashu"], []), /2 to 4/);
    assert.deepEqual(castSpeakers(["ashu", "ashu"], ["Ashu", "Sam"]).map(speaker => speaker.voice), ["ashu", "ashu"]);
    assert.deepEqual(castSpeakers(["ashu", "ashu"], []).map(speaker => speaker.name), ["Ashu", "Sam"]);
    assert.throws(() => castSpeakers(["ashu", "ashu"], ["Sam", "sam"]), /different name/);
    const [host, guest] = castSpeakers(["ashu", "ashu"], [], "playful");
    assert.match(host.role, /tease/);
    assert.notEqual(host.role, guest.role);
    assert.doesNotMatch(castSpeakers(["ashu", "ai"], [])[0].role, /joke/);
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

describe("episode options", () => {
  test("new episodes are playful and use Turbo unless told otherwise", () => {
    assert.equal(checkTone(undefined), "playful");
    assert.equal(checkTone("serious"), "serious");
    assert.throws(() => checkTone("silly"), /playful or serious/);
    assert.equal(checkEngine(""), "turbo");
    assert.equal(checkEngine("standard"), "standard");
    assert.throws(() => checkEngine("fast"), /turbo or standard/);
  });
});
