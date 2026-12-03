import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sceneIssues, type SceneRules } from "../src/podcast/checks.js";
import { castSpeakers, checkFormat } from "../src/podcast/pipeline.js";
import { sceneSystem } from "../src/podcast/prompts.js";
import { checkLabels, chunkTurns, guideFromStyle, measureStyle, shares, HOST_MOVES, type RecordedEpisode, type StyleProfile } from "../src/podcast/style.js";
import type { Note, ScriptStyle, Speaker, Turn } from "../src/podcast/types.js";

const episode: RecordedEpisode = {
  file: "a.webm",
  durationSec: 120,
  host: "B",
  turns: [
    { speaker: "A", start: 0, end: 10, text: "So the thing about the stars in this painting is that they swirl like nothing you have ever seen before in the sky." },
    { speaker: "B", start: 10, end: 11, text: "Wow." },
    { speaker: "B", start: 12, end: 14, text: "Wait, so did he, like, actually see that?" },
    { speaker: "A", start: 14, end: 30, text: "Not exactly, he painted what he felt, and you know the town below is not even the real town he could see from his window." },
    { speaker: "B", start: 30, end: 31, text: "That's crazy, right?" },
  ],
};

describe("style measurements", () => {
  test("host share, turn lengths, questions, reactions and casual words", () => {
    const stats = measureStyle([episode]);
    assert.equal(stats.episodes, 1);
    assert.equal(stats.minutes, 2);
    assert.equal(stats.turnsPerMinute, 2.5);
    assert.ok(stats.hostWordShare > 0.1 && stats.hostWordShare < 0.3);
    assert.equal(stats.host.questionRate, 0.67);
    assert.equal(stats.host.reactionRate, 0.67);
    assert.ok(stats.hostMarkers.like > 0);
    assert.ok(stats.hostMarkers["crazy / wild / insane"] > 0);
    assert.ok(stats.guest.medianWords > stats.host.medianWords);
  });

  test("transcripts are labelled in chunks marked host and guest", () => {
    const [chunk] = chunkTurns(episode);
    assert.equal(chunk.first, 0);
    assert.match(chunk.text, /^0 G: So the thing/m);
    assert.match(chunk.text, /^1 H: Wow\./m);
  });

  test("labels keep only known moves and need host labels", () => {
    const labels = checkLabels({ hostMoves: [{ turn: 1, move: "reaction" }, { turn: 2, move: "dance" }], guestMoves: [], patterns: [" Reacts a lot. ", ""] });
    assert.deepEqual(labels.hostMoves, [{ turn: 1, move: "reaction" }]);
    assert.deepEqual(labels.patterns, ["Reacts a lot."]);
    assert.throws(() => checkLabels({ hostMoves: [], guestMoves: [], patterns: [] }), /host turns/);
    const share = shares(["reaction", "reaction", "joke", "basic_question"], HOST_MOVES);
    assert.equal(share.reaction, 0.5);
    assert.equal(share.weird_question, 0);
  });
});

const speakers: Speaker[] = [
  { id: "S1", name: "Ashu", voice: "ashu", role: "host" },
  { id: "S2", name: "Sam", voice: "ashu", role: "guest" },
];
const notes: Note[] = [{ id: "N1", text: "Fact one." }];
const profile: StyleProfile = {
  name: "talky",
  createdAt: "",
  sources: [],
  stats: { ...measureStyle([episode]), hostWordShare: 0.28 },
  hostMoves: {},
  guestMoves: {},
  patterns: [],
  rules: ["The host reacts often."],
  recipes: ["Reaction, then a wild what-if."],
};
const interview: ScriptStyle = { tone: "playful", tags: true, format: "interview", guide: guideFromStyle(profile) };
const rules: SceneRules = { scene: 1, speakers, notes, words: 60, opening: false, style: interview };
const turn = (speaker: string, text: string, energy = 0.5): Turn => ({ speaker, text, energy, sources: ["N1"], scene: 1 });

describe("interview format", () => {
  test("two speakers: the host asks, the guest explains", () => {
    const [host, guest] = castSpeakers(["ashu", "ashu"], ["Ashu", "Sam"], "playful", "interview");
    assert.match(host.role, /never explains the document/);
    assert.match(guest.role, /never claims to have written it/);
    assert.throws(() => castSpeakers(["ashu", "ai", "ashu"], [], "playful", "interview"), /exactly 2/);
    assert.equal(checkFormat(undefined), "panel");
    assert.equal(checkFormat(undefined, "rogan"), "interview");
    assert.throws(() => checkFormat("debate"), /panel or interview/);
  });

  test("the writer gets the interview rules and the learned style", () => {
    const system = sceneSystem(speakers, interview);
    assert.match(system, /This is an interview/);
    assert.match(system, /weird or absurd what-if in every scene/);
    assert.match(system, /speaks about 28% of the words/);
    assert.match(system, /The host reacts often/);
    assert.match(system, /Reaction, then a wild what-if/);
    assert.doesNotMatch(sceneSystem(speakers, { tone: "playful", tags: true }), /This is an interview/);
  });

  test("a host who lectures, never asks or reacts is sent back; so is a guest who claims the paper", () => {
    const lecture = Array.from({ length: 60 }, () => "word").join(" ");
    const issues = sceneIssues([
      turn("S1", `So here is how it works. ${lecture}.`, 0.3),
      turn("S2", "Right, and our results showed it works.", 0.8),
      turn("S1", `And another thing. ${lecture}.`),
    ], rules).join("\n");
    assert.match(issues, /Ashu speaks \d+% of the words/);
    assert.match(issues, /asks only 0 question/);
    assert.match(issues, /never just reacts/);
    assert.match(issues, /Ashu explaining at length/);
    assert.match(issues, /says "our"/);
    assert.match(issues, /no weird or what-if question/);
  });

  test("a good interview scene passes, and one-word reactions are fine on Turbo", () => {
    const explain = "The authors tested it on two translation tasks and it beat every earlier system while training much faster than before.";
    const good = [
      turn("S1", "Okay, so what did they actually test?", 0.6),
      turn("S2", explain, 0.5),
      turn("S1", "Wow.", 0.8),
      turn("S1", "Wait, could it translate my dog's barking?", 0.8),
      turn("S2", `[laugh] Sadly no. ${explain}`, 0.7),
      turn("S1", "Huh. Fair enough.", 0.3),
    ];
    const issues = sceneIssues(good, rules).filter(issue => /speaks|question|reacts|explaining|authors|too short/.test(issue));
    assert.deepEqual(issues, []);
    assert.match(sceneIssues([turn("S1", "Wow."), turn("S2", explain)], { ...rules, style: { tone: "playful", tags: false, format: "interview" } }).join(), /too short/);
  });

  test("nodding hosts, laughs at plain facts, guest 'we' and broken numbers are sent back", () => {
    const explain = "The authors tested it on two translation tasks and the model beat every earlier system while training much faster.";
    const issues = sceneIssues([
      turn("S1", "So what did they test?", 0.5),
      turn("S2", `${explain} Then we scale the scores, reaching ninety zero point four.`, 0.3),
      turn("S1", "[laugh] Crazy, huh?", 0.7),
      turn("S2", explain, 0.4),
      turn("S1", "Makes sense.", 0.5),
      turn("S2", explain, 0.4),
      turn("S1", "Impressive.", 0.5),
      turn("S2", explain, 0.4),
      turn("S1", "Sounds huge.", 0.5),
    ], rules).join("\n");
    assert.match(issues, /mostly just nods/);
    assert.match(issues, /laughs at a calm, plain line/);
    assert.match(issues, /says "we"/);
    assert.match(issues, /"ninety zero"/);
  });
});
