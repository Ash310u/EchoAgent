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

/**
 * Clean up one cloned sentence: the engine reproduces the hiss of the room the
 * profile was recorded in, and that hiss switching on and off between
 * sentences sounds like noise at every join. A gentle rumble filter and
 * spectral denoise lower it without touching the voice; short fades make
 * sure the denoiser never leaves a hard edge. Best effort: if the filter
 * fails the original sentence is kept. `VOICE_POLISH=0` turns it off.
 */
export const SPEECH_POLISH_FILTER =
  "highpass=f=60,afftdn=nr=12:nf=-60:tn=1," +
  "afade=t=in:d=0.02,areverse,afade=t=in:d=0.08,areverse";

export async function polishSpeech(file: string): Promise<boolean> {
  if (process.env.VOICE_POLISH === "0") return false;
  const polished = file.replace(/\.wav$/i, "") + ".polished.wav";
  try {
    await run("ffmpeg", ["-y", "-i", file, "-af", SPEECH_POLISH_FILTER, "-c:a", "pcm_s16le", polished]);
    await fs.rename(polished, file);
    return true;
  } catch {
    await fs.rm(polished, { force: true });
    return false;
  }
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

  const sampleRate = chunks[0].sampleRate;
  if (chunks.some(chunk => chunk.sampleRate !== sampleRate)) {
    throw new AudioError("Kokoro returned chunks with mismatched sample rates.");
  }

  const schedule = pauseSchedule(chunks.length, segments, pauseMs);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "voice-join-"));
  const listFile = path.join(scratch, "concat.txt");
  try {
    const lines: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      const gap = schedule[index];
      if (index > 0 && gap > 0) {
        const gapFile = path.join(scratch, `gap-${index}.wav`);
        await silenceWav(gap, sampleRate, gapFile);
        lines.push(`file '${gapFile.replace(/\\/g, "/")}'`);
      }
      lines.push(`file '${chunk.file.replace(/\\/g, "/")}'`);
    }
    await fs.writeFile(listFile, `${lines.join("\n")}\n`, "utf8");
    await run("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", listFile,
      "-c:a", "pcm_s16le", outputWav,
    ]);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
  return probeAudio(outputWav);
}
