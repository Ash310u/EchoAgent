import fs from "node:fs";
import path from "node:path";
import type { Readiness, SimilarityGrade } from "./analysis.js";

/**
 * On-disk layout of voice profiles (all under the gitignored `voices/`):
 *
 *   voices/
 *     active.json                 {"profile": "<name>"} — set by `voice:clone use`
 *     <name>/
 *       raw/                      your recordings, any format, any length
 *       reading-script.md         the text to read (copied by `init`)
 *       settings.json             optional delivery overrides (see VoiceSettings)
 *       work/                     converted audio, clips, analysis (regenerable)
 *       profile/
 *         voice.json              the manifest below
 *         conds.pt                cached engine conditioning
 *         speaker.npy             speaker embedding averaged over many clips
 *         reference/              the reference clips actually used
 *         selftest/               generated self-test sentences
 *         report.html             human-readable build report
 */

export const MANIFEST_SCHEMA = 1;
export const ENGINE_ID = "chatterbox";

export type VoiceSettings = {
  /** Emotion / energy, 0.25 (flat) … 1.0 (dramatic). Engine default 0.5. */
  exaggeration: number;
  /** How strictly pacing follows the reference, 0 … 1. Lower = faster, looser. */
  cfgWeight: number;
  /** Sampling temperature; lower is steadier, higher is livelier. */
  temperature: number;
  /** Fixed seed: the same sentence always sounds the same. */
  seed: number;
};

export const DEFAULT_SETTINGS: VoiceSettings = {
  exaggeration: 0.5,
  cfgWeight: 0.5,
  temperature: 0.8,
  seed: 1234,
};

const SETTING_LIMITS: Record<keyof VoiceSettings, [number, number]> = {
  exaggeration: [0.25, 2],
  cfgWeight: [0, 1],
  temperature: [0.05, 2],
  seed: [0, 2 ** 31 - 1],
};

export type SelftestSample = {
  text: string;
  file: string;
  similarity: number;
  durationSec: number;
  generateSec: number;
  attempts: number;
};

export type VoiceManifest = {
  schema: number;
  name: string;
  engine: string;
  createdAt: string;
  updatedAt: string;
  device: string;
  settings: VoiceSettings;
  recordings: { files: number; clips: number; usableClips: number };
  readiness: Readiness;
  reference: { clips: string[]; durationSec: number };
  embedding: { clips: number; recordingConsistency: number };
  selftest: {
    similarity: number;
    grade: SimilarityGrade;
    samples: SelftestSample[];
  };
};

export function voicesRoot(root = process.cwd()): string {
  return path.join(root, "voices");
}

export function validateProfileName(name: string | undefined): string {
  if (!name) throw new Error("Give the profile a name, e.g.  npm run voice:clone -- init ashu");
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name)) {
    throw new Error(
      `"${name}" is not a valid profile name. Use letters, digits, "-" or "_" (max 40 characters).`
    );
  }
  if (name.toLowerCase() === "kokoro") {
    throw new Error(`"kokoro" is reserved: it selects the built-in Kokoro voice.`);
  }
  return name;
}

export type ProfilePaths = {
  dir: string;
  raw: string;
  work: string;
  converted: string;
  clips: string;
  profile: string;
  reference: string;
  selftest: string;
  tests: string;
  manifest: string;
  conds: string;
  speaker: string;
  report: string;
  settings: string;
  readingScript: string;
};

export function profilePaths(name: string, root = process.cwd()): ProfilePaths {
  const dir = path.join(voicesRoot(root), validateProfileName(name));
  const work = path.join(dir, "work");
  const profile = path.join(dir, "profile");
  return {
    dir,
    raw: path.join(dir, "raw"),
    work,
    converted: path.join(work, "converted"),
    clips: path.join(work, "clips"),
    profile,
    reference: path.join(profile, "reference"),
    selftest: path.join(profile, "selftest"),
    tests: path.join(dir, "tests"),
    manifest: path.join(profile, "voice.json"),
    conds: path.join(profile, "conds.pt"),
    speaker: path.join(profile, "speaker.npy"),
    report: path.join(profile, "report.html"),
    settings: path.join(dir, "settings.json"),
    readingScript: path.join(dir, "reading-script.md"),
  };
}

export const AUDIO_EXTENSIONS = [
  ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".oga", ".opus", ".webm", ".mp4", ".mov", ".mkv",
];

export function listRecordings(name: string, root = process.cwd()): string[] {
  const { raw } = profilePaths(name, root);
  if (!fs.existsSync(raw)) return [];
  return fs
    .readdirSync(raw)
    .filter(file => AUDIO_EXTENSIONS.includes(path.extname(file).toLowerCase()))
    .sort()
    .map(file => path.join(raw, file));
}

export function readManifest(name: string, root = process.cwd()): VoiceManifest | null {
  const { manifest } = profilePaths(name, root);
  try {
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as VoiceManifest;
    return parsed.schema === MANIFEST_SCHEMA ? parsed : null;
  } catch {
    return null;
  }
}

export function writeManifest(manifest: VoiceManifest, root = process.cwd()): void {
  const paths = profilePaths(manifest.name, root);
  fs.mkdirSync(paths.profile, { recursive: true });
  const temp = `${paths.manifest}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(temp, paths.manifest);
}

/** Merge settings.json over the defaults; out-of-range values are clamped. */
export function normalizeSettings(input: unknown): VoiceSettings {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof VoiceSettings)[]) {
    const value = Number(source[key]);
    if (source[key] === undefined || !Number.isFinite(value)) continue;
    const [low, high] = SETTING_LIMITS[key];
    out[key] = Math.min(high, Math.max(low, key === "seed" ? Math.round(value) : value));
  }
  return out;
}

export function readSettings(name: string, root = process.cwd()): VoiceSettings {
  const { settings } = profilePaths(name, root);
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(settings, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export type ProfileListing = { name: string; built: boolean; active: boolean; manifest: VoiceManifest | null; recordings: number };

export function listProfiles(root = process.cwd()): ProfileListing[] {
  const dir = voicesRoot(root);
  if (!fs.existsSync(dir)) return [];
  const active = readActiveProfileName(root);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(entry.name))
    .map(entry => {
      const manifest = readManifest(entry.name, root);
      return {
        name: entry.name,
        built: manifest !== null && fs.existsSync(profilePaths(entry.name, root).conds),
        active: active === entry.name,
        manifest,
        recordings: listRecordings(entry.name, root).length,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ */
/* Active voice                                                        */
/* ------------------------------------------------------------------ */

function activeFile(root: string): string {
  return path.join(voicesRoot(root), "active.json");
}

export function readActiveProfileName(root = process.cwd()): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(activeFile(root), "utf8")) as { profile?: unknown };
    return typeof parsed.profile === "string" && parsed.profile ? parsed.profile : null;
  } catch {
    return null;
  }
}

/** `null` returns narration to the built-in Kokoro voice. */
export function setActiveProfile(name: string | null, root = process.cwd()): void {
  const file = activeFile(root);
  if (name === null) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ profile: validateProfileName(name) }, null, 2)}\n`, "utf8");
}

export type ActiveVoice =
  | { engine: "kokoro"; source: "default" | "SHOWCASE_VOICE" }
  | {
      engine: "clone";
      source: "SHOWCASE_VOICE" | "voices/active.json";
      name: string;
      manifest: VoiceManifest;
      settings: VoiceSettings;
      conds: string;
    };

/**
 * Which voice narrates this run. `SHOWCASE_VOICE` wins (`kokoro` or a profile
 * name), then `voices/active.json`, then Kokoro. A profile that was asked for
 * but is not built is an error, never a silent fallback: a video narrated by
 * the wrong voice is worse than a run that stops and says why.
 */
export function resolveActiveVoice(
  root = process.cwd(),
  env: NodeJS.ProcessEnv = process.env
): ActiveVoice {
  const fromEnv = env.SHOWCASE_VOICE?.trim();
  if (fromEnv && fromEnv.toLowerCase() === "kokoro") return { engine: "kokoro", source: "SHOWCASE_VOICE" };
  const name = fromEnv || readActiveProfileName(root);
  if (!name) return { engine: "kokoro", source: "default" };
  const source = fromEnv ? "SHOWCASE_VOICE" : "voices/active.json";
  const paths = profilePaths(name, root);
  const manifest = readManifest(name, root);
  if (!manifest || !fs.existsSync(paths.conds)) {
    throw new Error(
      `Voice profile "${name}" (from ${source}) is not built.\n` +
        `Build it with:  npm run voice:clone -- build ${name}\n` +
        `or clear the default voice with:  npm run voice:clone -- use none`
    );
  }
  return {
    engine: "clone",
    source,
    name,
    manifest,
    settings: { ...manifest.settings, ...readSettingsOverride(name, root) },
    conds: paths.conds,
  };
}

/** Only the keys present in settings.json, so the build's values stay the base. */
function readSettingsOverride(name: string, root: string): Partial<VoiceSettings> {
  const { settings } = profilePaths(name, root);
  if (!fs.existsSync(settings)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(settings, "utf8")) as Record<string, unknown>;
    const normalized = normalizeSettings(raw);
    return Object.fromEntries(
      (Object.keys(DEFAULT_SETTINGS) as (keyof VoiceSettings)[])
        .filter(key => raw[key] !== undefined)
        .map(key => [key, normalized[key]])
    );
  } catch {
    return {};
  }
}

export function describeVoice(voice: ActiveVoice, kokoroVoice: string): string {
  return voice.engine === "kokoro"
    ? `kokoro:${kokoroVoice}`
    : `clone:${voice.name} (${voice.manifest.engine}, similarity ${voice.manifest.selftest.similarity.toFixed(2)})`;
}
