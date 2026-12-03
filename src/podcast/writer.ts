import path from "node:path";
import { checkNotes, checkOutline, countWords, parseScene, sceneIssues, type SceneRules } from "./checks.js";
import { GroqError, type JsonModel } from "./groq.js";
import {
  CONDENSE_SYSTEM, NOTES_SCHEMA, NOTES_SYSTEM, OUTLINE_SCHEMA,
  editorPrompt, editorSystem, notesPrompt, outlinePrompt, outlineSystem, scenePrompt, sceneSchema, sceneSystem,
} from "./prompts.js";
import type { SourceDocument } from "./source.js";
import { step } from "./store.js";
import { chunkText } from "./text.js";
import type { Note, Outline, Script, ScriptStyle, Speaker, Turn } from "./types.js";

/**
 * Turns a document into dialogue: document → notes → outline → scenes,
 * where each scene is drafted and then fact-checked by an editor pass.
 *
 * Sizes are chosen so that prompt and reply together stay below the 8,000
 * tokens a minute of Groq's free tier (one token is about four characters).
 */

const PART_CHARS = 10_000;
const MAX_NOTE_CHARS = 12_000;
/** Speaking rate used to turn minutes into words. */
export const SPOKEN_WORDS_PER_MINUTE = 160;
const WORDS_PER_SCENE = 230;
const CONTEXT_TURNS = 5;
const MAX_COVERED = 20;

export function planLength(minutes: number): { scenes: number; wordsPerScene: number } {
  const words = minutes * SPOKEN_WORDS_PER_MINUTE;
  const scenes = Math.max(2, Math.round(words / WORDS_PER_SCENE));
  return { scenes, wordsPerScene: Math.round(words / scenes) };
}

const noteChars = (notes: string[]) => notes.reduce((sum, note) => sum + note.length + 8, 0);

export type WriteOptions = {
  source: SourceDocument;
  speakers: Speaker[];
  minutes: number;
  model: JsonModel;
  /** Tone and whether the voice can perform sound tags; serious and none by default. */
  style?: ScriptStyle;
  /** Finished steps are saved here and reused. */
  workDir: string;
  log?: (message: string) => void;
};

export async function writeScript(options: WriteOptions): Promise<Script> {
  const { source, speakers, model, workDir } = options;
  const style: ScriptStyle = options.style ?? { tone: "serious", tags: false };
  const playful = style.tone === "playful";
  const log = options.log ?? (() => {});
  const file = (name: string) => path.join(workDir, `${name}.json`);

  const { title, notes } = await step(file("notes"), () => takeNotes(source, model, file, log));
  const length = planLength(options.minutes);
  // A short document cannot fill more scenes than it has notes for.
  const sceneCount = Math.max(1, Math.min(length.scenes, Math.floor(notes.length / 2)));

  const outline = await step<Outline>(file("outline"), async () => {
    log(`Planning ${sceneCount} scene(s) from ${notes.length} notes`);
    return model.json({
      name: "outline",
      system: outlineSystem(sceneCount),
      user: outlinePrompt(title, notes),
      schema: OUTLINE_SCHEMA,
      maxTokens: 2500,
      accept: (value, last) => checkOutline(value, notes, sceneCount, last),
    });
  });
  log(`Episode: ${outline.title}`);

  const turns: Turn[] = [];
  for (const [index, scene] of outline.scenes.entries()) {
    const sceneNotes = notes.filter(note => scene.noteIds.includes(note.id));
    const rules: SceneRules = {
      scene: index,
      speakers,
      notes: sceneNotes,
      words: length.wordsPerScene,
      opening: index === 0,
      style,
    };
    const brief = scenePrompt({
      documentTitle: title,
      outline,
      index,
      notes: sceneNotes,
      speakers,
      previous: turns.slice(-CONTEXT_TURNS),
      covered: notes.filter(note => turns.some(turn => turn.sources.includes(note.id))).slice(-MAX_COVERED),
      words: rules.words,
      playful,
      interview: style.format === "interview",
    });
    const position = `${index + 1}/${outline.scenes.length}`;

    const draft = await step<Turn[]>(file(`scene-${index + 1}-draft`), async () => {
      log(`Writing scene ${position}: ${scene.title}`);
      return model.json({
        name: "scene",
        system: sceneSystem(speakers, style),
        user: brief,
        schema: sceneSchema(speakers),
        maxTokens: 3000,
        // A little more surprise for the jokes.
        temperature: playful ? 0.9 : 0.8,
        accept: value => parseScene(value, rules),
      });
    });
    const written = await step<Turn[]>(file(`scene-${index + 1}`), async () => {
      log(`Checking scene ${position} against the notes`);
      return model.json<Turn[]>({
        name: "edited scene",
        system: editorSystem(speakers, style),
        user: editorPrompt(brief, draft, sceneIssues(draft, rules)),
        schema: sceneSchema(speakers),
        maxTokens: 4000,
        temperature: 0.3,
        effort: "medium",
        accept: (value, last) => {
          const edited = parseScene(value, rules);
          const issues = sceneIssues(edited, rules);
          if (issues.length && !last) throw new Error(issues.join(" "));
          for (const issue of issues) log(`  Note: ${issue}`);
          return edited;
        },
      }).catch(error => {
        if (error instanceof GroqError) throw error;
        // The draft already passed the hard checks; better than no episode.
        log(`  The editor failed (${(error as Error).message}); keeping the draft of scene ${position}.`);
        return draft;
      });
    });
    turns.push(...written);
  }
  log(`Script: ${turns.length} turns, ${turns.reduce((sum, turn) => sum + countWords(turn.text), 0)} words`);
  return { title: outline.title, speakers, notes, turns };
}

async function takeNotes(
  source: SourceDocument,
  model: JsonModel,
  file: (name: string) => string,
  log: (message: string) => void
): Promise<{ title: string; notes: Note[] }> {
  const parts = chunkText(source.text, PART_CHARS);
  let title = "";
  let texts: string[] = [];
  for (const [index, part] of parts.entries()) {
    const result = await step(file(`notes-part-${index + 1}`), async () => {
      log(`Reading part ${index + 1}/${parts.length}`);
      return model.json({
        name: "notes",
        system: NOTES_SYSTEM,
        user: notesPrompt(part, index, parts.length),
        schema: NOTES_SCHEMA,
        maxTokens: 2500,
        temperature: 0.2,
        accept: checkNotes,
      });
    });
    title ||= result.title;
    texts.push(...result.notes);
  }
  if (texts.length === 0) throw new Error("The model found nothing to talk about in this document.");

  for (let round = 1; noteChars(texts) > MAX_NOTE_CHARS && round <= 4; round += 1) {
    log(`Condensing ${texts.length} notes`);
    const shorter: string[] = [];
    for (const [index, group] of chunkText(texts.join("\n\n"), MAX_NOTE_CHARS).entries()) {
      const result = await step(file(`condensed-${round}-${index + 1}`), () =>
        model.json({
          name: "notes",
          system: CONDENSE_SYSTEM,
          user: group,
          schema: NOTES_SCHEMA,
          maxTokens: 2500,
          temperature: 0.2,
          accept: checkNotes,
        })
      );
      shorter.push(...result.notes);
    }
    if (shorter.length === 0 || noteChars(shorter) >= noteChars(texts)) break;
    texts = shorter;
  }
  // If condensing stalls, keep an even spread across the document.
  while (noteChars(texts) > MAX_NOTE_CHARS) texts = texts.filter((_, index) => index % 4 !== 3);

  return {
    title: title || source.title || source.origin,
    notes: texts.map((text, index) => ({ id: `N${index + 1}`, text })),
  };
}
