import fs from "node:fs";
import path from "node:path";
import { polishSpeech } from "../audio.js";
import { CloneVoiceEngine, type EngineModel } from "../voice-clone/engine.js";
import { DEFAULT_SETTINGS } from "../voice-clone/profile.js";
import type { Clip } from "./timeline.js";
import type { CastVoice } from "./voices.js";

/**
 * Speaks every clip, in order, with one engine worker that holds all voices.
 * A clip's audio is stored under its key, so a stopped run continues where it
 * ended and a changed line is the only one generated again.
 */

const TRIES = 3;

export type RenderOptions = {
  clips: Clip[];
  voices: Record<string, CastVoice>;
  dir: string;
  model?: EngineModel;
  root?: string;
  log?: (message: string) => void;
  /** Called after each clip with how many are finished. */
  progress?: (done: number, total: number) => void;
  /** Test seam: a different worker command. */
  command?: { command: string; args: string[] };
};

export function clipFile(dir: string, clip: Clip): string {
  return path.join(dir, `${clip.key}.wav`);
}

export async function renderClips(options: RenderOptions): Promise<string[]> {
  const { clips, voices, dir } = options;
  const log = options.log ?? (() => {});
  fs.mkdirSync(dir, { recursive: true });
  const files = clips.map(clip => clipFile(dir, clip));
  const missing = clips.filter((clip, index) => !fs.existsSync(files[index]));
  if (missing.length < clips.length) log(`${clips.length - missing.length} of ${clips.length} clips are already done`);
  options.progress?.(clips.length - missing.length, clips.length);
  if (missing.length === 0) return files;

  const engineVoices = Object.fromEntries(
    Object.entries(voices).map(([id, voice]) => [id, { conds: voice.conds, reference: voice.reference, settings: voice.settings }])
  );
  const model = options.model ?? "standard";
  const engine = new CloneVoiceEngine("podcast", "", DEFAULT_SETTINGS, options.root ?? process.cwd(), options.command, engineVoices, model);
  log(`Loading the voice engine (${model})…`);
  const { device } = await engine.start();
  log(`Voice engine ready on ${device}`);
  const started = Date.now();
  let spokenSec = 0;
  try {
    for (const [count, clip] of missing.entries()) {
      const target = clipFile(dir, clip);
      const temp = `${target.slice(0, -4)}.part.wav`;
      for (let attempt = 1; ; attempt += 1) {
        try {
          const settings = voices[clip.voice].settings;
          // A new seed on a retry gives the engine a fresh take.
          const delivery = clip.temperature === undefined ? { exaggeration: clip.exaggeration } : { temperature: clip.temperature };
          const result = await engine.synthesize(clip.spokenText, temp, settings.seed + (attempt - 1) * 7919, delivery, clip.voice);
          spokenSec += result.durationSec;
          break;
        } catch (error) {
          if (attempt >= TRIES) throw new Error(`Clip ${clip.index + 1} ("${clip.text.slice(0, 40)}…") failed: ${(error as Error).message}`);
          log(`  clip ${clip.index + 1}: ${(error as Error).message.split("\n")[0]}; trying again`);
        }
      }
      await polishSpeech(temp);
      fs.renameSync(temp, target);
      const done = clips.length - missing.length + count + 1;
      options.progress?.(done, clips.length);
      if ((count + 1) % 5 === 0 || count + 1 === missing.length) {
        const rate = spokenSec / ((Date.now() - started) / 1000);
        log(`Voiced ${done}/${clips.length} clips (${rate.toFixed(2)} seconds of speech per second)`);
      }
    }
  } finally {
    await engine.close();
  }
  return files;
}

/** Delete clips that the timeline no longer uses, e.g. after a line changed. */
export function pruneClips(dir: string, clips: Clip[]): number {
  if (!fs.existsSync(dir)) return 0;
  const keep = new Set(clips.map(clip => `${clip.key}.wav`));
  const stale = fs.readdirSync(dir).filter(file => file.endsWith(".wav") && !keep.has(file));
  for (const file of stale) fs.rmSync(path.join(dir, file), { force: true });
  return stale.length;
}
