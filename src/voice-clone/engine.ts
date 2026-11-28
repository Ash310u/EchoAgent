import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveVoicePython } from "../python.js";
import type { VoiceSettings } from "./profile.js";

/**
 * Client for the long-lived synthesis worker (`voice_clone.py serve`).
 *
 * The cloning model takes 10+ seconds to load, so unlike Kokoro (one process
 * per chunk) the worker is started once and kept for the whole run. Requests
 * are one JSON line on stdin; replies are `@@voice {json}` lines on stdout.
 *
 * The child is unref'd while idle so it never keeps a finished pipeline
 * alive, and it is killed when the parent exits.
 */

export const PROTOCOL_PREFIX = "@@voice ";

export function toolboxScript(root = process.cwd()): string {
  return path.join(root, "tools", "python", "voice_clone.py");
}

/** Parse one stdout line; anything that is not a protocol line is ignored. */
export function parseProtocolLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(PROTOCOL_PREFIX)) return null;
  try {
    const value = JSON.parse(trimmed.slice(PROTOCOL_PREFIX.length));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Split a stream into complete lines, keeping the unfinished tail buffered. */
export function lineSplitter(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = "";
  return chunk => {
    buffer += chunk.toString();
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      onLine(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  };
}

export type SynthesisResult = { durationSec: number; attempts: number; generateSec: number };

type Pending = {
  resolve: (result: SynthesisResult) => void;
  reject: (error: Error) => void;
};

export class VoiceEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceEngineError";
  }
}

/** First start downloads ~3 GB of weights, so the ready timeout is generous. */
const READY_TIMEOUT_MS = Number(process.env.VOICE_READY_TIMEOUT_MS ?? 20 * 60_000);
const REQUEST_TIMEOUT_MS = Number(process.env.VOICE_REQUEST_TIMEOUT_MS ?? 5 * 60_000);

export class CloneVoiceEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<{ device: string }> | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private stderrTail: string[] = [];
  private configFile: string | null = null;
  device = "unknown";

