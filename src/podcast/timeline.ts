import { createHash } from "node:crypto";
import { prepareTtsText } from "../tts-text.js";
import { splitForSpeech } from "../voice-clone/speak.js";
import type { EngineModel } from "../voice-clone/engine.js";
import { startsWithLaugh, stripTags } from "./tags.js";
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
  /** Delivery strength for the standard engine (its "exaggeration"). */
  exaggeration: number;
  /** Sampling temperature for Turbo, which has no exaggeration; varies with energy. */
  temperature?: number;
  /** Volume change for the line's energy, applied after the speakers are levelled. */
  gainDb: number;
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

/**
 * How the conversation's rhythm follows its energy: a laugh lands right on
 * the joke, excited back and forth comes quickly, a calm line gets a beat
 * of silence first.
 */
export const DYNAMIC_PAUSES = { laugh: 90, banter: 200, thoughtful: 520 } as const;

/** How far turn energy (0.3 to 0.8) moves the voice from its normal delivery. */
const ENERGY_RANGE = 0.6;
/** Decibels per unit of energy away from 0.5: 0.2 is -3 dB, 0.9 is +4 dB, capped at ±3. */
const ENERGY_DB = 10;
const MAX_ENERGY_DB = 3;
/** Turbo's temperature at normal energy, and how far energy moves it. */
const TURBO_TEMPERATURE = 0.8;
const TEMPERATURE_RANGE = 0.4;

/**
 * Last fixes before the engine. A hyphen between words makes it slur them
 * ("retrieval-augmented" came out as "retrieval of minted"), so it becomes a
 * space; spelled acronyms keep their hyphen-free form. Sound tags such as
 * [laugh] only mean something to Turbo; the standard engine would read them.
 */
export function speakable(text: string, model: EngineModel = "standard"): string {
  const prepared = prepareTtsText(text).replace(/(?<=\p{L})-(?=\p{L})/gu, " ");
  return model === "turbo" ? prepared : stripTags(prepared);
}

export function exaggerationFor(base: number, energy: number): number {
  const value = base + (energy - 0.5) * ENERGY_RANGE;
  return Math.round(Math.min(1, Math.max(0.25, value)) * 100) / 100;
}

export function gainFor(energy: number): number {
  const value = (energy - 0.5) * ENERGY_DB;
  return Math.round(Math.min(MAX_ENERGY_DB, Math.max(-MAX_ENERGY_DB, value)) * 10) / 10;
}

export function temperatureFor(energy: number): number {
  return Math.round((TURBO_TEMPERATURE + (energy - 0.5) * TEMPERATURE_RANGE) * 100) / 100;
}

export function pauseBefore(previous: Turn | undefined, turn: Turn): number {
  if (!previous) return 0;
  if (previous.scene !== turn.scene) return PAUSES.scene;
  if (previous.speaker === turn.speaker) return PAUSES.sameSpeaker;
  if (startsWithLaugh(turn.text)) return DYNAMIC_PAUSES.laugh;
  if (previous.energy >= 0.65 && turn.energy >= 0.65) return DYNAMIC_PAUSES.banter;
  if (turn.energy <= 0.35) return DYNAMIC_PAUSES.thoughtful;
  return PAUSES.reply;
}

/** A piece that is only a tag ("[chuckle]" after a full stop) joins its neighbour. */
function attachLoneTags(pieces: string[]): string[] {
  const out: string[] = [];
  let carry = "";
  for (const piece of pieces) {
    if (!/[\p{L}\p{N}]/u.test(stripTags(piece))) {
      if (out.length) out[out.length - 1] = `${out[out.length - 1]} ${piece}`;
      else carry = `${carry} ${piece}`.trim();
      continue;
    }
    out.push(carry ? `${carry} ${piece}` : piece);
    carry = "";
  }
  return out;
}

export type VoiceFingerprint = { baseExaggeration: number; identity: string };

export function buildTimeline(
  turns: Turn[],
  speakers: Speaker[],
  voices: Record<string, VoiceFingerprint>,
  model: EngineModel = "standard"
): Clip[] {
  const clips: Clip[] = [];
  for (const [turnIndex, turn] of turns.entries()) {
    const speaker = speakers.find(item => item.id === turn.speaker);
    if (!speaker) throw new Error(`The script has a turn by unknown speaker ${turn.speaker}.`);
    const voice = voices[speaker.voice];
    if (!voice) throw new Error(`No voice loaded for ${speaker.voice}.`);
    const exaggeration = exaggerationFor(voice.baseExaggeration, turn.energy);
    const temperature = model === "turbo" ? temperatureFor(turn.energy) : undefined;
    const pieces = attachLoneTags(splitForSpeech(turn.text));
    for (const [pieceIndex, piece] of pieces.entries()) {
      const spokenText = speakable(piece, model);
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
        ...(temperature === undefined ? {} : { temperature }),
        gainDb: gainFor(turn.energy),
        pauseBeforeMs: clips.length === 0 ? 0 : pauseBeforeMs,
        // Turbo ignores exaggeration, so its clips depend on the temperature instead.
        key: createHash("sha256")
          .update(JSON.stringify([voice.identity, temperature ?? exaggeration, spokenText]))
          .digest("hex")
          .slice(0, 16),
      });
    }
  }
  return clips;
}
