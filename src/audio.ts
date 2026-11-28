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

