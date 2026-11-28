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

const PAGE = path.join(process.cwd(), "tools", "voice", "studio.html");
const MAX_TAKE_BYTES = 60 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const TAKE_EXTENSIONS = new Set(["webm", "ogg", "wav", "m4a", "mp4"]);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

/** Same-origin check for state-changing requests. */
export function isSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Resolve `rel` inside `base`; null when it would escape it. */
export function safeJoin(base: string, rel: string): string | null {
  const target = path.resolve(base, rel);
  return target === base || target.startsWith(base + path.sep) ? target : null;
}

