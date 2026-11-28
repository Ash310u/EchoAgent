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

