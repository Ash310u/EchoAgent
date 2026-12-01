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

export type Scene = { title: string; goal: string; noteIds: string[] };

export type Outline = { title: string; scenes: Scene[] };

/** One thing one person says. The same speaker may have several in a row. */
export type Turn = {
  speaker: string;
  text: string;
  /** Delivery from 0.3 (calm) to 0.8 (excited). */
  energy: number;
  /** Notes the turn is based on; empty for small talk. */
  sources: string[];
  /** Index of the scene the turn belongs to. */
  scene: number;
};

export type Script = { title: string; speakers: Speaker[]; notes: Note[]; turns: Turn[] };
