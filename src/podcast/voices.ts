import fs from "node:fs";
import { createHash } from "node:crypto";
import type { EngineVoice } from "../voice-clone/engine.js";
import { DEFAULT_SETTINGS, resolveActiveVoice, validateProfileName } from "../voice-clone/profile.js";
import type { VoiceFingerprint } from "./timeline.js";

/** Voice ids a podcast can use: built profiles, and "ai" for the engine's own voice. */

export const AI_VOICE = "ai";

export type CastVoice = EngineVoice & VoiceFingerprint;

export function resolveVoice(id: string, root = process.cwd()): CastVoice {
  if (id === AI_VOICE) {
    return { conds: null, settings: DEFAULT_SETTINGS, baseExaggeration: DEFAULT_SETTINGS.exaggeration, identity: `ai:${JSON.stringify(DEFAULT_SETTINGS)}` };
  }
  const voice = resolveActiveVoice(root, { SHOWCASE_VOICE: validateProfileName(id) });
  if (voice.engine !== "clone") throw new Error(`"${id}" is not a voice profile.`);
  // A rebuilt profile sounds different, so its clips must be generated again.
  const stat = fs.statSync(voice.conds);
  const identity = createHash("sha256")
    .update(JSON.stringify([id, stat.size, stat.mtimeMs, voice.settings]))
    .digest("hex");
  return { conds: voice.conds, settings: voice.settings, baseExaggeration: voice.settings.exaggeration, identity };
}
