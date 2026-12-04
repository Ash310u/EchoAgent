import fs from "node:fs";
import path from "node:path";
import { appDir } from "../app-dir.js";

/**
 * The reading script a speaker reads aloud to build a voice profile
 * (`docs/voice/reading-script.md`). Every readable line has a stable id such
 * as `L042`, so line-by-line recordings (`L042.webm`) and long single-take
 * recordings can both be matched back to the exact text that was read.
 */

export type ScriptPart = "consent" | "core" | "narration";

export type ScriptLine = {
  id: string;
  text: string;
  part: ScriptPart;
  section: string;
  words: number;
};

export const CONSENT_LINE_ID = "L000";
/** Average conversational narration pace, used for time estimates only. */
export const WORDS_PER_MINUTE = 140;

export function defaultReadingScriptPath(root = process.cwd()): string {
  return path.join(appDir(root), "docs", "voice", "reading-script.md");
}

const LINE_PATTERN = /^(L\d{3})\s*\|\s*(.+?)\s*$/;

export function countWords(text: string): number {
  return text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

function partForId(id: string): ScriptPart {
  if (id === CONSENT_LINE_ID) return "consent";
  return Number(id.slice(1)) >= 200 ? "narration" : "core";
}

/** Parse the markdown reading script. Duplicate ids are a hard error. */
export function parseReadingScript(markdown: string): ScriptLine[] {
  const lines: ScriptLine[] = [];
  const seen = new Set<string>();
  let section = "";
  for (const raw of markdown.split(/\r?\n/)) {
    const heading = /^#{2,3}\s+(.+?)\s*$/.exec(raw);
    if (heading) {
      section = heading[1];
      continue;
    }
    const match = LINE_PATTERN.exec(raw.trim());
    if (!match) continue;
    const [, id, text] = match;
    if (seen.has(id)) throw new Error(`Reading script has a duplicate line id: ${id}`);
    seen.add(id);
    lines.push({ id, text, part: partForId(id), section, words: countWords(text) });
  }
  if (!seen.has(CONSENT_LINE_ID)) {
    throw new Error(`Reading script is missing the consent line ${CONSENT_LINE_ID}.`);
  }
  return lines;
}

export function loadReadingScript(file = defaultReadingScriptPath()): ScriptLine[] {
  return parseReadingScript(fs.readFileSync(file, "utf8"));
}

export type ScriptSummary = {
  part: ScriptPart;
  lines: number;
  words: number;
  minutes: number;
};

/** Per-part line/word counts and an estimated reading time. */
export function summarizeScript(lines: ScriptLine[]): ScriptSummary[] {
  const parts: ScriptPart[] = ["consent", "core", "narration"];
  return parts.map(part => {
    const subset = lines.filter(line => line.part === part);
    const words = subset.reduce((sum, line) => sum + line.words, 0);
    return {
      part,
      lines: subset.length,
      words,
      minutes: Math.round((words / WORDS_PER_MINUTE) * 10) / 10,
    };
  });
}

/** `L042.webm` / `l042-take2.wav` → `L042`; anything else → null. */
export function lineIdFromFilename(file: string): string | null {
  const match = /^(l\d{3})(?:[-_.\s]|$)/i.exec(path.basename(file));
  return match ? match[1].toUpperCase() : null;
}
