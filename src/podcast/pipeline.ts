import fs from "node:fs";
import path from "node:path";
import { GroqClient, type JsonModel } from "./groq.js";
import { mixEpisode, type PlacedClip } from "./mix.js";
import { pruneClips, renderClips } from "./render.js";
import { loadSource, type SourceDocument } from "./source.js";
import { readJson, step, writeJson } from "./store.js";
import { buildTimeline } from "./timeline.js";
import type { EngineModel } from "../voice-clone/engine.js";
import { guideFromStyle, loadStyle } from "./style.js";
import { FORMATS, TONES, type Format, type Script, type Speaker, type Tone } from "./types.js";
import { AI_VOICE, resolveVoice, type CastVoice } from "./voices.js";
import { writeScript } from "./writer.js";

/**
 * Document in, finished episode out:
 *
 *   source → script (Groq) → timeline (array of clips) → voices → mix
 *
 * Everything lives in one folder per episode; every finished step is saved
 * there, so running the same folder again continues where it stopped.
 */

export const MIN_SPEAKERS = 2;
export const MAX_SPEAKERS = 4;

/** A sense of humour for each role in the playful tone, so even one voice sounds like different people. */
const HUMOUR = [
  "quick with a joke, and likes to tease the others a little",
  "enthusiastic and a bit nerdy, laughs easily and teases back",
  "has a dry, sarcastic sense of humour",
  "funny and honest about feeling lost",
];

/** In an interview the first speaker only asks; the second only explains. */
const INTERVIEW_ROLES = [
  "the host, who asks everything a curious, funny listener would ask, including odd what-ifs, reacts honestly, and never explains the document himself",
  "the guest, who knows the document inside out, explains it plainly with everyday comparisons, takes every question seriously, and never claims to have written it",
];

const ROLES = [
  "the host, who is curious, asks what a smart listener would ask, and sums up answers in plain words",
  "the guest, who has studied the document closely, explains it clearly, and is open about its limits",
  "the skeptic, who questions big claims and asks what the evidence really shows",
  "the newcomer, who asks for simple explanations and everyday examples",
];

export type EpisodeConfig = {
  source: string;
  voices: string[];
  names: string[];
  minutes: number;
  /** Missing in episodes made before tones existed: those were serious. */
  tone?: Tone;
  /** Missing in episodes made before Turbo: those used the standard engine. */
  engine?: EngineModel;
  /** Missing means a panel, unless a style is set. */
  format?: Format;
  /** A style built with `npm run podcast:style`, e.g. "rogan". */
  style?: string;
  createdAt: string;
};

/** What a new episode uses unless told otherwise. */
export const DEFAULT_TONE: Tone = "playful";
export const DEFAULT_ENGINE: EngineModel = "turbo";
export const ENGINES: readonly EngineModel[] = ["turbo", "standard"];

export function checkTone(value: unknown): Tone {
  if (value === undefined || value === null || value === "") return DEFAULT_TONE;
  if (!TONES.includes(value as Tone)) throw new Error(`Tone must be ${TONES.join(" or ")}.`);
  return value as Tone;
}

/** A show style is learned from interviews, so it implies the interview format. */
export function checkFormat(value: unknown, style?: string): Format {
  if (value === undefined || value === null || value === "") return style ? "interview" : "panel";
  if (!FORMATS.includes(value as Format)) throw new Error(`Format must be ${FORMATS.join(" or ")}.`);
  return value as Format;
}

export function checkEngine(value: unknown): EngineModel {
  if (value === undefined || value === null || value === "") return DEFAULT_ENGINE;
  if (!ENGINES.includes(value as EngineModel)) throw new Error(`Engine must be ${ENGINES.join(" or ")}.`);
  return value as EngineModel;
}

export type EpisodeResult = {
  dir: string;
  title: string;
  wav: string;
  mp3: string;
  transcript: string;
  timeline: string;
  durationSec: number;
  turns: number;
  clips: number;
};

export type Stage = "reading" | "writing" | "voicing" | "mixing" | "done";

export type RunOptions = {
  root?: string;
  log?: (message: string) => void;
  stage?: (stage: Stage, done?: number, total?: number) => void;
  /** Test seams. */
  model?: JsonModel;
  command?: { command: string; args: string[] };
};

/** Default names for a voice that plays a second or third speaker. */
const SPARE_NAMES = ["Sam", "Maya", "Kabir"];

export function defaultName(voice: string): string {
  return voice === AI_VOICE ? "Alex" : voice.charAt(0).toUpperCase() + voice.slice(1);
}

export function castSpeakers(voices: string[], names: string[], tone: Tone = "serious", format: Format = "panel"): Speaker[] {
  if (format === "interview" && voices.length !== 2) throw new Error("An interview has exactly 2 speakers: the host, then the guest.");
  if (voices.length < MIN_SPEAKERS || voices.length > MAX_SPEAKERS) {
    throw new Error(`A podcast needs ${MIN_SPEAKERS} to ${MAX_SPEAKERS} voices; ${voices.length} given.`);
  }
  // One voice may play several people (e.g. the same cloned voice twice);
  // they are told apart by name, role and how they talk.
  const spare = SPARE_NAMES.filter(name => !voices.some(voice => defaultName(voice) === name));
  const speakers = voices.map((voice, index) => ({
    id: `S${index + 1}`,
    name: (names[index] ?? "").trim() || (voices.indexOf(voice) === index ? defaultName(voice) : spare.shift()!),
    voice,
    role: (() => {
      const role = format === "interview" ? INTERVIEW_ROLES[index] : ROLES[index];
      return tone === "playful" ? `${role}; ${HUMOUR[index]}` : role;
    })(),
  }));
  if (new Set(speakers.map(speaker => speaker.name.toLowerCase())).size !== speakers.length) {
    throw new Error("Give every speaker a different name.");
  }
  return speakers;
}

/** A folder name from the source and the time. */
export function episodeFolder(source: string, now = new Date()): string {
  const base = (source.replace(/[?#].*$/, "").split(/[/\\]/).filter(Boolean).pop() ?? "episode")
    .replace(/\.(?:pdf|pptx?|docx?|html?|txt|md|markdown)$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "episode";
  return `${now.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}-${base}`;
}

export function createEpisode(config: Omit<EpisodeConfig, "createdAt">, root = process.cwd()): string {
  castSpeakers(config.voices, config.names, config.tone, checkFormat(config.format, config.style));
  if (config.style) loadStyle(config.style, root);
  const dir = path.join(root, "podcasts", episodeFolder(config.source));
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, "episode.json"), { ...config, createdAt: new Date().toISOString() });
  return dir;
}

export async function runEpisode(folder: string, options: RunOptions = {}): Promise<EpisodeResult> {
  // ffmpeg reads the join list relative to its own folder, so paths must be absolute.
  const dir = path.resolve(folder);
  const root = options.root ?? process.cwd();
  const log = options.log ?? (() => {});
  const stage = options.stage ?? (() => {});
  const config = readJson<EpisodeConfig>(path.join(dir, "episode.json"));
  if (!config) throw new Error(`${dir} is not an episode folder (episode.json is missing).`);
  const tone = config.tone ?? "serious";
  const engine = config.engine ?? "standard";
  const format = checkFormat(config.format, config.style);
  const guide = config.style ? guideFromStyle(loadStyle(config.style, root)) : undefined;
  const speakers = castSpeakers(config.voices, config.names, tone, format);
  const work = path.join(dir, "work");

  // Check the voices before spending any tokens.
  const voices: Record<string, CastVoice> = Object.fromEntries(speakers.map(speaker => [speaker.voice, resolveVoice(speaker.voice, root, engine)]));
  log(`Cast: ${speakers.map(speaker => `${speaker.name} (${speaker.voice})`).join(", ")}; ${tone} ${format}${guide ? ` in the "${guide.name}" style` : ""}, ${engine} voice engine`);

  stage("reading");
  const source = await step<SourceDocument>(path.join(work, "source.json"), async () => {
    log(`Reading ${config.source}`);
    const document = await loadSource(config.source, root);
    log(`  ${document.kind}, ${document.text.length.toLocaleString("en")} characters${document.truncated ? " (cut to the limit)" : ""}`);
    return document;
  });

  stage("writing");
  const script = await step<Script>(path.join(dir, "script.json"), () =>
    writeScript({
      source,
      speakers,
      minutes: config.minutes,
      model: options.model ?? new GroqClient({ log }),
      workDir: work,
      log,
      style: { tone, tags: engine === "turbo", format, guide },
    })
  );

  const clips = buildTimeline(script.turns, script.speakers, voices, engine);
  log(`Timeline: ${clips.length} clips from ${script.turns.length} turns`);
  stage("voicing", 0, clips.length);
  const files = await renderClips({
    clips,
    voices,
    dir: path.join(dir, "clips"),
    model: engine,
    root,
    log,
    command: options.command,
    progress: (done, total) => stage("voicing", done, total),
  });

  const pruned = pruneClips(path.join(dir, "clips"), clips);
  if (pruned) log(`Removed ${pruned} clip(s) the script no longer uses`);

  stage("mixing");
  const mixed = await mixEpisode({ clips, files, outDir: dir, workDir: work, title: script.title, log });

  const timeline = path.join(dir, "timeline.json");
  writeJson(timeline, {
    title: script.title,
    durationMs: mixed.durationMs,
    speakers: script.speakers,
    gainsDb: mixed.gains,
    // The playing order, as voice ids: the backbone of the episode.
    voiceOrder: mixed.placed.map(clip => clip.voice),
    clips: mixed.placed.map(clip => ({ ...clip, file: path.relative(dir, clip.file) })),
  });
  const transcript = path.join(dir, "transcript.md");
  fs.writeFileSync(transcript, renderTranscript(script, source, mixed.placed), "utf8");
  stage("done");
  log(`Done: ${path.relative(root, mixed.mp3)} (${formatTime(mixed.durationMs)})`);
  return {
    dir,
    title: script.title,
    wav: mixed.wav,
    mp3: mixed.mp3,
    transcript,
    timeline,
    durationSec: Math.round(mixed.durationMs / 1000),
    turns: script.turns.length,
    clips: clips.length,
  };
}

export function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function renderTranscript(script: Script, source: SourceDocument, placed: PlacedClip[]): string {
  const name = (id: string) => script.speakers.find(speaker => speaker.id === id)?.name ?? id;
  const lines = [
    `# ${script.title}`,
    "",
    `An AI-generated conversation about ${source.title ? `"${source.title}"` : "a document"} (${source.origin}).`,
    `The voices are ${script.speakers.map(speaker => `${speaker.name} (${speaker.voice === AI_VOICE ? "AI voice" : `cloned voice "${speaker.voice}"`})`).join(" and ")}. They did not say these words.`,
    "",
  ];
  let scene = -1;
  for (const [index, turn] of script.turns.entries()) {
    if (turn.scene !== scene) {
      scene = turn.scene;
      lines.push(`## Part ${scene + 1}`, "");
    }
    const start = placed.find(clip => clip.turn === index)?.startMs ?? 0;
    const sources = turn.sources.length ? ` _[${turn.sources.join(", ")}]_` : "";
    lines.push(`**[${formatTime(start)}] ${name(turn.speaker)}:** ${turn.text}${sources}`, "");
  }
  lines.push("## Sources", "", "Notes taken from the document; the turns above cite them.", "");
  for (const note of script.notes) lines.push(`- **${note.id}** ${note.text}`);
  return `${lines.join("\n")}\n`;
}
