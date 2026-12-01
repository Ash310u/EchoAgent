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

export type SceneCheck = {
  scene: number;
  speakers: Speaker[];
  notes: Note[];
  words: number;
  last: boolean;
};

export function checkScene(value: unknown, options: SceneCheck): Turn[] {
  const { speakers, notes, words, last } = options;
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
      scene: options.scene,
    });
  }
  if (turns.length === 0) throw new Error("The scene has no spoken lines.");

  const silent = speakers.filter(speaker => !turns.some(turn => turn.speaker === speaker.id));
  if (silent.length) throw new Error(`Every speaker must talk; ${silent.map(speaker => speaker.id).join(", ")} said nothing.`);
  if (!turns.some(turn => turn.sources.length > 0)) {
    throw new Error(`No turn names its sources. Use note ids such as ${notes[0]?.id}.`);
  }

  if (!last) {
    const total = turns.reduce((sum, turn) => sum + countWords(turn.text), 0);
    if (total < words * 0.7) throw new Error(`The scene has only ${total} words; write about ${words}.`);
    if (total > words * 1.5) throw new Error(`The scene has ${total} words; write about ${words}.`);
    const long = turns.find(turn => countWords(turn.text) > MAX_TURN_WORDS);
    if (long) throw new Error(`A turn is longer than ${MAX_TURN_WORDS} words ("${long.text.slice(0, 40)}…"). Let others react.`);
    // Very short lines make the voice engine ramble.
    const short = turns.find(turn => countWords(turn.text) < MIN_TURN_WORDS);
    if (short) throw new Error(`"${short.text}" is too short. Write at least 4 words in every turn.`);
  }
  return turns;
}
