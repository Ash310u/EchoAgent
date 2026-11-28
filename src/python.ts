/**
 * Finds the Python interpreter of the voice engine environment.
 *
 * The voice-cloning engine (PyTorch + Chatterbox + faster-whisper) lives in a
 * project-local environment, `.venv-voice`, created by `npm run voice:setup`
 * (install/voice.sh, install/voice.bat). PyTorch needs Python 3.10–3.12, so
 * the installer brings its own Python through uv when it can.
 *
 * Resolution: `VOICE_PYTHON` → `.venv-voice` (POSIX layout, Windows layout).
 */
import path from "node:path";
import { spawnSync } from "node:child_process";

export type PythonSpec = {
  command: string;
  baseArgs: string[];
  /** Where this candidate came from, for diagnostics. */
  origin: "PYTHON env" | "repo .venv";
};

/**
 * Probing uses `find_spec`, not `import`: importing torch takes seconds and
 * would make every check slow.
 */
export const VOICE_PYTHON_MODULES = ["chatterbox", "faster_whisper", "soundfile", "librosa"];

function voiceCandidates(root: string): PythonSpec[] {
  const list: PythonSpec[] = [];
  if (process.env.VOICE_PYTHON) {
    list.push({ command: process.env.VOICE_PYTHON, baseArgs: [], origin: "PYTHON env" });
  }
  list.push({ command: path.join(root, ".venv-voice", "bin", "python"), baseArgs: [], origin: "repo .venv" });
  list.push({ command: path.join(root, ".venv-voice", "Scripts", "python.exe"), baseArgs: [], origin: "repo .venv" });
  return list;
}

let voiceCache: PythonSpec | null = null;

export function resolveVoicePython(root = process.cwd()): PythonSpec {
  if (voiceCache) return voiceCache;
  const code =
    "import importlib.util, sys; " +
    `sys.exit(0 if all(importlib.util.find_spec(m) for m in ${JSON.stringify(VOICE_PYTHON_MODULES)}) else 1)`;
  const failures: string[] = [];
  for (const spec of voiceCandidates(root)) {
    const result = spawnSync(spec.command, [...spec.baseArgs, "-c", code], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 20_000,
    });
    if (result.status === 0) {
      voiceCache = spec;
      return spec;
    }
    failures.push(`${spec.command}: ${result.error ? result.error.message : "engine modules missing"}`);
  }
  throw new Error(
    "The voice-cloning engine is not installed.\n" +
      "Install it once with:  npm run voice:setup\n" +
      "(or set VOICE_PYTHON to an interpreter that has chatterbox-tts and faster-whisper).\n" +
      `Tried:\n  - ${failures.join("\n  - ")}`
  );
}
