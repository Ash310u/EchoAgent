import fs from "node:fs";
import path from "node:path";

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
  return path.join(root, "docs", "voice", "reading-script.md");
}

const LINE_PATTERN = /^(L\d{3})\s*\|\s*(.+?)\s*$/;

export function countWords(text: string): number {
  return text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

function partForId(id: string): ScriptPart {
  if (id === CONSENT_LINE_ID) return "consent";
  return Number(id.slice(1)) >= 200 ? "narration" : "core";
}

