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

