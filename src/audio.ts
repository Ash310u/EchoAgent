import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * Audio helpers: measure a file with ffprobe and join several WAVs with
 * short silences in between (ffmpeg). Used to stitch the pieces of a long
 * "speak this text" request into one file.
 */

const execFileAsync = promisify(execFile);

export type AudioMeasurement = {
  file: string;
  durationMs: number;
  sampleRate: number;
  channels: number;
};

export type AudioChunk = {
  index: number;
  segmentId: string;
  file: string;
  text: string;
  durationMs: number;
  sampleRate: number;
  channels: number;
  startMs: number;
  endMs: number;
};

export type SynthesizedChunk = AudioChunk & {
  /** True when the model reported real phoneme timings. */
  hasPhonemeTimings: boolean;
};

/** Anything with an optional pause after it (e.g. a sentence). */
export type PausedSegment = { pauseAfterMs?: number };

export class AudioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AudioError";
  }
}

type RunOptions = {
  input?: string;
  timeout?: number;
  maxBuffer?: number;
};

/** `execFile` with an explicit signature; the promisified overloads are ambiguous. */
function run(
  command: string,
  args: string[],
  options: RunOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        encoding: "utf8",
        maxBuffer: options.maxBuffer ?? 20 * 1024 * 1024,
        timeout: options.timeout,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              `${command} exited with code ${(error as NodeJS.ErrnoException & { code?: number | string }).code ?? "?"}: ${String(stderr || error.message).slice(0, 800)}`
            )
          );
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
  });
}

export async function probeAudio(file: string): Promise<AudioMeasurement> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=sample_rate,channels,codec_name",
    "-show_entries", "format=duration",
    "-of", "json",
    file,
  ]);
  const info = JSON.parse(stdout) as {
    streams?: { sample_rate?: string; channels?: number; codec_name?: string }[];
    format?: { duration?: string };
  };
  const stream = info.streams?.[0];
  if (!stream?.sample_rate) {
    throw new AudioError(`ffprobe could not read an audio stream from ${file}`);
  }
  return {
    file,
    durationMs: Math.round(Number(info.format?.duration ?? 0) * 1000),
    sampleRate: Number(stream.sample_rate),
    channels: stream.channels ?? 1,
  };
}

/** Minimal silence, used to join chunks without a hard click. */
async function silenceWav(ms: number, sampleRate: number, target: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-y",
      "-f", "lavfi",
      "-i", `anullsrc=r=${sampleRate}:cl=mono`,
      "-t", String(ms / 1000),
      "-c:a", "pcm_s16le",
      target,
    ], { windowsHide: true });
    child.on("error", reject);
    child.on("close", code => (code === 0 ? resolve() : reject(new Error(`ffmpeg silence exit ${code}`))));
  });
}

/**
 * The inter-chunk pause schedule used by `concatChunks`. `schedule[i]` is the
 * silence inserted *before* chunk `i`:
 * the previous segment's `pauseAfterMs` when it declared one, the configured
 * fallback otherwise, and nothing before the first chunk.
 */
export function pauseSchedule(
  chunkCount: number,
  segments: PausedSegment[] | undefined,
  fallbackMs: number
): number[] {
  const schedule: number[] = [0];
  for (let index = 1; index < chunkCount; index += 1) {
    schedule.push(segments?.[index - 1]?.pauseAfterMs ?? fallbackMs);
  }
  return schedule;
}

/**
 * Concatenate measured chunks with the intentional per-segment pauses.
 * `segments` supplies the phrase-level schedule; without it the fallback
 * pause applies between every pair. No silence is appended after the last
 * chunk. Returns the merged file plus its measured properties.
 */
export async function concatChunks(
  chunks: SynthesizedChunk[],
  outputWav: string,
  pauseMs: number = 120,
  segments?: PausedSegment[]
): Promise<AudioMeasurement> {
  if (chunks.length === 0) throw new AudioError("No audio chunks were produced.");
  if (chunks.length === 1) {
    await fs.copyFile(chunks[0].file, outputWav);
    return probeAudio(outputWav);
  }

