import type { Note, Outline, Scene, Speaker, Turn } from "./types.js";

/**
 * Checks on what the model wrote. They stand in for a human review: each one
 * either repairs the answer or throws a message the model can act on.
 * Problems of taste are only raised while there are tries left.
 */

const MAX_TURN_WORDS = 90;
const MIN_TURN_WORDS = 3;

export function countWords(text: string): number {
  return text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

/** Remove what must never reach the voice engine. */
export function cleanSpokenText(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:laughs?|laughing|sighs?|chuckles?|pauses?|smiles?)\)/gi, " ")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
    return { title: scene.title.trim(), goal: scene.goal.trim(), noteIds };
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
};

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
    const text = cleanSpokenText(String(raw.text ?? ""));
    if (countWords(text) === 0) continue;
    const energy = Number(raw.energy);
    turns.push({
      speaker: raw.speaker,
      text: /[.!?]["']?$/.test(text) ? text : `${text.replace(/[,;:\s-]+$/, "")}.`,
      energy: Number.isFinite(energy) ? Math.min(0.8, Math.max(0.3, energy)) : 0.5,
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
const STOCK_OPENING = /^(?:exactly|absolutely|great question|good question|that's fascinating|fascinating|got it)\b/i;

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
    // Very short lines make the voice engine ramble.
    if (words < MIN_TURN_WORDS) issues.push(`${quote(turn)} is too short; write at least 4 words.`);
    const symbol = turn.text.match(UNSPEAKABLE);
    if (symbol) issues.push(`${quote(turn)} contains "${symbol[0]}", which cannot be spoken; say the idea in words.`);
    if (/\b\d/.test(turn.text)) issues.push(`${quote(turn)} contains digits; write numbers as they are spoken.`);
    const formula = turn.text.match(SPOKEN_FORMULA);
    if (formula) issues.push(`${quote(turn)} reads out a formula ("${formula[0]}"); explain the idea instead.`);
    if (STOCK_OPENING.test(turn.text)) issues.push(`${quote(turn)} opens with a stock phrase; react to the content instead.`);
  }
  if (!turns.some(turn => turn.sources.length > 0)) issues.push(`No turn names its sources, such as ${rules.notes[0]?.id}.`);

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
