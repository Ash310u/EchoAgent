/** The data that moves through the podcast pipeline. */

export type Speaker = {
  /** Stable id used in the script: "S1", "S2", … */
  id: string;
  /** Name used in the conversation. */
  name: string;
  /** A built voice profile, or "ai" for the engine's own voice. */
  voice: string;
  /** What this person does in the conversation. */
  role: string;
};

/** One fact taken from the document. */
export type Note = { id: string; text: string };

/**
 * `mood` sets the scene's place in the episode's highs and lows; `banter` is
 * the planned light moment (playful tone only).
 */
export type Scene = { title: string; goal: string; mood: string; banter?: string; noteIds: string[] };

export type Outline = { title: string; scenes: Scene[] };

/** One thing one person says. The same speaker may have several in a row. */
export type Turn = {
  speaker: string;
  text: string;
  /** Delivery from 0.2 (quiet, thoughtful) to 0.9 (laughing, amazed). */
  energy: number;
  /** Notes the turn is based on; empty for small talk. */
  sources: string[];
  /** Index of the scene the turn belongs to. */
  scene: number;
};

export type Script = { title: string; speakers: Speaker[]; notes: Note[]; turns: Turn[] };

/**
 * How the conversation sounds. "playful" adds jokes, teasing and laughter;
 * "serious" keeps to the explanation. `tags` is on when the voice engine
 * (Turbo) can perform sound tags such as [laugh].
 */
export type Tone = "playful" | "serious";
export const TONES: readonly Tone[] = ["playful", "serious"];
/**
 * "panel": everyone discusses the document. "interview": the first speaker
 * hosts and only asks and reacts; the second knows the document inside out
 * and explains it.
 */
export type Format = "panel" | "interview";
export const FORMATS: readonly Format[] = ["panel", "interview"];

/** What the writer is told about a show style learned from real episodes. */
export type StyleGuide = {
  name: string;
  rules: string[];
  recipes: string[];
  /** Share of the words spoken by the host. */
  hostWordShare: number;
  /** Share of host turns that are short reactions. */
  hostReactionRate: number;
  hostMedianWords: number;
  guestMedianWords: number;
  /** Casual words the host uses, per 100 words, e.g. { like: 2.4 }. */
  hostMarkers: Record<string, number>;
};

export type ScriptStyle = { tone: Tone; tags: boolean; format?: Format; guide?: StyleGuide };
