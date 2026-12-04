/**
 * Sets up the voice engine from inside the desktop app, the same steps as
 * install/voice.sh and install/voice.bat but without a terminal:
 *
 *   1. Python 3.11 in <data>/.venv-voice     (uv downloads Python itself)
 *   2. PyTorch, Chatterbox and faster-whisper (the CUDA build on Windows with an NVIDIA GPU)
 *   3. the voice and speech-recognition models
 *
 * Everything lands in the data folder, so deleting that folder removes it all.
 */
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const WINDOWS = process.platform === "win32";
const READY_MARK = ".echoagent-ready";

const venvDir = dataDir => path.join(dataDir, ".venv-voice");
const venvPython = dataDir => path.join(venvDir(dataDir), WINDOWS ? "Scripts" : "bin", WINDOWS ? "python.exe" : "python");

/** True once a setup has finished (or, for a project checkout, when its .venv-voice exists). */
function engineReady(dataDir, { requireMark = true } = {}) {
  if (!fs.existsSync(venvPython(dataDir))) return false;
  return !requireMark || fs.existsSync(path.join(venvDir(dataDir), READY_MARK));
}

function findUv(vendorDir) {
  const bundled = vendorDir && path.join(vendorDir, WINDOWS ? "uv.exe" : "uv");
  if (bundled && fs.existsSync(bundled)) return bundled;
  const probe = spawnSync(WINDOWS ? "where" : "which", ["uv"], { encoding: "utf8" });
  return probe.status === 0 ? probe.stdout.split(/\r?\n/)[0].trim() : null;
}

/** What this computer will use, for the setup screen. */
function describeHardware() {
  const nvidia = spawnSync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { encoding: "utf8", windowsHide: true });
  if (nvidia.status === 0 && nvidia.stdout.trim()) {
    const [name, mib] = nvidia.stdout.trim().split("\n")[0].split(",").map(part => part.trim());
    const gb = Math.round(Number(mib) / 1024);
    return {
      kind: gb >= 4 ? "nvidia" : "nvidia-small",
      name,
      detail: `${gb} GB video memory`,
      verdict: gb >= 4
        ? "EchoAgent will use your NVIDIA GPU. A voice builds in about a minute."
        : "EchoAgent will try your NVIDIA GPU and move to the processor if it runs out of memory.",
    };
  }
  const cpu = os.cpus()[0]?.model?.trim() ?? "your processor";
  if (process.platform === "darwin" && process.arch === "arm64") {
    return { kind: "apple", name: cpu, detail: "Apple Silicon", verdict: "EchoAgent will use the Apple GPU for your voice. Recording checks run on the processor." };
  }
  return {
    kind: "cpu",
    name: cpu,
    detail: `${os.cpus().length} threads · ${Math.round(os.totalmem() / 2 ** 30)} GB memory`,
    verdict: "No NVIDIA GPU found, so EchoAgent will run on the processor. Everything works; building a voice takes longer.",
  };
}

/** The steps the setup screen lists, in order. */
const STEPS = [
  { id: "python", label: "Python 3.11" },
  { id: "packages", label: "Voice engine (PyTorch, Chatterbox, faster-whisper)" },
  { id: "models", label: "Voice and speech-recognition models" },
];

/**
 * Run the setup. `report({ step, status, line })` receives progress:
 * status is "running", "done" or "failed"; `line` is a log line.
 * Returns a function that cancels the setup.
 */
function runSetup({ appDir, dataDir, vendorDir, env, report }) {
  let child = null;
  let cancelled = false;

  const run = (step, command, args, options = {}) =>
    new Promise((resolve, reject) => {
      if (cancelled) return reject(new Error("Setup was cancelled."));
      report({ step, line: `$ ${path.basename(command)} ${args.join(" ")}` });
      child = spawn(command, args, { cwd: dataDir, env, windowsHide: true, ...options });
      let tail = "";
      const onData = chunk => {
        const text = chunk.toString();
        tail = (tail + text).slice(-4000);
        for (const line of text.split(/\r?\n|\r/)) if (line.trim()) report({ step, line: line.trimEnd() });
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("error", reject);
      child.on("close", code => {
        child = null;
        if (cancelled) reject(new Error("Setup was cancelled."));
        else if (code === 0) resolve();
        else reject(new Error(`${path.basename(command)} stopped with exit code ${code}.\n${tail.slice(-1500)}`));
      });
    });

  const done = (async () => {
    const uv = findUv(vendorDir);
    if (!uv) throw new Error("uv was not found. It ships with the app; reinstall EchoAgent, or install uv from https://docs.astral.sh/uv/.");
    fs.mkdirSync(dataDir, { recursive: true });
    const python = venvPython(dataDir);
    const pip = (step, ...args) => run(step, uv, ["pip", "install", "--python", python, ...args]);

    report({ step: "python", status: "running" });
    if (!fs.existsSync(python)) await run("python", uv, ["venv", "--python", "3.11", venvDir(dataDir)]);
    report({ step: "python", status: "done" });

    report({ step: "packages", status: "running" });
    // Build helpers first: some engine dependencies need numpy at build time.
    await pip("packages", "setuptools<81", "wheel", "cython", "numpy>=1.24,<1.27");
    // PyPI's Windows PyTorch is CPU-only; the CUDA build makes an NVIDIA GPU usable.
    if (WINDOWS && describeHardware().kind.startsWith("nvidia")) {
      await pip("packages", "torch==2.6.0", "torchaudio==2.6.0", "--index-url", "https://download.pytorch.org/whl/cu124");
    }
    await pip("packages", "-r", path.join(appDir, "requirements-voice.txt"));
    report({ step: "packages", status: "done" });

    report({ step: "models", status: "running" });
    await run("models", python, [path.join(appDir, "tools", "python", "voice_clone.py"), "warmup"]);
    report({ step: "models", status: "done" });

    fs.writeFileSync(path.join(venvDir(dataDir), READY_MARK), JSON.stringify({ at: new Date().toISOString() }) + "\n");
  })();

  return {
    done,
    cancel() {
      cancelled = true;
      if (child) try { child.kill(); } catch { /* already gone */ }
    },
  };
}

module.exports = { STEPS, engineReady, describeHardware, runSetup, venvPython };
