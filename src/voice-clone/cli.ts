import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadEnvFile } from "../load-env.js";
import { resolveVoicePython } from "../python.js";
import { READINESS } from "./analysis.js";
import { BuildBlockedError, analyzeRecordings, buildProfile } from "./build.js";
import { closeCloneEngines, cloneEngineFor } from "./engine.js";
import {
  DEFAULT_SETTINGS,
  listProfiles,
  profilePaths,
  readActiveProfileName,
  readManifest,
  resolveActiveVoice,
  setActiveProfile,
  validateProfileName,
} from "./profile.js";
import { defaultReadingScriptPath, loadReadingScript, summarizeScript } from "./reading-script.js";
import { openBrowser, startStudio } from "./studio.js";

/**
 * npm run voice:clone -- <command> [name] [...]
 *
 * The one entry point for the voice-cloning system. Run with no command (or
 * `help`) for the overview.
 */

const HELP = `Voice Studio: clone your voice and speak any text with it.

  npm run voice:setup                          install the cloning engine (once)
  npm run voice:clone -- check                 check ffmpeg, engine, GPU
  npm run voice:clone -- guide                 what to read, how long, how to record
  npm run voice:clone -- init <name>           create voices/<name>/
  npm run voice:studio                         ★ the Voice Studio web page: record, build, try, use
  npm run voice:clone -- record <name>         open the Studio on one profile
  npm run voice:clone -- status <name>         analyse recordings: how ready are they?
  npm run voice:clone -- build <name>          build the voice profile + self-test
  npm run voice:clone -- test <name> [text]    speak a sentence in the cloned voice
  npm run voice:clone -- use <name|none>       set the default voice (none clears it)
  npm run voice:clone -- list                  list profiles

Easiest: npm run voice:studio (everything with buttons). From the command line:
  init → record (or drop audio into voices/<name>/raw/) → build → test → use
Full guide: docs/voice-cloning.md`;

const say = (message = "") => console.log(message);

function rel(file: string): string {
  return path.relative(process.cwd(), file) || ".";
}

function guide(): void {
  const lines = loadReadingScript();
  const summary = summarizeScript(lines);
  const part = (name: string) => summary.find(entry => entry.part === name)!;
  const range = (name: string) => {
    const ids = lines.filter(line => line.part === name).map(line => line.id);
    return ids.length ? `${ids[0]}–${ids[ids.length - 1]}` : "";
  };
  const reading = (minutes: number) => `~${Math.max(1, Math.round(minutes * 1.25))} min reading`;
  say(`What to read: ${rel(defaultReadingScriptPath())}

  Consent  L000        ${part("consent").lines} line    ~5 seconds       REQUIRED (the build refuses without it)
  Core     ${range("core")}   ${part("core").lines} lines   ${reading(part("core").minutes)}   REQUIRED: all you need
  Extras   ${range("narration")}   ${part("narration").lines} lines    ${reading(part("narration").minutes)}   optional: steadier voice, spare takes

How much is enough (clean speech: what remains after the build drops bad takes and pauses):
  ✘ under ${READINESS.minimumSec / 60} min      not buildable
  ◐ ${READINESS.minimumSec / 60} min         minimum: works (about the first 10 core lines)
  ● ${READINESS.recommendedSec / 60} min         recommended (the whole core)
  ★ ${READINESS.excellentSec / 60}+ min      excellent (core + extras)

How to record:
  • Quiet room, fans/AC/music off; mic 15–20 cm from your mouth.
  • Speak the way you want your clone to sound: relaxed, curious, clear.
  • Pause about a second between lines; re-read a line if you stumble.
  • Easiest: npm run voice:clone -- record <name>   (browser, one line at a time)
  • Or record yourself in any app and drop the files (wav, mp3, m4a, webm, …)
    into voices/<name>/raw/. One long take is fine; the build splits it.`);
}

function check(): boolean {
  let ok = true;
  const line = (good: boolean, label: string, detail: string) => {
    if (!good) ok = false;
    say(`  ${good ? "✔" : "✘"} ${label.padEnd(16)} ${detail}`);
  };
  say("Voice cloning environment:");
  const ffmpeg = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  line(ffmpeg.status === 0, "ffmpeg", ffmpeg.status === 0 ? ffmpeg.stdout.split("\n")[0] : "not found on PATH");
  let python: string | null = null;
  try {
    python = resolveVoicePython().command;
    line(true, "engine env", python);
  } catch (error) {
    line(false, "engine env", (error as Error).message.split("\n")[0] + " → run: npm run voice:setup");
  }
  if (python) {
    const probe = spawnSync(
      python,
      ["-c", "import torch,json;print(json.dumps({'torch':torch.__version__,'cuda':torch.cuda.is_available(),'gpu':torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,'vram':round(torch.cuda.get_device_properties(0).total_memory/2**30,1) if torch.cuda.is_available() else None}))"],
      { encoding: "utf8", timeout: 120_000 }
    );
    try {
      const info = JSON.parse(probe.stdout.trim().split("\n").pop() ?? "{}");
      line(true, "torch", info.torch);
      if (info.cuda) {
        line(info.vram >= 4, "GPU", `${info.gpu} (${info.vram} GB)${info.vram < 4 ? ": under 4 GB, set VOICE_DEVICE=cpu" : ""}`);
      } else {
        say("  ◐ GPU              none: the engine runs on the CPU (works, about 5–10× slower)");
      }
    } catch {
      line(false, "torch", (probe.stderr || "import failed").trim().split("\n").pop() ?? "");
    }
  }
  const active = readActiveProfileName();
  say(`  • default voice    ${process.env.SHOWCASE_VOICE ? `SHOWCASE_VOICE=${process.env.SHOWCASE_VOICE}` : active ? `profile "${active}"` : "none"}`);
  return ok;
}

function init(name: string): void {
  const paths = profilePaths(validateProfileName(name));
  const existed = fs.existsSync(paths.dir);
  fs.mkdirSync(paths.raw, { recursive: true });
  fs.copyFileSync(defaultReadingScriptPath(), paths.readingScript);
  if (!fs.existsSync(paths.settings)) {
    fs.writeFileSync(paths.settings, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, "utf8");
  }
  say(`${existed ? "Profile already existed; refreshed" : "Created"} ${rel(paths.dir)}/
  raw/                 ← your recordings go here
  reading-script.md    ← what to read aloud
  settings.json        ← delivery tuning (energy, pacing), optional

Next:
  npm run voice:clone -- record ${name}     (record in the browser), or
  drop your own recordings into ${rel(paths.raw)}/
Then:
  npm run voice:clone -- build ${name}

Not sure what to read or for how long?  npm run voice:clone -- guide`);
}

function printReadiness(readiness: BuildBlockedError["readiness"]): void {
  const icon = { insufficient: "✘", minimum: "◐", recommended: "●", excellent: "★" }[readiness.level];
  say(`\nReadiness: ${icon} ${readiness.level.toUpperCase()}`);
  say(`  clean speech   ${(readiness.usableSec / 60).toFixed(1)} min  (minimum ${READINESS.minimumSec / 60}, recommended ${READINESS.recommendedSec / 60}, excellent ${READINESS.excellentSec / 60})`);
  say(`  rejected       ${(readiness.rejectedSec / 60).toFixed(1)} min`);
  say(`  core lines     ${Math.round(readiness.coreCoverage * 100)}%    extras ${Math.round(readiness.narrationCoverage * 100)}%`);
  say(`  consent line   ${readiness.consent ? "✔ recorded" : "✘ missing"}`);
  if (readiness.advice.length) {
    say("\nNext:");
    for (const item of readiness.advice) say(`  • ${item}`);
  }
}

async function status(name: string): Promise<void> {
  const analysis = await analyzeRecordings(validateProfileName(name), message => say(message));
  printReadiness(analysis.readiness);
  const rejected = analysis.clips.filter(clip => !clip.verdict.usable);
  if (rejected.length) {
    say(`\nRejected clips (${rejected.length}):`);
    for (const clip of rejected.slice(0, 15)) {
      say(`  ${path.basename(clip.sourceFile)} @ ${clip.startSec.toFixed(1)}s: ${clip.verdict.rejections.join("; ")}`);
    }
    if (rejected.length > 15) say(`  … and ${rejected.length - 15} more (see work/analysis.json)`);
  }
  say(analysis.readiness.buildable ? `\nReady:  npm run voice:clone -- build ${name}` : "");
}

async function build(name: string): Promise<void> {
  validateProfileName(name);
  const started = Date.now();
  try {
    const manifest = await buildProfile(name, message => say(message));
    printReadiness(manifest.readiness);
    say(`\nSelf-test similarity: ${manifest.selftest.similarity.toFixed(3)} (${manifest.selftest.grade})`);
    for (const sample of manifest.selftest.samples) {
      say(`  ${sample.similarity.toFixed(3)}  ${rel(sample.file)}`);
    }
    if (manifest.selftest.grade === "weak" || manifest.selftest.grade === "poor") {
      say("  ⚠ The clone does not sound much like the recordings yet. Record more clean speech (see advice above) and rebuild.");
    }
    say(`\nBuilt in ${((Date.now() - started) / 1000).toFixed(0)}s → ${rel(profilePaths(name).profile)}/`);
    say(`Report: ${rel(profilePaths(name).report)}   (open it in a browser to listen)`);
    say(`\nNext:  npm run voice:clone -- test ${name} "Your sentence here"`);
    say(`       npm run voice:clone -- use ${name}`);
  } catch (error) {
    if (error instanceof BuildBlockedError) {
      printReadiness(error.readiness);
      say(`\nNot built. Report: ${rel(error.reportPath)}`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
}

async function test(name: string, text: string, play: boolean): Promise<void> {
  validateProfileName(name);
  const manifest = readManifest(name);
  const paths = profilePaths(name);
  if (!manifest || !fs.existsSync(paths.conds)) {
    throw new Error(`Profile "${name}" is not built yet:  npm run voice:clone -- build ${name}`);
  }
  const voice = resolveActiveVoice(process.cwd(), { ...process.env, SHOWCASE_VOICE: name });
  if (voice.engine !== "clone") throw new Error("unreachable");
  const output = path.join(paths.tests, `test-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`);
  say("Loading the voice engine…");
  const engine = cloneEngineFor(name, voice.conds, voice.settings);
  const { device } = await engine.start();
  const result = await engine.synthesize(text, output);
  say(`Spoke ${result.durationSec.toFixed(1)}s of audio in ${result.generateSec.toFixed(1)}s on ${device}.`);
  say(`→ ${rel(output)}`);
  await closeCloneEngines();
  if (play) {
    const player = spawnSync("ffplay", ["-autoexit", "-nodisp", "-loglevel", "quiet", output], { stdio: "inherit" });
    if (player.error) say("(ffplay not found; open the file in any audio player)");
  }
}

function use(name: string): void {
  if (["none", "kokoro"].includes(name.toLowerCase())) {
    setActiveProfile(null);
    say("Default voice cleared.");
    return;
  }
  validateProfileName(name);
  const manifest = readManifest(name);
  if (!manifest || !fs.existsSync(profilePaths(name).conds)) {
    throw new Error(`Profile "${name}" is not built yet:  npm run voice:clone -- build ${name}`);
  }
  setActiveProfile(name);
  say(`Default voice: "${name}" (similarity ${manifest.selftest.similarity.toFixed(3)}, ${manifest.selftest.grade}).`);
  say("Apps that read voices/active.json (such as GitHub Showcase) now use this voice.");
  say("Override per run with SHOWCASE_VOICE=<name> (or SHOWCASE_VOICE=kokoro for none).");
  if (process.env.SHOWCASE_VOICE) say(`Note: SHOWCASE_VOICE=${process.env.SHOWCASE_VOICE} is set and takes precedence.`);
}

function list(): void {
  const profiles = listProfiles();
  if (profiles.length === 0) {
    say("No voice profiles yet. Create one with:  npm run voice:clone -- init <name>");
    return;
  }
  for (const profile of profiles) {
    const m = profile.manifest;
    const detail = m
      ? `built ${m.updatedAt.slice(0, 10)}, ${(m.readiness.usableSec / 60).toFixed(1)} min, similarity ${m.selftest.similarity.toFixed(3)} (${m.selftest.grade})`
      : `not built, ${profile.recordings} recording(s)`;
    say(`${profile.active ? "▶" : " "} ${profile.name.padEnd(20)} ${detail}`);
  }
  if (!readActiveProfileName()) say("\nNo default voice (choose one with: use <name>)");
}

async function main(): Promise<void> {
  loadEnvFile();
  const [command = "help", name, ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter(arg => arg.startsWith("--")));
  const words = rest.filter(arg => !arg.startsWith("--"));
  switch (command) {
    case "help":
    case "--help":
    case "-h":
      say(HELP);
      return;
    case "guide":
      guide();
      return;
    case "check":
      if (!check()) process.exitCode = 1;
      return;
    case "init":
      init(name);
      return;
    case "studio":
    case "record": {
      if (name) validateProfileName(name);
      const url = await startStudio();
      const target = name ? `${url}?profile=${encodeURIComponent(name)}` : url;
      say(`Voice Studio is running at ${target}  (Ctrl+C to stop)`);
      say("Record, build, try and choose your voice there.");
      if (!flags.has("--no-open") && !(name ?? "").startsWith("--")) openBrowser(target);
      return;
    }
    case "status":
    case "doctor":
      await status(name);
      return;
    case "build":
      await build(name);
      return;
    case "test":
      await test(name, words.join(" ") || "Hey, this is my cloned voice. This repository has more than forty thousand stars on GitHub.", flags.has("--play"));
      return;
    case "use":
      if (!name) throw new Error("Usage:  npm run voice:clone -- use <name|none>");
      use(name);
      return;
    case "list":
      list();
      return;
    default:
      say(`Unknown command "${command}".\n`);
      say(HELP);
      process.exitCode = 2;
  }
}

main().catch(error => {
  console.error(`\n✘ ${(error as Error).message}`);
  process.exitCode = 1;
});

