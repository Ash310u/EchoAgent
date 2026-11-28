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

function safeStem(file: string, index: number): string {
  const stem = path.basename(file, path.extname(file)).replace(/[^a-z0-9_-]+/gi, "_").slice(0, 40);
  return `${String(index + 1).padStart(3, "0")}-${stem || "take"}`;
}

async function convertRecordings(
  recordings: string[],
  convertedDir: string,
  log: BuildLog
): Promise<{ id: string; source: string; converted: string; expectedLineId: string | null }[]> {
  fs.rmSync(convertedDir, { recursive: true, force: true });
  fs.mkdirSync(convertedDir, { recursive: true });
  const items = [];
  for (const [index, source] of recordings.entries()) {
    const id = safeStem(source, index);
    const converted = path.join(convertedDir, `${id}.wav`);
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", source,
      "-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
      converted,
    ]);
    items.push({ id, source, converted, expectedLineId: lineIdFromFilename(source) });
  }
  log(`  converted ${items.length} recording(s) to 24 kHz mono`);
  return items;
}

const echoEngineLog = (log: BuildLog) => (line: string) => {
  const match = /^\[voice\] (.*)$/.exec(line.trim());
  if (match) log(`  ${match[1]}`);
};

export type AnalysisResult = {
  lines: ScriptLine[];
  clips: EvaluatedClip[];
  readiness: Readiness;
  files: number;
};

export async function analyzeRecordings(
  name: string,
  log: BuildLog,
  root = process.cwd()
): Promise<AnalysisResult> {
  const paths = profilePaths(name, root);
  const recordings = listRecordings(name, root);
  if (recordings.length === 0) {
    throw new Error(
      `No recordings found in ${paths.raw}\n` +
        `Record with:  npm run voice:clone -- record ${name}\n` +
        "or copy your own audio files (wav, mp3, m4a, webm, …) into that folder."
    );
  }
  const python = resolveVoicePython(root);
  const lines = loadReadingScript();

  log(`Step 1/4: converting ${recordings.length} recording(s)…`);
  const items = await convertRecordings(recordings, paths.converted, log);
  fs.mkdirSync(paths.work, { recursive: true });
  const inputsFile = path.join(paths.work, "analyze-inputs.json");
  fs.writeFileSync(inputsFile, JSON.stringify(items, null, 2), "utf8");

  log("Step 2/4: transcribing and measuring (first run downloads the recogniser)…");
  fs.rmSync(paths.clips, { recursive: true, force: true });
  const raw: AnalyzedClip[] = [];
  await run(
    python.command,
    [
      ...python.baseArgs, toolboxScript(root), "analyze",
      "--inputs", inputsFile,
      "--clips-dir", paths.clips,
      "--whisper-model", process.env.VOICE_WHISPER_MODEL ?? "small.en",
    ],
    {
      onStdoutLine: line => {
        const message = parseProtocolLine(line);
        if (message && "clip" in message) raw.push(message.clip as AnalyzedClip);
      },
      onStderrLine: echoEngineLog(log),
    }
  );

  const clips = evaluateClips(raw, lines);
  const readiness = assessReadiness(clips, lines);
  fs.writeFileSync(
    path.join(paths.work, "analysis.json"),
    `${JSON.stringify({ readiness, clips }, null, 2)}\n`,
    "utf8"
  );
  log(
    `  ${clips.length} clip(s): ${clips.filter(clip => clip.verdict.usable).length} usable, ` +
      `${(readiness.usableSec / 60).toFixed(1)} min clean speech`
  );
  return { lines, clips, readiness, files: recordings.length };
}

async function assembleReference(
  references: EvaluatedClip[],
  referenceDir: string,
  output: string
): Promise<number> {
  fs.rmSync(referenceDir, { recursive: true, force: true });
  fs.mkdirSync(referenceDir, { recursive: true });
  const copies = references.map((clip, index) => {
    const target = path.join(referenceDir, `ref-${String(index + 1).padStart(2, "0")}.wav`);
    fs.copyFileSync(clip.clipFile, target);
    return target;
  });
  // Short gaps between clips, light high-pass for rumble, one loudness level.
  const inputs = copies.flatMap(file => ["-i", file]);
  const pads = copies.map((_file, index) => `[${index}:a]apad=pad_dur=0.3[a${index}]`).join(";");
  const chain = copies.map((_file, index) => `[a${index}]`).join("");
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    ...inputs,
    "-filter_complex",
    `${pads};${chain}concat=n=${copies.length}:v=0:a=1,highpass=f=60,loudnorm=I=-20:TP=-2:LRA=11[out]`,
    "-map", "[out]", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
    output,
  ]);
  return references.reduce((sum, clip) => sum + clip.durationSec, 0);
}

export async function buildProfile(
  name: string,
  log: BuildLog,
  root = process.cwd()
): Promise<VoiceManifest> {
  const paths = profilePaths(name, root);
  const analysis = await analyzeRecordings(name, log, root);
  const { clips, readiness } = analysis;

  if (!readiness.buildable) {
    fs.mkdirSync(paths.profile, { recursive: true });
    fs.writeFileSync(paths.report, renderReport({ name, clips, readiness, manifest: null }), "utf8");
    throw new BuildBlockedError(readiness, paths.report);
  }

  log("Step 3/4: assembling the reference voice…");
  const references = selectReferenceClips(clips);
  const embedding = selectEmbeddingClips(clips);
  const referenceWav = path.join(paths.profile, "reference.wav");
  fs.mkdirSync(paths.profile, { recursive: true });
  const referenceSec = await assembleReference(references, paths.reference, referenceWav);
  log(`  reference: ${references.length} clip(s), ${referenceSec.toFixed(1)}s; embedding: ${embedding.length} clip(s)`);

  log("Step 4/4: building the voice profile and self-testing it (first run downloads ~3 GB)…");
  const settings = readSettings(name, root);
  const python = resolveVoicePython(root);
  const configFile = path.join(paths.work, "profile-config.json");
  fs.writeFileSync(
    configFile,
    JSON.stringify(
      {
        reference: referenceWav,
        embeddingClips: embedding.map(clip => clip.clipFile),
        settings,
        condsOut: paths.conds,
        speakerOut: paths.speaker,
        selftestDir: paths.selftest,
        selftestSentences: SELFTEST_SENTENCES,
      },
      null,
      2
    ),
    "utf8"
  );
  type ProfileResult = {
    device: string;
    embeddingClips: number;
    recordingConsistency: number;
    samples: SelftestSample[];
  };
  const results: ProfileResult[] = [];
  await run(python.command, [...python.baseArgs, toolboxScript(root), "profile", "--config", configFile], {
    onStdoutLine: line => {
      const message = parseProtocolLine(line);
      if (message && message.done === true) results.push(message as unknown as ProfileResult);
    },
    onStderrLine: echoEngineLog(log),
  });
  const done = results[0];
  if (!done) throw new Error("The voice engine finished without reporting a result.");

  const similarity =
    done.samples.reduce((sum, sample) => sum + sample.similarity, 0) / Math.max(1, done.samples.length);
  const previous = readManifest(name, root);
  const now = new Date().toISOString();
  const manifest: VoiceManifest = {
    schema: MANIFEST_SCHEMA,
    name,
    engine: ENGINE_ID,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    device: done.device,
    settings,
    recordings: {
      files: analysis.files,
      clips: clips.length,
      usableClips: clips.filter(clip => clip.verdict.usable).length,
    },
    readiness,
    reference: {
      clips: references.map(clip => clip.id),
      durationSec: Math.round(referenceSec * 10) / 10,
    },
    embedding: { clips: done.embeddingClips, recordingConsistency: done.recordingConsistency },
    selftest: {
      similarity: Math.round(similarity * 1000) / 1000,
      grade: gradeSimilarity(similarity),
      samples: done.samples,
    },
  };
  writeManifest(manifest, root);
  fs.writeFileSync(paths.report, renderReport({ name, clips, readiness, manifest }), "utf8");
  return manifest;
}
