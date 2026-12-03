import { LAUGH_TAGS, normalizeTags, stripTags, tagsIn } from "./tags.js";
import type { Note, Outline, Scene, ScriptStyle, Speaker, Turn } from "./types.js";

/**
 * Checks on what the model wrote. They stand in for a human review: each one
 * either repairs the answer or throws a message the model can act on.
 * Problems of taste are only raised while there are tries left.
 */

const MAX_TURN_WORDS = 90;
const MIN_TURN_WORDS = 3;
/** Turn energy limits: 0.2 is quiet and thoughtful, 0.9 laughing or amazed. */
export const MIN_ENERGY = 0.2;
export const MAX_ENERGY = 0.9;
/** A scene whose energy moves less than this sounds flat. */
const MIN_ENERGY_SPREAD = 0.3;
const MAX_TAGS_PER_TURN = 2;

/** Words, not counting sound tags such as [laugh]. */
export function countWords(text: string): number {
  return stripTags(text).split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

/**
 * Remove what must never reach the voice engine. With `tags`, known sound
 * tags stay (Turbo performs them) and written-out laughs become tags.
 */
export function cleanSpokenText(text: string, tags = false): string {
  const cleaned = text
    .replace(/\((laugh|laughs|laughing|chuckle|chuckles|sigh|sighs|gasp|gasps)\)/gi, (_, word: string) => (tags ? `[${word.replace(/s$|ing$/, "").toLowerCase()}]` : " "))
    .replace(/\((?:pauses?|smiles?)\)/gi, " ")
    .replace(/[*_`#]/g, "");
  return (tags ? normalizeTags(cleaned) : stripTags(cleaned)).replace(/\s+/g, " ").trim();
}

export function checkNotes(value: unknown): { title: string; notes: string[] } {
  const reply = value as { title?: unknown; notes?: unknown };
  const notes = (Array.isArray(reply.notes) ? reply.notes : [])
    .filter((note): note is string => typeof note === "string")
    .map(note => note.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return { title: typeof reply.title === "string" ? reply.title.trim() : "", notes };
}

export function checkOutline(value: unknown, notes: Note[], sceneCount: number, last: boolean): Outline {
  const reply = value as Outline;
  if (!reply.title?.trim() || !Array.isArray(reply.scenes) || reply.scenes.length === 0) {
    throw new Error("The outline needs a title and scenes.");
  }
  if (reply.scenes.length !== sceneCount && !last) throw new Error(`Plan exactly ${sceneCount} scenes.`);
  const known = new Set(notes.map(note => note.id));
  const used = new Set<string>();
  const scenes: Scene[] = reply.scenes.slice(0, sceneCount).map(scene => {
    // Unknown and repeated notes are dropped.
    const noteIds = scene.noteIds.filter(id => known.has(id) && !used.has(id) && used.add(id));
    return { title: scene.title.trim(), goal: scene.goal.trim(), mood: String(scene.mood ?? "").trim(), banter: String(scene.banter ?? "").trim(), noteIds };
  });
  const empty = scenes.findIndex(scene => scene.noteIds.length === 0);
  if (empty >= 0 && !last) throw new Error(`Scene ${empty + 1} has no notes of its own. Use each note in only one scene.`);
  const kept = scenes.filter(scene => scene.noteIds.length > 0);
  if (kept.length === 0) throw new Error("No scene uses a note from the list.");
  return { title: reply.title.trim(), scenes: kept };
}

export type SceneRules = {
  scene: number;
  speakers: Speaker[];
  notes: Note[];
  words: number;
  /** The first scene has to introduce the speakers. */
  opening: boolean;
  /** Missing means the serious tone without sound tags. */
  style?: ScriptStyle;
};

/** End with punctuation; a trailing sound tag stays after the full stop. */
function endSentence(text: string): string {
  const [, body, tag = ""] = text.match(/^(.*?)((?:\s*\[[a-z]+\])*)$/) ?? [, text, ""];
  const closed = /[.!?]["']?$/.test(body) ? body : `${body.replace(/[,;:\s-]+$/, "")}.`;
  return `${closed}${tag}`;
}

/** Turn a reply into usable turns; throws when that is impossible. */
export function parseScene(value: unknown, rules: SceneRules): Turn[] {
  const { speakers, notes } = rules;
  const ids = new Set(speakers.map(speaker => speaker.id));
  const known = new Set(notes.map(note => note.id));
  const reply = (value as { turns?: Turn[] }).turns;
  if (!Array.isArray(reply)) throw new Error("The scene has no turns.");

  const turns: Turn[] = [];
  for (const raw of reply) {
    if (!ids.has(raw.speaker)) throw new Error(`"${raw.speaker}" is not a speaker. Use ${[...ids].join(" or ")}.`);
    const text = cleanSpokenText(String(raw.text ?? ""), rules.style?.tags ?? false);
    if (countWords(text) === 0) continue;
    const energy = Number(raw.energy);
    turns.push({
      speaker: raw.speaker,
      text: endSentence(text),
      energy: Number.isFinite(energy) ? Math.min(MAX_ENERGY, Math.max(MIN_ENERGY, energy)) : 0.5,
      sources: (Array.isArray(raw.sources) ? raw.sources : []).filter(id => known.has(id)),
      scene: rules.scene,
    });
  }
  if (turns.length === 0) throw new Error("The scene has no spoken lines.");
  const silent = speakers.filter(speaker => !turns.some(turn => turn.speaker === speaker.id));
  if (silent.length) throw new Error(`Every speaker must talk; ${silent.map(speaker => speaker.id).join(", ")} said nothing.`);
  return turns;
}

/** Characters and notation a voice cannot say. */
const UNSPEAKABLE = /[=^√∑∈≤≥<>~|{}\\/·×±²³ᵀ₀-₉]|https?:|\b[A-Za-z]\(|\b[a-z]+_[a-z]+\b/u;
/** Formulas written out in words are just as hard to follow. */
const SPOKEN_FORMULA = /\b(?:O of|to the power of|transpose|log base|d ?model|d ?k\b|softmax of)|\b[QKV] times\b/i;
const STOCK_OPENING = /^(?:\[[a-z]+\]\s*)?(?:exactly|absolutely|great question|good question|that's fascinating|fascinating|got it)\b/i;
/** Laughter written as words is read out, not laughed. */
const WRITTEN_LAUGH = /\b(?:ha\s*){2,}\b|\bhaha\w*|\bhehe\w*|\blol\b/i;

/** Problems in a scene that the editor should fix. An empty list means it passes. */
export function sceneIssues(turns: Turn[], rules: SceneRules): string[] {
  const issues: string[] = [];
  const quote = (turn: Turn) => `"${turn.text.length > 50 ? `${turn.text.slice(0, 50)}…` : turn.text}"`;

  const total = turns.reduce((sum, turn) => sum + countWords(turn.text), 0);
  if (total < rules.words * 0.7) issues.push(`The scene has only ${total} words; aim for about ${rules.words}.`);
  if (total > rules.words * 1.35) issues.push(`The scene has ${total} words; cut it to about ${rules.words}.`);

  for (const turn of turns) {
    const words = countWords(turn.text);
    if (words > MAX_TURN_WORDS) issues.push(`${quote(turn)} is longer than ${MAX_TURN_WORDS} words; let others react.`);
    // Very short lines make the standard engine ramble; Turbo says them cleanly.
    if (words < minWords(rules)) issues.push(`${quote(turn)} is too short; write at least ${minWords(rules) + 1} words.`);
    const symbol = turn.text.match(UNSPEAKABLE);
    if (symbol) issues.push(`${quote(turn)} contains "${symbol[0]}", which cannot be spoken; say the idea in words.`);
    if (/\b\d/.test(turn.text)) issues.push(`${quote(turn)} contains digits; write numbers as they are spoken.`);
    const broken = turn.text.match(BROKEN_NUMBER);
    if (broken) issues.push(`${quote(turn)} says "${broken[0]}"; a number such as 90.4 is "ninety point four".`);
    const formula = turn.text.match(SPOKEN_FORMULA);
    if (formula) issues.push(`${quote(turn)} reads out a formula ("${formula[0]}"); explain the idea instead.`);
    if (STOCK_OPENING.test(turn.text)) issues.push(`${quote(turn)} opens with a stock phrase; react to the content instead.`);
  }
  if (!turns.some(turn => turn.sources.length > 0)) issues.push(`No turn names its sources, such as ${rules.notes[0]?.id}.`);
  if (rules.style?.tone === "playful") issues.push(...playfulIssues(turns, rules.style, quote));
  if (rules.style?.format === "interview") issues.push(...interviewIssues(turns, rules, quote));

  const sameTwice = turns.some((turn, index) => index > 0 && turns[index - 1].speaker === turn.speaker);
  if (turns.length >= 8 && !sameTwice) {
    issues.push("The speakers strictly alternate; let one person speak in two turns in a row once, with a new thought in the second.");
  }
  if (rules.opening) {
    const spoken = turns.map(turn => turn.text).join(" ").toLowerCase();
    const missing = rules.speakers.filter(speaker => !spoken.includes(speaker.name.toLowerCase()));
    if (missing.length) issues.push(`The opening never says the name ${missing.map(speaker => speaker.name).join(" or ")}.`);
  }
  return issues;
}

function minWords(rules: SceneRules): number {
  return rules.style?.format === "interview" && rules.style.tags ? 1 : MIN_TURN_WORDS;
}

/** The guest knows the document but never claims to have written it. */
const AUTHORSHIP = /\b(?:we|we're|we've|our|ours|us)\b|\bmy (?:paper|study|work|results?|model|experiments?|team)\b|\bI (?:wrote|designed|trained|built|ran)\b/i;
/** A question that leaves the paper's own ground: a what-if, an odd scenario. */
const WILD_QUESTION = /\b(?:what if|imagine|suppose|picture|could (?:it|you|this|that|they)|would (?:it|you|this|that)|is it possible)\b[^?]*\?/i;
/** A host who only says "Makes sense." for several turns is not interviewing. */
const MAX_REACTION_SHARE = 0.6;
/** "ninety zero point four" for 90.4: a tens word cannot be followed by zero. */
const BROKEN_NUMBER = /\b(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety) zero\b/i;
/** A host turn this long is explaining, which is the guest's job. */
const HOST_EXPLAINS_WORDS = 55;

/** The host asks and reacts, the guest explains, close to the style's balance. */
function interviewIssues(turns: Turn[], rules: SceneRules, quote: (turn: Turn) => string): string[] {
  const issues: string[] = [];
  const [host, guest] = rules.speakers;
  const hostTurns = turns.filter(turn => turn.speaker === host.id);
  const hostWords = hostTurns.reduce((sum, turn) => sum + countWords(turn.text), 0);
  const allWords = turns.reduce((sum, turn) => sum + countWords(turn.text), 0);
  const target = rules.style?.guide?.hostWordShare ?? 0.3;
  const share = hostWords / Math.max(1, allWords);
  if (share > target + 0.17) {
    issues.push(`${host.name} speaks ${Math.round(share * 100)}% of the words; aim for about ${Math.round(target * 100)}%. ${host.name} asks and reacts, ${guest.name} explains.`);
  }
  const questions = hostTurns.filter(turn => turn.text.includes("?")).length;
  if (questions < 2) issues.push(`${host.name} asks only ${questions} question(s); the host drives the scene with questions.`);
  if (!hostTurns.some(turn => WILD_QUESTION.test(turn.text))) {
    issues.push(`${host.name} asks no weird or what-if question; add one, such as an odd scenario from everyday life, and let ${guest.name} answer it seriously from the notes.`);
  }
  const reactions = hostTurns.filter(turn => countWords(turn.text) <= 4 && !turn.text.includes("?")).length;
  if (hostTurns.length >= 4 && reactions / hostTurns.length >= MAX_REACTION_SHARE) {
    issues.push(`${host.name} mostly just nods (${reactions} of ${hostTurns.length} turns); follow reactions with a real question.`);
  }
  if (!hostTurns.some(turn => countWords(turn.text) <= 6)) {
    issues.push(`${host.name} never just reacts; add quick reactions of a few words after ${guest.name}'s explanations.`);
  }
  for (const turn of hostTurns) {
    if (countWords(turn.text) > HOST_EXPLAINS_WORDS && !turn.text.includes("?")) {
      issues.push(`${quote(turn)} has ${host.name} explaining at length; give the explanation to ${guest.name} and let ${host.name} ask.`);
    }
  }
  for (const turn of turns.filter(item => item.speaker === guest.id)) {
    const claim = turn.text.match(AUTHORSHIP);
    if (claim) issues.push(`${quote(turn)} says "${claim[0]}", as if ${guest.name} wrote the document or worked on it; say "the authors", "the model" or "they".`);
  }
  return issues;
}

/** A playful scene needs light moments, laughter and a rise and fall in energy. */
function playfulIssues(turns: Turn[], style: ScriptStyle, quote: (turn: Turn) => string): string[] {
  const issues: string[] = [];
  const energies = turns.map(turn => turn.energy);
  if (turns.length >= 6 && Math.max(...energies) - Math.min(...energies) < MIN_ENERGY_SPREAD) {
    issues.push("The energy stays flat; let it rise to 0.7 or more at a surprise or a joke, and fall to 0.35 or less for a thoughtful moment.");
  }
  for (const turn of turns) {
    if (WRITTEN_LAUGH.test(turn.text)) {
      issues.push(`${quote(turn)} writes laughter as a word; ${style.tags ? "use [laugh] or [chuckle] instead" : "show it in the reply instead"}.`);
    }
  }
  if (!style.tags) return issues;
  const tags = turns.flatMap(turn => tagsIn(turn.text));
  if (!tags.some(tag => LAUGH_TAGS.includes(tag))) {
    issues.push("Nobody laughs in this scene; add a light moment and let someone react with [laugh] or [chuckle].");
  }
  for (const [index, turn] of turns.entries()) {
    const before = turns[index - 1];
    // Energy is the writer's own mark of an amused or excited line.
    if (/^\[(?:laugh|chuckle)\]/.test(turn.text) && before && before.speaker !== turn.speaker && before.energy < 0.6) {
      issues.push(`${quote(turn)} laughs at a calm, plain line; a laugh answers something funny, so make the line before it a joke (energy 0.6 or more) or drop the laugh.`);
    }
  }
  for (const turn of turns) {
    if (/\[(?:laugh|chuckle)\]\s*$/.test(turn.text)) {
      issues.push(`${quote(turn)} ends with a laugh; a laugh reacts to a joke, so move it to the start of the reply to something funny, or write a joke first.`);
    }
  }
  if (tags.length > Math.ceil(turns.length / 3)) {
    issues.push(`The scene has ${tags.length} sound tags in ${turns.length} turns; keep about one tag for every four turns.`);
  }
  for (const turn of turns) {
    if (tagsIn(turn.text).length > MAX_TAGS_PER_TURN) issues.push(`${quote(turn)} has too many sound tags; keep one.`);
  }
  return issues;
}
