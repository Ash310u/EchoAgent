import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { EngineModel, EngineVoice } from "../voice-clone/engine.js";
import { DEFAULT_SETTINGS, profilePaths, resolveActiveVoice, validateProfileName } from "../voice-clone/profile.js";
import type { VoiceFingerprint } from "./timeline.js";

/** Voice ids a podcast can use: built profiles, and "ai" for the engine's own voice. */

export const AI_VOICE = "ai";

export type CastVoice = EngineVoice & VoiceFingerprint;

export function resolveVoice(id: string, root = process.cwd(), model: EngineModel = "standard"): CastVoice {
  if (id === AI_VOICE) {
    return {
      conds: null,
      settings: DEFAULT_SETTINGS,
      baseExaggeration: DEFAULT_SETTINGS.exaggeration,
      // Standard ids are unchanged, so earlier episodes keep their clips.
      identity: `ai:${model === "turbo" ? "turbo:" : ""}${JSON.stringify(DEFAULT_SETTINGS)}`,
    };
  }
  const voice = resolveActiveVoice(root, { SHOWCASE_VOICE: validateProfileName(id) });
  if (voice.engine !== "clone") throw new Error(`"${id}" is not a voice profile.`);
  // Turbo cannot read conds.pt; it listens to the profile's reference recording.
  const reference = path.join(profilePaths(id, root).profile, "reference.wav");
  if (model === "turbo" && !fs.existsSync(reference)) {
    throw new Error(`Voice profile "${id}" has no reference.wav; rebuild it with: npm run voice:clone -- build ${id}`);
  }
  // A rebuilt profile sounds different, so its clips must be generated again.
  const source = model === "turbo" ? reference : voice.conds;
  const stat = fs.statSync(source);
  const identity = createHash("sha256")
    .update(JSON.stringify(model === "turbo" ? [id, model, stat.size, stat.mtimeMs, voice.settings] : [id, stat.size, stat.mtimeMs, voice.settings]))
    .digest("hex");
  return {
    conds: voice.conds,
    ...(model === "turbo" ? { reference } : {}),
    settings: voice.settings,
    baseExaggeration: voice.settings.exaggeration,
    identity,
  };
}
