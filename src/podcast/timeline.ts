import { createHash } from "node:crypto";
import { prepareTtsText } from "../tts-text.js";
import { splitForSpeech } from "../voice-clone/speak.js";
import type { Speaker, Turn } from "./types.js";

/**
 * The episode as an ordered array of clips. Each clip is one piece of speech
 * by one speaker in one voice. The array order is the playing order: clips
 * never overlap, and one speaker may own several clips in a row.
 */

export type Clip = {
  index: number;
  /** Position of the turn in the script. */
  turn: number;
  scene: number;
  speaker: string;
  voice: string;
  /** Text as written in the script. */
  text: string;
  /** Text as sent to the voice engine. */
  spokenText: string;
  /** Delivery strength for the engine (its "exaggeration"). */
  exaggeration: number;
  /** Silence before this clip, in milliseconds. */
  pauseBeforeMs: number;
  /** Identifies the audio, so unchanged clips are never generated twice. */
  key: string;
};

/** Pauses that make the conversation flow; tuned by ear. */
export const PAUSES = {
  /** Between pieces of one long turn. */
  sameTurn: 180,
  /** When the other person answers. */
  reply: 320,
  /** When the same person speaks again, with a new thought. */
  sameSpeaker: 520,
  /** Between scenes. */
  scene: 850,
} as const;

/** How far turn energy (0.3 to 0.8) moves the voice from its normal delivery. */
const ENERGY_RANGE = 0.6;

/**
 * Last fixes before the engine. A hyphen between words makes it slur them
 * ("retrieval-augmented" came out as "retrieval of minted"), so it becomes a
 * space; spelled acronyms keep their hyphen-free form.
 */
export function speakable(text: string): string {
  return prepareTtsText(text).replace(/(?<=\p{L})-(?=\p{L})/gu, " ");
}

export function exaggerationFor(base: number, energy: number): number {
  const value = base + (energy - 0.5) * ENERGY_RANGE;
  return Math.round(Math.min(1, Math.max(0.25, value)) * 100) / 100;
}

export function pauseBefore(previous: Turn | undefined, turn: Turn): number {
  if (!previous) return 0;
  if (previous.scene !== turn.scene) return PAUSES.scene;
  return previous.speaker === turn.speaker ? PAUSES.sameSpeaker : PAUSES.reply;
}

export type VoiceFingerprint = { baseExaggeration: number; identity: string };

export function buildTimeline(
  turns: Turn[],
  speakers: Speaker[],
  voices: Record<string, VoiceFingerprint>
): Clip[] {
  const clips: Clip[] = [];
  for (const [turnIndex, turn] of turns.entries()) {
    const speaker = speakers.find(item => item.id === turn.speaker);
    if (!speaker) throw new Error(`The script has a turn by unknown speaker ${turn.speaker}.`);
    const voice = voices[speaker.voice];
    if (!voice) throw new Error(`No voice loaded for ${speaker.voice}.`);
    const exaggeration = exaggerationFor(voice.baseExaggeration, turn.energy);
    const pieces = splitForSpeech(turn.text);
    for (const [pieceIndex, piece] of pieces.entries()) {
      const spokenText = speakable(piece);
      if (!spokenText.trim()) continue;
      const pauseBeforeMs = pieceIndex === 0 ? pauseBefore(turns[turnIndex - 1], turn) : PAUSES.sameTurn;
      clips.push({
        index: clips.length,
        turn: turnIndex,
        scene: turn.scene,
        speaker: speaker.id,
        voice: speaker.voice,
        text: piece,
        spokenText,
        exaggeration,
        pauseBeforeMs: clips.length === 0 ? 0 : pauseBeforeMs,
        key: createHash("sha256")
          .update(JSON.stringify([voice.identity, exaggeration, spokenText]))
          .digest("hex")
          .slice(0, 16),
      });
    }
  }
  return clips;
}
