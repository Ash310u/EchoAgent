import fs from "node:fs";
import path from "node:path";
import { prepareTtsText } from "../tts-text.js";
import { concatChunks, probeAudio, type SynthesizedChunk } from "../audio.js";
import { cloneEngineFor } from "./engine.js";
import { profilePaths, resolveActiveVoice, type VoiceSettings } from "./profile.js";

/**
 * Speak any text in a cloned voice: the Studio's "Try your voice" box.
 *
 * The engine is most reliable on sentence-sized input, so longer text is
 * split into pieces of up to ~250 characters at sentence boundaries (then at
 * commas, then at spaces), spoken one by one, and joined with short pauses.
 * Speech text goes through pronunciation rules (versions, acronyms, units).
 */

export const MAX_SPEAK_CHARS = 5000;
const PIECE_CHARS = 250;
const PAUSE_MS = 180;

function splitLong(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "));
    const at = cut > max * 0.4 ? cut + 1 : window.lastIndexOf(" ");
    const index = at > 0 ? at : max;
    out.push(rest.slice(0, index).trim());
    rest = rest.slice(index).trim();
  }
  if (rest) out.push(rest);
  return out;
}

