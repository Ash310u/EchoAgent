import fs from "node:fs";
import path from "node:path";
import { GroqClient, type JsonModel } from "./groq.js";
import { mixEpisode, type PlacedClip } from "./mix.js";
import { pruneClips, renderClips } from "./render.js";
import { loadSource, type SourceDocument } from "./source.js";
import { readJson, step, writeJson } from "./store.js";
import { buildTimeline } from "./timeline.js";
import type { Script, Speaker } from "./types.js";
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
  createdAt: string;
};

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

export function castSpeakers(voices: string[], names: string[]): Speaker[] {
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
    role: ROLES[index],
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
  castSpeakers(config.voices, config.names);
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
  const speakers = castSpeakers(config.voices, config.names);
  const work = path.join(dir, "work");

  // Check the voices before spending any tokens.
  const voices: Record<string, CastVoice> = Object.fromEntries(speakers.map(speaker => [speaker.voice, resolveVoice(speaker.voice, root)]));
  log(`Cast: ${speakers.map(speaker => `${speaker.name} (${speaker.voice})`).join(", ")}`);

  stage("reading");
  const source = await step<SourceDocument>(path.join(work, "source.json"), async () => {
    log(`Reading ${config.source}`);
    const document = await loadSource(config.source, root);
    log(`  ${document.kind}, ${document.text.length.toLocaleString("en")} characters${document.truncated ? " (cut to the limit)" : ""}`);
    return document;
  });

  stage("writing");
  const script = await step<Script>(path.join(dir, "script.json"), () =>
    writeScript({ source, speakers, minutes: config.minutes, model: options.model ?? new GroqClient({ log }), workDir: work, log })
  );

  const clips = buildTimeline(script.turns, script.speakers, voices);
  log(`Timeline: ${clips.length} clips from ${script.turns.length} turns`);
  stage("voicing", 0, clips.length);
  const files = await renderClips({
    clips,
    voices,
    dir: path.join(dir, "clips"),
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
