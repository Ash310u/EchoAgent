import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveVoicePython } from "../python.js";
import {
  assessReadiness,
  evaluateClips,
  gradeSimilarity,
  selectEmbeddingClips,
  selectReferenceClips,
  type AnalyzedClip,
  type EvaluatedClip,
  type Readiness,
} from "./analysis.js";
import { lineSplitter, parseProtocolLine, toolboxScript } from "./engine.js";
import {
  ENGINE_ID,
  MANIFEST_SCHEMA,
  listRecordings,
  profilePaths,
  readManifest,
  readSettings,
  writeManifest,
  type SelftestSample,
  type VoiceManifest,
} from "./profile.js";
import { lineIdFromFilename, loadReadingScript, type ScriptLine } from "./reading-script.js";
import { renderReport } from "./report.js";

/**
 * `npm run voice:clone -- build <name>` (and `status <name>`, which stops
 * after the analysis):
 *
 *   1. convert every recording in raw/ to 24 kHz mono WAV (ffmpeg);
 *   2. transcribe, cut into line-sized clips and measure them (Python);
 *   3. match clips to script lines, gate quality, assess readiness (TS);
 *   4. stop with concrete advice when the recordings are not enough;
 *   5. assemble the reference voice from the best clips (ffmpeg);
 *   6. build the conditioning + averaged speaker embedding, then synthesize
 *      self-test sentences and score their similarity (Python);
 *   7. write voice.json and report.html.
 */

export type BuildLog = (message: string) => void;

export const SELFTEST_SENTENCES = [
  "This open source tool turns a messy folder of notes into a searchable knowledge base, and it's completely free.",
  "Version three point two just landed, and it runs twice as fast on a regular laptop.",
  "Go give the project a star, and I'll see you in the next one.",
];

export class BuildBlockedError extends Error {
  constructor(readonly readiness: Readiness, readonly reportPath: string) {
    super("The recordings are not ready to build a voice profile yet.");
    this.name = "BuildBlockedError";
  }
}

function run(
  command: string,
  args: string[],
  options: { onStdoutLine?: (line: string) => void; onStderrLine?: (line: string) => void } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    const tail: string[] = [];
    child.stdout.on("data", lineSplitter(line => options.onStdoutLine?.(line)));
    child.stderr.on(
      "data",
      lineSplitter(line => {
        tail.push(line);
        if (tail.length > 25) tail.shift();
        options.onStderrLine?.(line);
      })
    );
    child.on("error", reject);
    child.on("exit", code =>
      code === 0
        ? resolve()
        : reject(new Error(`${path.basename(command)} exited with code ${code}\n${tail.join("\n")}`))
    );
  });
}

