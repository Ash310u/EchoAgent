import "../load-env.js";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { resolveVoicePython } from "../python.js";
import { READINESS, type Readiness } from "./analysis.js";
import { BuildBlockedError, analyzeRecordings, buildProfile } from "./build.js";
import { closeCloneEngine, closeCloneEngines } from "./engine.js";
import { handlePodcastRoute, podcastRunning } from "../podcast/studio-routes.js";
import {
  AUDIO_EXTENSIONS,
  DEFAULT_SETTINGS,
  listProfiles,
  normalizeSettings,
  profilePaths,
  readActiveProfileName,
  readManifest,
  readSettings,
  setActiveProfile,
  validateProfileName,
} from "./profile.js";
import { defaultReadingScriptPath, lineIdFromFilename, loadReadingScript, summarizeScript, WORDS_PER_MINUTE } from "./reading-script.js";
import { MAX_SPEAK_CHARS, speakText } from "./speak.js";
import { appDir } from "../app-dir.js";

/**
 * Voice Studio: the whole voice-cloning flow in one local web page.
 *
 *   npm run voice:studio
 *
 * Record (line by line, or upload files) → Build (one button, live log,
 * readiness + similarity) → Try your voice (type text, play, download) →
 * Make it the default voice. The CLI (`voice:clone`) drives the same code.
 *
 * Safety: listens on 127.0.0.1 only, refuses cross-origin writes, and only
 * serves files from inside a profile folder.
 */

const PAGE_DIR = path.join(appDir(), "tools", "voice");
const PAGE = path.join(PAGE_DIR, "studio.html");
const PODCAST_PAGE = path.join(PAGE_DIR, "podcast.html");
/** Static files every page shares, by URL name: a fixed list, never a path from the request. */
const ASSETS: Record<string, { file: string; type: string }> = {
  "app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  "shell.js": { file: "shell.js", type: "text/javascript; charset=utf-8" },
  "icon.svg": { file: "icon.svg", type: "image/svg+xml" },
};
const MAX_TAKE_BYTES = 60 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const TAKE_EXTENSIONS = new Set(["webm", "ogg", "wav", "m4a", "mp4"]);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

/** Same-origin check for state-changing requests. */
export function isSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Resolve `rel` inside `base`; null when it would escape it. */
export function safeJoin(base: string, rel: string): string | null {
  const target = path.resolve(base, rel);
  return target === base || target.startsWith(base + path.sep) ? target : null;
}

/** Keep an uploaded filename usable and harmless. */
export function sanitizeUploadName(name: string): string | null {
  const base = path.basename(name).replace(/[^a-z0-9._-]+/gi, "_").replace(/^\.+/, "").slice(0, 80);
  const ext = path.extname(base).toLowerCase();
  return base && AUDIO_EXTENSIONS.includes(ext) ? base : null;
}

export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(command as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {
    /* the URL is printed anyway */
  }
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error("request too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

/** Stream a request body to disk, enforcing a size limit. */
async function saveBody(req: http.IncomingMessage, target: string, limit: number): Promise<number> {
  const temp = `${target}.part`;
  let size = 0;
  try {
    await pipeline(
      req,
      async function* (source) {
        for await (const chunk of source) {
          size += (chunk as Buffer).length;
          if (size > limit) throw new Error(`file too large (limit ${Math.round(limit / 1024 / 1024)} MB)`);
          yield chunk;
        }
      },
      fs.createWriteStream(temp)
    );
    fs.renameSync(temp, target);
    return size;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Environment check (cached)                                          */
/* ------------------------------------------------------------------ */

type EngineStatus = { ready: boolean; detail: string; gpu: string | null; checking: boolean };
let engineStatus: EngineStatus = { ready: false, detail: "checking…", gpu: null, checking: true };

function checkEngine(): void {
  let python: string;
  try {
    python = resolveVoicePython().command;
  } catch {
    engineStatus = {
      ready: false,
      detail: process.env.VOICE_STUDIO_DESKTOP === "1"
        ? "The voice engine is not set up yet. Choose Help → Set Up Voice Engine in the menu."
        : "The voice engine is not installed. Run install/voice.sh (Linux/macOS) or install\\voice.bat (Windows) once.",
      gpu: null,
      checking: false,
    };
    return;
  }
  const child = spawn(python, [
    "-c",
    "import torch;print(torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')",
  ], { windowsHide: true });
  let out = "";
  child.stdout.on("data", chunk => (out += chunk));
  child.on("close", () => {
    const gpu = out.trim().split("\n").pop() || null;
    engineStatus = {
      ready: true,
      detail: gpu ? `GPU: ${gpu}` : "CPU only (works, slower)",
      gpu,
      checking: false,
    };
  });
  child.on("error", () => {
    engineStatus = { ready: true, detail: "engine installed", gpu: null, checking: false };
  });
}

/* ------------------------------------------------------------------ */
/* Background jobs (one at a time)                                     */
/* ------------------------------------------------------------------ */

type Job = {
  id: number;
  kind: "build" | "check";
  profile: string;
  status: "running" | "done" | "blocked" | "failed";
  log: string[];
  readiness: Readiness | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
};

let job: Job | null = null;
let nextJobId = 1;
/** Speak requests in progress; an episode waits until there are none. */
let speaking = 0;

function startJob(kind: Job["kind"], profile: string): Job {
  if (job?.status === "running") throw new Error(`A ${job.kind} of "${job.profile}" is already running.`);
  if (podcastRunning()) throw new Error("An episode is being made; build when it is finished.");
  const current: Job = {
    id: nextJobId++,
    kind,
    profile,
    status: "running",
    log: [],
    readiness: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  job = current;
  const log = (message: string) => {
    current.log.push(message);
    if (current.log.length > 400) current.log.shift();
  };
  void (async () => {
    try {
      if (kind === "check") {
        const analysis = await analyzeRecordings(profile, log);
        current.readiness = analysis.readiness;
        current.status = analysis.readiness.buildable ? "done" : "blocked";
      } else {
        // Free the GPU: a loaded speaking engine and a build would not both fit.
        await closeCloneEngine(profile);
        const manifest = await buildProfile(profile, log);
        current.readiness = manifest.readiness;
        current.status = "done";
        log(`Done. Self-test similarity ${manifest.selftest.similarity.toFixed(3)} (${manifest.selftest.grade}).`);
      }
    } catch (error) {
      if (error instanceof BuildBlockedError) {
        current.readiness = error.readiness;
        current.status = "blocked";
      } else {
        current.status = "failed";
        current.error = (error as Error).message;
        log(`✘ ${(error as Error).message}`);
      }
    } finally {
      current.finishedAt = Date.now();
    }
  })();
  return current;
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

function lastAnalysis(name: string): Readiness | null {
  try {
    const file = path.join(profilePaths(name).work, "analysis.json");
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { readiness: Readiness }).readiness;
  } catch {
    return null;
  }
}

function fileUrl(name: string, file: string): string {
  const rel = path.relative(profilePaths(name).dir, file).split(path.sep).join("/");
  return `/files/${encodeURIComponent(name)}/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

function profileState(name: string) {
  const paths = profilePaths(name);
  const files = fs.existsSync(paths.raw) ? fs.readdirSync(paths.raw).sort() : [];
  const takes: string[] = [];
  const uploads: { name: string; bytes: number; url: string }[] = [];
  for (const file of files) {
    if (!AUDIO_EXTENSIONS.includes(path.extname(file).toLowerCase())) continue;
    const id = lineIdFromFilename(file);
    if (id) takes.push(id);
    else {
      const full = path.join(paths.raw, file);
      uploads.push({ name: file, bytes: fs.statSync(full).size, url: fileUrl(name, full) });
    }
  }
  const manifest = readManifest(name);
  const built = manifest !== null && fs.existsSync(paths.conds);
  const outputs = fs.existsSync(paths.tests)
    ? fs
        .readdirSync(paths.tests)
        .filter(file => file.startsWith("studio-") && file.endsWith(".wav"))
        .sort()
        .reverse()
        .slice(0, 8)
        .map(file => ({ name: file, url: fileUrl(name, path.join(paths.tests, file)) }))
    : [];
  return {
    name,
    takes,
    uploads,
    built,
    manifest: manifest
      ? {
          ...manifest,
          selftest: {
            ...manifest.selftest,
            samples: manifest.selftest.samples.map(sample => ({ ...sample, url: fileUrl(name, sample.file) })),
          },
        }
      : null,
    referenceUrl: built ? fileUrl(name, path.join(paths.profile, "reference.wav")) : null,
    reportUrl: fs.existsSync(paths.report) ? fileUrl(name, paths.report) : null,
    analysis: lastAnalysis(name),
    settings: readSettings(name),
    outputs,
  };
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

export async function startStudio(port = Number(process.env.VOICE_STUDIO_PORT ?? process.env.VOICE_RECORDER_PORT ?? 5190)): Promise<string> {
  const lines = loadReadingScript();
  const knownLines = new Set(lines.map(line => line.id));
  checkEngine();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";
      if (method !== "GET" && !isSameOrigin(req.headers.origin, req.headers.host)) {
        send(res, 403, { ok: false, error: "cross-origin request refused" });
        return;
      }

      if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(fs.readFileSync(PAGE));
        return;
      }

      // The shared stylesheet and shell script of every page.
      if (method === "GET" && url.pathname.startsWith("/assets/")) {
        const asset = ASSETS[url.pathname.slice("/assets/".length)];
        if (!asset) {
          send(res, 404, { ok: false, error: "not found" });
          return;
        }
        res.writeHead(200, { "Content-Type": asset.type, "Cache-Control": "no-store" });
        res.end(fs.readFileSync(path.join(PAGE_DIR, asset.file)));
        return;
      }

      // Profile files (recordings, self-test audio, outputs, report), read-only.
      if (
        await handlePodcastRoute(req, res, url, process.cwd(), PODCAST_PAGE, {
          send,
          readJson,
          saveBody,
          safeJoin,
          claimGpu: async () => {
            if (job?.status === "running") throw new Error(`A ${job.kind} of "${job.profile}" is running; try again when it is finished.`);
            if (speaking > 0) throw new Error("A voice is speaking; try again in a moment.");
            // The episode loads its own engine with every voice; idle ones would not fit beside it.
            await closeCloneEngines();
          },
        })
      ) {
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/files/")) {
        const [, , rawName, ...rest] = url.pathname.split("/");
        const name = validateProfileName(decodeURIComponent(rawName ?? ""));
        const file = safeJoin(profilePaths(name).dir, rest.map(decodeURIComponent).join("/"));
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          send(res, 404, { ok: false, error: "not found" });
          return;
        }
        const ext = path.extname(file).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME[ext] ?? "application/octet-stream",
          "Cache-Control": "no-store",
          ...(url.searchParams.has("download") ? { "Content-Disposition": `attachment; filename="${path.basename(file)}"` } : {}),
        });
        fs.createReadStream(file).pipe(res);
        return;
      }

      if (method === "GET" && url.pathname === "/api/state") {
        const requested = url.searchParams.get("profile");
        const profiles = listProfiles().map(item => ({
          name: item.name,
          built: item.built,
          active: item.active,
          recordings: item.recordings,
          similarity: item.manifest?.selftest.similarity ?? null,
          grade: item.manifest?.selftest.grade ?? null,
        }));
        const selected = requested && profiles.some(item => item.name === requested) ? requested : null;
        send(res, 200, {
          engine: engineStatus,
          narrator: process.env.SHOWCASE_VOICE ? `SHOWCASE_VOICE=${process.env.SHOWCASE_VOICE}` : readActiveProfileName(),
          profiles,
          script: { lines, summary: summarizeScript(lines), wordsPerMinute: WORDS_PER_MINUTE, path: path.relative(process.cwd(), defaultReadingScriptPath()) },
          thresholds: { minimumMin: READINESS.minimumSec / 60, recommendedMin: READINESS.recommendedSec / 60, excellentMin: READINESS.excellentSec / 60 },
          limits: { speakChars: MAX_SPEAK_CHARS },
          job,
          profile: selected ? profileState(selected) : null,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/profiles") {
        const body = await readJson(req);
        const name = validateProfileName(String(body.name ?? "").trim());
        const paths = profilePaths(name);
        fs.mkdirSync(paths.raw, { recursive: true });
        fs.copyFileSync(defaultReadingScriptPath(), paths.readingScript);
        if (!fs.existsSync(paths.settings)) {
          fs.writeFileSync(paths.settings, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, "utf8");
        }
        send(res, 200, { ok: true, name });
        return;
      }

      const profileParam = url.searchParams.get("profile") ?? "";

      if (url.pathname === "/api/take") {
        const name = validateProfileName(profileParam);
        const line = url.searchParams.get("line") ?? "";
        if (!knownLines.has(line)) {
          send(res, 400, { ok: false, error: `unknown line ${line}` });
          return;
        }
        const raw = profilePaths(name).raw;
        fs.mkdirSync(raw, { recursive: true });
        const existing = fs.readdirSync(raw).filter(file => lineIdFromFilename(file) === line);
        if (method === "GET") {
          if (!existing.length) {
            send(res, 404, { ok: false, error: "no take yet" });
            return;
          }
          const file = path.join(raw, existing[existing.length - 1]);
          res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-store" });
          fs.createReadStream(file).pipe(res);
          return;
        }
        if (method === "DELETE") {
          for (const file of existing) fs.rmSync(path.join(raw, file), { force: true });
          send(res, 200, { ok: true });
          return;
        }
        if (method === "POST") {
          const ext = (url.searchParams.get("ext") ?? "webm").toLowerCase();
          if (!TAKE_EXTENSIONS.has(ext)) {
            send(res, 400, { ok: false, error: `unsupported format ${ext}` });
            return;
          }
          const target = path.join(raw, `${line}.${ext}`);
          const size = await saveBody(req, target, MAX_TAKE_BYTES);
          if (size < 1000) {
            fs.rmSync(target, { force: true });
            send(res, 400, { ok: false, error: "the take is empty: check the microphone" });
            return;
          }
          // A retake replaces the earlier take of the same line.
          for (const file of existing) if (path.join(raw, file) !== target) fs.rmSync(path.join(raw, file), { force: true });
          send(res, 200, { ok: true, bytes: size });
          return;
        }
      }

      if (url.pathname === "/api/upload") {
        const name = validateProfileName(profileParam);
        const file = sanitizeUploadName(url.searchParams.get("file") ?? "");
        if (!file) {
          send(res, 400, { ok: false, error: `unsupported file type; use ${AUDIO_EXTENSIONS.join(", ")}` });
          return;
        }
        const raw = profilePaths(name).raw;
        const target = path.join(raw, file);
        if (method === "POST") {
          fs.mkdirSync(raw, { recursive: true });
          const size = await saveBody(req, target, MAX_UPLOAD_BYTES);
          send(res, 200, { ok: true, name: file, bytes: size });
          return;
        }
        if (method === "DELETE") {
          fs.rmSync(target, { force: true });
          send(res, 200, { ok: true });
          return;
        }
      }

      if (method === "POST" && (url.pathname === "/api/build" || url.pathname === "/api/check")) {
        const name = validateProfileName(profileParam);
        const started = startJob(url.pathname === "/api/build" ? "build" : "check", name);
        send(res, 200, { ok: true, job: started.id });
        return;
      }

      if (method === "POST" && url.pathname === "/api/speak") {
        const body = await readJson(req);
        const name = validateProfileName(String(body.profile ?? ""));
        if (job?.status === "running" && job.kind === "build" && job.profile === name) {
          send(res, 409, { ok: false, error: "This voice is being rebuilt; try again when the build finishes." });
          return;
        }
        if (podcastRunning()) {
          send(res, 409, { ok: false, error: "An episode is being made and is using the voice engine; try again when it is finished." });
          return;
        }
        speaking += 1;
        let result: Awaited<ReturnType<typeof speakText>>;
        try {
          result = await speakText(name, String(body.text ?? ""), normalizeOverrides(body.settings));
        } finally {
          speaking -= 1;
        }
        send(res, 200, {
          ok: true,
          url: fileUrl(name, result.file),
          name: path.basename(result.file),
          durationSec: result.durationSec,
          generateSec: result.generateSec,
          pieces: result.pieces,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/settings") {
        const body = await readJson(req);
        const name = validateProfileName(String(body.profile ?? ""));
        const settings = normalizeSettings({ ...readSettings(name), ...(body.settings as object) });
        fs.writeFileSync(profilePaths(name).settings, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
        send(res, 200, { ok: true, settings });
        return;
      }

      if (method === "POST" && url.pathname === "/api/use") {
        const body = await readJson(req);
        const target = String(body.profile ?? "");
        if (target === "kokoro") setActiveProfile(null);
        else {
          const name = validateProfileName(target);
          if (!readManifest(name) || !fs.existsSync(profilePaths(name).conds)) {
            send(res, 400, { ok: false, error: `Build "${name}" before using it.` });
            return;
          }
          setActiveProfile(name);
        }
        send(res, 200, { ok: true, narrator: readActiveProfileName() });
        return;
      }

      send(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      if (!res.headersSent) send(res, 400, { ok: false, error: (error as Error).message });
      else res.end();
    }
  });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = port + attempt;
    const ok = await new Promise<boolean>(resolve => {
      server.once("error", () => resolve(false));
      server.listen(candidate, "127.0.0.1", () => resolve(true));
    });
    if (ok) return `http://127.0.0.1:${candidate}/`;
  }
  throw new Error(`No free port found from ${port} to ${port + 9}.`);
}

function normalizeOverrides(input: unknown): Partial<typeof DEFAULT_SETTINGS> {
  if (!input || typeof input !== "object") return {};
  const merged = normalizeSettings(input);
  const source = input as Record<string, unknown>;
  return Object.fromEntries(
    (Object.keys(DEFAULT_SETTINGS) as (keyof typeof DEFAULT_SETTINGS)[])
      .filter(key => source[key] !== undefined)
      .map(key => [key, merged[key]])
  );
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const profile = process.argv.slice(2).find(arg => !arg.startsWith("--"));
  startStudio()
    .then(url => {
      const target = profile ? `${url}?profile=${encodeURIComponent(profile)}` : url;
      console.log(`Voice Studio is running at ${target}`);
      console.log("Keep this window open while you use it. Press Ctrl+C to stop.");
      if (!process.argv.includes("--no-open")) openBrowser(target);
    })
    .catch(error => {
      console.error(`✘ ${(error as Error).message}`);
      process.exitCode = 1;
    });
}
