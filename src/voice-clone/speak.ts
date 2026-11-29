import fs from "node:fs";
import path from "node:path";
import { prepareTtsText } from "../tts-text.js";
import { concatChunks, polishSpeech, probeAudio, type SynthesizedChunk } from "../audio.js";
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

/** Split text into speakable pieces, keeping sentences whole where possible. */
export function splitForSpeech(text: string, max = PIECE_CHARS): string[] {
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=\S)/)
    .flatMap(sentence => splitLong(sentence.trim(), max))
    .filter(Boolean);
  const pieces: string[] = [];
  for (const sentence of sentences) {
    const last = pieces[pieces.length - 1];
    if (last && last.length + 1 + sentence.length <= max) pieces[pieces.length - 1] = `${last} ${sentence}`;
    else pieces.push(sentence);
  }
  return pieces;
}

export type SpeakResult = { file: string; durationSec: number; generateSec: number; pieces: number };

export async function speakText(
  name: string,
  text: string,
  overrides: Partial<VoiceSettings> = {},
  root = process.cwd()
): Promise<SpeakResult> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Type something to say first.");
  if (trimmed.length > MAX_SPEAK_CHARS) {
    throw new Error(`That is ${trimmed.length} characters; the limit is ${MAX_SPEAK_CHARS} per request.`);
  }
  const voice = resolveActiveVoice(root, { ...process.env, SHOWCASE_VOICE: name });
  if (voice.engine !== "clone") throw new Error(`"${name}" is not a voice profile.`);

  const paths = profilePaths(name, root);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const workDir = path.join(paths.tests, `.parts-${stamp}`);
  const output = path.join(paths.tests, `studio-${stamp}.wav`);
  fs.mkdirSync(workDir, { recursive: true });

  // One worker per profile, started with the build's settings; the sliders
  // travel with each request instead of restarting it.
  const engine = cloneEngineFor(name, voice.conds, voice.manifest.settings, root);
  const settings = { ...voice.settings, ...overrides };
  const started = Date.now();
  try {
    const pieces = splitForSpeech(trimmed).map(piece => prepareTtsText(piece)).filter(piece => piece.trim());
    const chunks: SynthesizedChunk[] = [];
    for (const [index, piece] of pieces.entries()) {
      const file = path.join(workDir, `${String(index + 1).padStart(3, "0")}.wav`);
      await engine.synthesize(piece, file, settings.seed, settings);
      await polishSpeech(file);
      const measured = await probeAudio(file);
      chunks.push({
        index,
        segmentId: `piece-${index + 1}`,
        file,
        text: piece,
        durationMs: measured.durationMs,
        sampleRate: measured.sampleRate,
        channels: measured.channels,
        startMs: 0,
        endMs: measured.durationMs,
        hasPhonemeTimings: false,
      });
    }
    const merged = await concatChunks(chunks, output, PAUSE_MS);
    return {
      file: output,
      durationSec: Math.round(merged.durationMs / 100) / 10,
      generateSec: Math.round((Date.now() - started) / 100) / 10,
      pieces: chunks.length,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
