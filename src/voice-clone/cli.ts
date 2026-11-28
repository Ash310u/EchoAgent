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

