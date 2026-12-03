import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { checkOutline, cleanSpokenText, countWords, parseScene, sceneIssues, type SceneRules } from "../src/podcast/checks.js";
import { GroqClient, retryDelayMs, type JsonRequest, type JsonModel } from "../src/podcast/groq.js";
import { editorSystem, outlineSystem, scenePrompt, sceneSystem } from "../src/podcast/prompts.js";
import { planLength, writeScript } from "../src/podcast/writer.js";
import type { Note, ScriptStyle, Speaker, Turn } from "../src/podcast/types.js";

const speakers: Speaker[] = [
  { id: "S1", name: "Ashu", voice: "ashu", role: "host" },
  { id: "S2", name: "Alex", voice: "ai", role: "guest" },
];
const notes: Note[] = [{ id: "N1", text: "Fact one." }, { id: "N2", text: "Fact two." }];
const rules: SceneRules = { scene: 0, speakers, notes, words: 40, opening: false };
const turn = (speaker: string, text: string, sources: string[] = []): Turn => ({ speaker, text, energy: 0.5, sources, scene: 0 });

describe("script checks", () => {
  test("stage directions and markdown never reach the voice", () => {
    assert.equal(cleanSpokenText("[laughs] It **really** works (laughs) well"), "It really works well");
    assert.equal(countWords("Well, it's twenty-eight - points."), 4);
  });

  test("a scene is parsed, repaired and limited to known speakers and notes", () => {
    const turns = parseScene({ turns: [
      { speaker: "S1", text: "So what does it do", energy: 3, sources: ["N1", "N9"] },
      { speaker: "S2", text: "[sighs]", energy: 0.5, sources: [] },
      { speaker: "S2", text: "It reads the whole sentence at once, every word together", energy: 0.5, sources: [] },
    ] }, rules);
    assert.equal(turns.length, 2);
    assert.equal(turns[0].text, "So what does it do.");
    assert.equal(turns[0].energy, 0.9);
    assert.deepEqual(turns[0].sources, ["N1"]);
    assert.throws(() => parseScene({ turns: [{ speaker: "S3", text: "Hi there everyone", energy: 0.5, sources: [] }] }, rules), /not a speaker/);
    assert.throws(() => parseScene({ turns: [{ speaker: "S1", text: "Only one person talks", energy: 0.5, sources: [] }] }, rules), /S2 said nothing/);
  });

  test("the editor is told about symbols, digits, formulas, stock phrases and alternation", () => {
    const issues = sceneIssues([
      turn("S1", "It scores 28.4 on the test, which is good.", ["N1"]),
      turn("S2", "Exactly, the score is softmax of Q times K over root d k."),
      turn("S1", "And the cost is O(n) per layer they say."),
      turn("S2", "Models like ConvS2S and P100 GPUs are just names."),
    ], rules).join("\n");
    assert.match(issues, /contains digits/);
    assert.match(issues, /reads out a formula/);
    assert.match(issues, /stock phrase/);
    assert.match(issues, /cannot be spoken/);
    assert.doesNotMatch(issues, /ConvS2S/);

    const alternating = Array.from({ length: 8 }, (_, i) => turn(i % 2 ? "S2" : "S1", "A perfectly normal sentence of words.", ["N1"]));
    assert.match(sceneIssues(alternating, { ...rules, words: 48 }).join(), /strictly alternate/);
    assert.match(sceneIssues(alternating, { ...rules, words: 48, opening: true }).join(), /never says the name Ashu or Alex/);
  });

  test("with Turbo, sound tags stay and written laughs become tags", () => {
    assert.equal(cleanSpokenText("(laughs) Okay, [Chuckle] fine. [applause] Really (sighs).", true), "[laugh] Okay, [chuckle] fine. Really [sigh].");
    assert.equal(countWords("[laugh] Okay, fine."), 2);
    const [line] = parseScene({ turns: [
      { speaker: "S1", text: "[laugh] Okay, that one got me.", energy: 0.8, sources: [] },
      { speaker: "S2", text: "It was a good one.", energy: 0.5, sources: [] },
    ] }, { ...rules, style: { tone: "playful", tags: true } });
    assert.equal(line.text, "[laugh] Okay, that one got me.");
    const [plain] = parseScene({ turns: [
      { speaker: "S1", text: "[laugh] Okay, that one got me.", energy: 0.8, sources: [] },
      { speaker: "S2", text: "It was a good one.", energy: 0.5, sources: [] },
    ] }, rules);
    assert.equal(plain.text, "Okay, that one got me.");
    const [ending] = parseScene({ turns: [
      { speaker: "S1", text: "That was my best joke [chuckle]", energy: 0.7, sources: [] },
      { speaker: "S2", text: "It was not.", energy: 0.5, sources: [] },
    ] }, { ...rules, style: { tone: "playful", tags: true } });
    assert.equal(ending.text, "That was my best joke. [chuckle]");
  });

  test("a playful scene must laugh, move its energy, and not overdo the tags", () => {
    const playful: SceneRules = { ...rules, words: 48, style: { tone: "playful", tags: true } };
    const flat = Array.from({ length: 8 }, (_, i) => turn(i % 3 ? "S2" : "S1", "A perfectly normal sentence of words.", ["N1"]));
    const issues = sceneIssues([...flat, turn("S1", "Haha, that is funny though.")], playful).join("\n");
    assert.match(issues, /energy stays flat/);
    assert.match(issues, /Nobody laughs/);
    assert.match(issues, /writes laughter as a word/);

    const lively = flat.map((item, i) => ({ ...item, energy: i === 2 ? 0.85 : i === 5 ? 0.3 : 0.5 }));
    lively[3] = { ...lively[3], text: "[laugh] Okay, a perfectly normal sentence." };
    assert.equal(sceneIssues(lively, playful).filter(issue => /flat|laughs|tags/.test(issue)).length, 0);

    const tagged = lively.map(item => ({ ...item, text: `[chuckle] ${item.text.replace(/^\[laugh\] /, "")}` }));
    assert.match(sceneIssues(tagged, playful).join(), /sound tags in 8 turns/);
    const afterFact = lively.map((item, i) => (i === 3 ? { ...item, text: "It scores twenty eight point four. [laugh]" } : item));
    assert.match(sceneIssues(afterFact, playful).join(), /ends with a laugh/);
    assert.equal(sceneIssues(flat, rules).filter(issue => /flat|laughs/.test(issue)).length, 0);
  });

  test("prompts ask for jokes and tags only when the tone and voice allow them", () => {
    const withTags: ScriptStyle = { tone: "playful", tags: true };
    const noTags: ScriptStyle = { tone: "playful", tags: false };
    assert.match(sceneSystem(speakers, withTags), /\[laugh\]/);
    assert.match(sceneSystem(speakers, withTags), /light moments/);
    assert.doesNotMatch(sceneSystem(speakers, noTags), /\[chuckle\]/);
    assert.match(sceneSystem(speakers, noTags), /light moments/);
    assert.doesNotMatch(sceneSystem(speakers), /light moments|\[laugh\]/);
    assert.match(editorSystem(speakers, withTags), /removes the fun has failed/);
    assert.match(outlineSystem(3), /"mood"/);
    assert.match(outlineSystem(3), /"banter"/);
    assert.match(sceneSystem(speakers, withTags), /always a reaction to something funny/);
    const outline = { title: "T", scenes: [{ title: "A", goal: "g", mood: "fast and excited", banter: "Sam teases Ashu", noteIds: ["N1"] }] };
    const brief = scenePrompt({ documentTitle: "D", outline, index: 0, notes, speakers, previous: [], covered: [], words: 100, playful: true });
    assert.match(brief, /Mood: fast and excited/);
    assert.match(brief, /Light moment: Sam teases Ashu/);
  });

  test("the outline drops unknown and repeated notes", () => {
    const outline = checkOutline({ title: "T", scenes: [
      { title: "A", goal: "g", noteIds: ["N1", "N7"] },
      { title: "B", goal: "g", noteIds: ["N1", "N2"] },
    ] }, notes, 2, false);
    assert.deepEqual(outline.scenes.map(scene => scene.noteIds), [["N1"], ["N2"]]);
    assert.throws(() => checkOutline({ title: "T", scenes: [{ title: "A", goal: "g", noteIds: ["N1"] }] }, notes, 2, false), /exactly 2/);
  });

  test("episode length becomes scenes of a speakable size", () => {
    assert.deepEqual(planLength(5), { scenes: 3, wordsPerScene: 267 });
    assert.deepEqual(planLength(1), { scenes: 2, wordsPerScene: 80 });
  });
});

describe("Groq client", () => {
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers });
  const ok = (content: unknown) => reply(200, { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }] });
  const request: JsonRequest<string> = {
    name: "test", system: "s", user: "u", schema: {}, maxTokens: 10,
    accept: value => {
      const answer = (value as { answer: string }).answer;
      if (answer === "bad") throw new Error("Not good enough.");
      return answer;
    },
  };

  test("waits as long as the server asks after a rate limit", async () => {
    const waits: number[] = [];
    const replies = [reply(429, { error: { message: "slow down" } }, { "retry-after": "3" }), ok({ answer: "yes" })];
    const client = new GroqClient({ apiKey: "k", fetch: async () => replies.shift()!, sleep: async ms => void waits.push(ms) });
    assert.equal(await client.json(request), "yes");
    assert.deepEqual(waits, [3500]);
  });

  test("a rejected answer is sent back with the reason", async () => {
    const bodies: string[] = [];
    const replies = [ok({ answer: "bad" }), ok({ answer: "good" })];
    const client = new GroqClient({ apiKey: "k", fetch: async (_url, init) => { bodies.push(String(init?.body)); return replies.shift()!; }, sleep: async () => {} });
    assert.equal(await client.json(request), "good");
    assert.match(JSON.parse(bodies[1]).messages[1].content, /rejected: Not good enough/);
  });

  test("good JSON that Groq's schema check refused is used", async () => {
    const failed = reply(400, { error: { code: "json_validate_failed", failed_generation: '{"answer":"rescued"}' } });
    const client = new GroqClient({ apiKey: "k", fetch: async () => failed, sleep: async () => {} });
    assert.equal(await client.json(request), "rescued");
  });

  test("a refused key stops at once and never shows the key", async () => {
    const client = new GroqClient({ apiKey: "secret-key", fetch: async () => reply(401, { error: { message: "invalid" } }), sleep: async () => {} });
    await assert.rejects(client.json(request), error => /refused the API key/.test((error as Error).message) && !/secret-key/.test((error as Error).message));
  });

  test("retry delays follow the server, else grow", () => {
    assert.equal(retryDelayMs("1.5", 0), 2000);
    assert.equal(retryDelayMs(null, 0), 2000);
    assert.equal(retryDelayMs(null, 10), 30_000);
  });
});

/** A stand-in for the model that answers by request name. */
export function fakeModel(): JsonModel & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async json<T>(request: JsonRequest<T>): Promise<T> {
      calls.push(request.name);
      const replies: Record<string, unknown> = {
        notes: { title: "A Paper", notes: ["The method is fast.", "It scores well.", "It has one limit.", "It was tested once."] },
        outline: { title: "The Episode", scenes: [{ title: "One", goal: "g", noteIds: ["N1", "N2"] }, { title: "Two", goal: "g", noteIds: ["N3", "N4"] }] },
        scene: { turns: [
          { speaker: "S1", text: "I'm Ashu, and this paper is about speed.", energy: 0.5, sources: [] },
          { speaker: "S2", text: "I'm Alex. The method is fast, and it scores well too.", energy: 0.6, sources: ["N1", "N2", "N3"] },
          { speaker: "S2", text: "It was only tested once, though, which is a real limit.", energy: 0.4, sources: ["N4"] },
        ] },
      };
      return request.accept(replies[request.name === "edited scene" ? "scene" : request.name], true);
    },
  };
}

describe("script writer", () => {
  test("writes notes, an outline and edited scenes, and reuses saved steps", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-writer-"));
    try {
      const source = { origin: "paper.pdf", kind: "pdf", title: "", text: "Some document text. ".repeat(100), truncated: false };
      const model = fakeModel();
      const script = await writeScript({ source, speakers, minutes: 1, model, workDir: dir });
      assert.equal(script.title, "The Episode");
      assert.equal(script.notes.length, 4);
      assert.deepEqual([...new Set(script.turns.map(item => item.scene))], [0, 1]);
      assert.deepEqual(model.calls, ["notes", "outline", "scene", "edited scene", "scene", "edited scene"]);

      const again = fakeModel();
      await writeScript({ source, speakers, minutes: 1, model: again, workDir: dir });
      assert.deepEqual(again.calls, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
