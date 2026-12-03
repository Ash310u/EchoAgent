import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { concatChunks, probeAudio, type SynthesizedChunk } from "../audio.js";
import type { Clip } from "./timeline.js";

/**
 * Joins the clips into the episode: every speaker at the same loudness,
 * louder or softer lines where the energy rises or falls, clips one after another with the planned pauses, peaks limited, then WAV
 * and MP3 exports.
 */

/** Loudness of spoken podcasts, in LUFS. */
export const TARGET_LUFS = -16;
/** Highest peak, as a linear level (-1.5 dB). */
const PEAK_LIMIT = 0.84;
const MAX_GAIN_DB = 15;

function ffmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", ["-hide_banner", "-nostdin", ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`ffmpeg failed: ${String(stderr).slice(-600)}`));
      else resolve(String(stderr));
    });
  });
}

/** Integrated loudness (LUFS) of one file. */
export async function measureLoudness(file: string): Promise<number> {
  const log = await ffmpeg(["-i", file, "-af", "ebur128=framelog=quiet", "-f", "null", "-"]);
  const match = log.match(/Integrated loudness:\s*I:\s*(-?[\d.]+|-inf)\s*LUFS/);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) ? value : -70;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * One gain per speaker, from the median loudness of their clips. A single
 * gain keeps the natural rise and fall of each voice; levelling every clip
 * on its own would flatten it.
 */
export function speakerGains(levels: { speaker: string; lufs: number }[], target = TARGET_LUFS): Record<string, number> {
  const bySpeaker = new Map<string, number[]>();
  for (const { speaker, lufs } of levels) {
    // Near-silent clips would pull the median down.
    if (lufs > -60) bySpeaker.set(speaker, [...(bySpeaker.get(speaker) ?? []), lufs]);
  }
  return Object.fromEntries(
    [...bySpeaker].map(([speaker, values]) => {
      const gain = target - median(values);
      return [speaker, Math.round(Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, gain)) * 10) / 10];
    })
  );
}

export type PlacedClip = Clip & { file: string; startMs: number; endMs: number };

export type MixResult = { wav: string; mp3: string; durationMs: number; gains: Record<string, number>; placed: PlacedClip[] };

export async function mixEpisode(options: {
  clips: Clip[];
  files: string[];
  outDir: string;
  workDir: string;
  title: string;
  log?: (message: string) => void;
}): Promise<MixResult> {
  const { clips, files, outDir, workDir } = options;
  const log = options.log ?? (() => {});
  const leveledDir = path.join(workDir, "leveled");
  fs.rmSync(leveledDir, { recursive: true, force: true });
  fs.mkdirSync(leveledDir, { recursive: true });

  log("Matching the loudness of the speakers");
  const levels = [];
  for (const [index, clip] of clips.entries()) levels.push({ speaker: clip.speaker, lufs: await measureLoudness(files[index]) });
  const gains = speakerGains(levels);
  log(`  gain per speaker: ${Object.entries(gains).map(([speaker, gain]) => `${speaker} ${gain > 0 ? "+" : ""}${gain} dB`).join(", ")}`);

  const chunks: SynthesizedChunk[] = [];
  const placed: PlacedClip[] = [];
  let cursor = 0;
  for (const [index, clip] of clips.entries()) {
    const leveled = path.join(leveledDir, `${String(index).padStart(4, "0")}.wav`);
    // One gain per speaker evens out the voices; the clip's own gain then
    // puts back the highs and lows of the conversation.
    const volume = Math.round(((gains[clip.speaker] ?? 0) + (clip.gainDb ?? 0)) * 10) / 10;
    await ffmpeg(["-y", "-i", files[index], "-af", `volume=${volume}dB`, "-c:a", "pcm_s16le", leveled]);
    const measured = await probeAudio(leveled);
    cursor += index === 0 ? 0 : clip.pauseBeforeMs;
    placed.push({ ...clip, file: files[index], startMs: cursor, endMs: cursor + measured.durationMs });
    cursor += measured.durationMs;
    chunks.push({
      index,
      segmentId: `clip-${index + 1}`,
      file: leveled,
      text: clip.text,
      durationMs: measured.durationMs,
      sampleRate: measured.sampleRate,
      channels: measured.channels,
      startMs: 0,
      endMs: measured.durationMs,
      hasPhonemeTimings: false,
    });
  }

  log(`Joining ${clips.length} clips`);
  const joined = path.join(workDir, "joined.wav");
  // concatChunks puts each segment's pause after it; ours are stored before.
  const pauses = clips.map((_, index) => ({ pauseAfterMs: clips[index + 1]?.pauseBeforeMs ?? 0 }));
  await concatChunks(chunks, joined, 0, pauses);

  fs.mkdirSync(outDir, { recursive: true });
  const wav = path.join(outDir, "podcast.wav");
  const mp3 = path.join(outDir, "podcast.mp3");
  await ffmpeg(["-y", "-i", joined, "-af", `alimiter=limit=${PEAK_LIMIT}:level=false`, "-c:a", "pcm_s16le", wav]);
  await ffmpeg([
    "-y", "-i", wav, "-c:a", "libmp3lame", "-q:a", "2",
    "-metadata", `title=${options.title}`, "-metadata", "comment=AI-generated conversation", mp3,
  ]);
  fs.rmSync(leveledDir, { recursive: true, force: true });
  fs.rmSync(joined, { force: true });
  const { durationMs } = await probeAudio(wav);
  return { wav, mp3, durationMs, gains, placed };
}
