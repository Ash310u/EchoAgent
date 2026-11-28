import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { resolveVoicePython } from "../python.js";
import { READINESS, type Readiness } from "./analysis.js";
import { BuildBlockedError, analyzeRecordings, buildProfile } from "./build.js";
import { closeCloneEngine } from "./engine.js";
import {
  AUDIO_EXTENSIONS,
  DEFAULT_SETTINGS,
  listProfiles,
  normalizeSettings,
  profilePaths,
  readActiveProfileName,
  readManifest,
  readSettings,
  setActiveProfile,
  validateProfileName,
} from "./profile.js";
import { defaultReadingScriptPath, lineIdFromFilename, loadReadingScript, summarizeScript, WORDS_PER_MINUTE } from "./reading-script.js";
import { MAX_SPEAK_CHARS, speakText } from "./speak.js";

/**
 * Voice Studio: the whole voice-cloning flow in one local web page.
 *
 *   npm run voice:studio
 *
 * Record (line by line, or upload files) → Build (one button, live log,
 * readiness + similarity) → Try your voice (type text, play, download) →
 * Make it the default voice. The CLI (`voice:clone`) drives the same code.
 *
 * Safety: listens on 127.0.0.1 only, refuses cross-origin writes, and only
 * serves files from inside a profile folder.
 */

