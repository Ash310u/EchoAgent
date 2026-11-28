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

  constructor(
    readonly profileName: string,
    private readonly conds: string,
    private readonly settings: VoiceSettings,
    private readonly root = process.cwd(),
    /** Test seam: run this command instead of the Python worker. */
    private readonly command?: { command: string; args: string[] }
  ) {}

  start(): Promise<{ device: string }> {
    if (this.ready) return this.ready;
    const python = this.command ? null : resolveVoicePython(this.root);
    this.configFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "voice-engine-")),
      "serve.json"
    );
    fs.writeFileSync(this.configFile, JSON.stringify({ conds: this.conds, settings: this.settings }), "utf8");

    const child = spawn(
      this.command?.command ?? python!.command,
      this.command
        ? [...this.command.args, this.configFile]
        : [...python!.baseArgs, toolboxScript(this.root), "serve", "--config", this.configFile],
      { windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: "1" } }
    );
    this.child = child;
    const killOnExit = () => child.kill();
    process.once("exit", killOnExit);

    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new VoiceEngineError(`Voice engine did not start within ${READY_TIMEOUT_MS / 1000}s.${this.tail()}`));
        child.kill();
      }, READY_TIMEOUT_MS);

