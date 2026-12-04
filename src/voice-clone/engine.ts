import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveVoicePython } from "../python.js";
import type { VoiceSettings } from "./profile.js";
import { appDir } from "../app-dir.js";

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
  return path.join(appDir(root), "tools", "python", "voice_clone.py");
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

/**
 * One voice the worker can speak with. `conds: null` is the engine's own
 * voice. Turbo conditions on `reference` (a recording) instead of `conds`.
 */
export type EngineVoice = { conds: string | null; reference?: string; settings: VoiceSettings };

/**
 * "standard" is the cloning model the Studio uses. "turbo" is faster, follows
 * tags such as [laugh], [chuckle] and [sigh] in the text, but has no
 * exaggeration control.
 */
export type EngineModel = "standard" | "turbo";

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
    private readonly command?: { command: string; args: string[] },
    /**
     * Several named voices in one worker, chosen per request. The model is
     * loaded once, so more voices cost no extra GPU memory.
     */
    private readonly voices?: Record<string, EngineVoice>,
    private readonly model: EngineModel = "standard"
  ) {}

  start(): Promise<{ device: string }> {
    if (this.ready) return this.ready;
    const python = this.command ? null : resolveVoicePython(this.root);
    this.configFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "voice-engine-")),
      "serve.json"
    );
    const config = this.voices
      ? { voices: this.voices, model: this.model }
      : { conds: this.conds, settings: this.settings, model: this.model };
    fs.writeFileSync(this.configFile, JSON.stringify(config), "utf8");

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

      child.stdout.on(
        "data",
        lineSplitter(line => {
          const message = parseProtocolLine(line);
          if (!message) return;
          if ("ready" in message) {
            clearTimeout(timer);
            if (message.ready === true) {
              this.device = String(message.device ?? "unknown");
              this.idle();
              resolve({ device: this.device });
            } else {
              reject(new VoiceEngineError(`Voice engine failed to load: ${String(message.error)}${this.tail()}`));
            }
            return;
          }
          const id = Number(message.id);
          const waiter = this.pending.get(id);
          if (!waiter) return;
          this.pending.delete(id);
          if (message.ok === true) {
            waiter.resolve({
              durationSec: Number(message.durationSec ?? 0),
              attempts: Number(message.attempts ?? 1),
              generateSec: Number(message.generateSec ?? 0),
            });
          } else {
            waiter.reject(new VoiceEngineError(String(message.error ?? "synthesis failed")));
          }
          if (this.pending.size === 0) this.idle();
        })
      );
      child.stderr.on(
        "data",
        lineSplitter(line => {
          if (!line.trim()) return;
          this.stderrTail.push(line);
          if (this.stderrTail.length > 30) this.stderrTail.shift();
        })
      );
      child.on("error", error => {
        clearTimeout(timer);
        reject(new VoiceEngineError(`Could not start the voice engine: ${error.message}`));
      });
      child.on("exit", code => {
        clearTimeout(timer);
        process.removeListener("exit", killOnExit);
        const error = new VoiceEngineError(`Voice engine exited (code ${code}).${this.tail()}`);
        reject(error);
        for (const waiter of this.pending.values()) waiter.reject(error);
        this.pending.clear();
        this.child = null;
        this.ready = null;
        if (this.configFile) fs.rmSync(path.dirname(this.configFile), { recursive: true, force: true });
      });
    });
    // Keep the process alive while the model loads.
    this.busy();
    return this.ready;
  }

  async synthesize(
    text: string,
    outputWav: string,
    seed?: number,
    /** Delivery overrides for this request only; no model reload. */
    settings?: Partial<VoiceSettings>,
    /** Which of the worker's voices speaks; the first one by default. */
    voice?: string
  ): Promise<SynthesisResult> {
    await this.start();
    const child = this.child;
    if (!child) throw new VoiceEngineError("Voice engine is not running.");
    const id = this.nextId++;
    fs.mkdirSync(path.dirname(outputWav), { recursive: true });
    this.busy();
    return new Promise<SynthesisResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new VoiceEngineError(`Voice engine timed out on one sentence.${this.tail()}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(
        `${JSON.stringify({
          id,
          text,
          output: outputWav,
          ...(seed === undefined ? {} : { seed }),
          ...(settings ? { settings } : {}),
          ...(voice ? { voice } : {}),
        })}\n`
      );
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    // While idle the worker is unref'd so it never holds a finished process
    // open. Waiting for it to exit must hold the process open, or Node sees
    // nothing left to do and quits mid-await, silently, with exit code 0.
    this.busy();
    await new Promise<void>(resolve => {
      child.once("exit", () => resolve());
      child.stdin.end(`${JSON.stringify({ shutdown: true })}\n`);
      setTimeout(() => child.kill(), 5000).unref();
    });
  }

  private busy(): void {
    const child = this.child;
    if (!child) return;
    child.ref();
    (child.stdout as unknown as { ref?: () => void }).ref?.();
  }

  private idle(): void {
    const child = this.child;
    if (!child) return;
    child.unref();
    (child.stdout as unknown as { unref?: () => void }).unref?.();
    (child.stderr as unknown as { unref?: () => void }).unref?.();
    (child.stdin as unknown as { unref?: () => void }).unref?.();
  }

  private tail(): string {
    return this.stderrTail.length ? `\n--- engine log ---\n${this.stderrTail.slice(-12).join("\n")}` : "";
  }
}

const engines = new Map<string, CloneVoiceEngine>();

/** One engine per profile per process. */
export function cloneEngineFor(
  name: string,
  conds: string,
  settings: VoiceSettings,
  root = process.cwd()
): CloneVoiceEngine {
  const key = `${name}:${JSON.stringify(settings)}`;
  let engine = engines.get(key);
  if (!engine) {
    engine = new CloneVoiceEngine(name, conds, settings, root);
    engines.set(key, engine);
  }
  return engine;
}

/** Stop every engine of one profile, e.g. before rebuilding its conditioning. */
export async function closeCloneEngine(name: string): Promise<void> {
  const matching = [...engines.entries()].filter(([, engine]) => engine.profileName === name);
  for (const [key] of matching) engines.delete(key);
  await Promise.all(matching.map(([, engine]) => engine.close()));
}

export async function closeCloneEngines(): Promise<void> {
  await Promise.all([...engines.values()].map(engine => engine.close()));
  engines.clear();
}
