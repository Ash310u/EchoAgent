import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { listProfiles } from "../voice-clone/profile.js";
import { listStyles } from "./style.js";
import { checkEngine, checkFormat, checkTone, createEpisode, formatTime, MAX_SPEAKERS, MIN_SPEAKERS, runEpisode, type EpisodeConfig, type Stage } from "./pipeline.js";
import { isUrl, MAX_DOCUMENT_BYTES } from "./source.js";
import { readJson } from "./store.js";
import { AI_VOICE } from "./voices.js";
import { removeEnvValue, saveEnvValue } from "../load-env.js";
import { checkGroqKey } from "./groq.js";

/**
 * The Podcast page of Voice Studio: start an episode, follow it, play it.
 * The server keeps one podcast job at a time; the Studio decides whether the
 * GPU is free.
 */

const DOCUMENT_EXTENSIONS = new Set([".pdf", ".pptx", ".docx", ".html", ".htm", ".txt", ".md"]);
const EPISODE_FILES = new Set(["podcast.mp3", "podcast.wav", "transcript.md", "timeline.json", "script.json"]);

export type PodcastJob = {
  id: number;
  folder: string;
  status: "running" | "done" | "failed";
  stage: Stage;
  done: number;
  total: number;
  log: string[];
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
};

let podcastJob: PodcastJob | null = null;
let nextId = 1;

export function podcastRunning(): boolean {
  return podcastJob?.status === "running";
}

const podcastsDir = (root: string) => path.join(root, "podcasts");
const uploadsDir = (root: string) => path.join(podcastsDir(root), "uploads");

/** A document name that is safe to store, or null when the type is not allowed. */
export function documentName(name: string): string | null {
  const base = path.basename(name).replace(/[^a-z0-9._-]+/gi, "_").replace(/^\.+/, "").slice(0, 80);
  return base && DOCUMENT_EXTENSIONS.has(path.extname(base).toLowerCase()) ? base : null;
}

/** Only a web address or a file uploaded through the page can be a source. */
export function resolvePageSource(source: string, root: string): string {
  if (isUrl(source)) return source;
  const name = source.startsWith("upload:") ? documentName(source.slice("upload:".length)) : null;
  const file = name ? path.join(uploadsDir(root), name) : "";
  if (!name || !fs.existsSync(file)) throw new Error("Upload a document or give a web address.");
  return file;
}

export function listEpisodes(root: string) {
  const dir = podcastsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "episode.json")))
    .map(entry => {
      const folder = path.join(dir, entry.name);
      const config = readJson<EpisodeConfig>(path.join(folder, "episode.json"));
      const timeline = readJson<{ title: string; durationMs: number }>(path.join(folder, "timeline.json"));
      const finished = fs.existsSync(path.join(folder, "podcast.mp3")) && timeline !== null;
      return {
        folder: entry.name,
        title: timeline?.title ?? null,
        source: config ? (isUrl(config.source) ? config.source : path.basename(config.source)) : "",
        voices: config?.voices ?? [],
        createdAt: config?.createdAt ?? "",
        duration: timeline ? formatTime(timeline.durationMs) : null,
        finished,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

type Helpers = {
  send: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  saveBody: (req: http.IncomingMessage, target: string, limit: number) => Promise<number>;
  safeJoin: (base: string, rel: string) => string | null;
  /** Throws when the GPU is busy; frees it otherwise. */
  claimGpu: () => Promise<void>;
};

function start(folder: string, root: string, claimGpu: () => Promise<void>): PodcastJob {
  if (podcastRunning()) throw new Error("An episode is already being made.");
  const job: PodcastJob = {
    id: nextId++,
    folder: path.basename(folder),
    status: "running",
    stage: "reading",
    done: 0,
    total: 0,
    log: [],
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  podcastJob = job;
  const log = (message: string) => {
    job.log.push(message);
    if (job.log.length > 400) job.log.shift();
  };
  void (async () => {
    try {
      await claimGpu();
      await runEpisode(folder, {
        root,
        log,
        stage: (stage, done, total) => {
          job.stage = stage;
          if (total !== undefined) job.total = total;
          if (done !== undefined) job.done = done;
        },
      });
      job.status = "done";
    } catch (error) {
      job.status = "failed";
      job.error = (error as Error).message;
      log(`✘ ${job.error}`);
    } finally {
      job.finishedAt = Date.now();
    }
  })();
  return job;
}

/** Handles the request when it belongs to the Podcast page; returns false otherwise. */
export async function handlePodcastRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  root: string,
  page: string,
  helpers: Helpers
): Promise<boolean> {
  const method = req.method ?? "GET";
  const { send } = helpers;

  if (method === "GET" && url.pathname === "/podcast") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(fs.readFileSync(page));
    return true;
  }

  if (method === "GET" && url.pathname === "/api/podcasts") {
    const voices = [
      ...listProfiles(root).filter(profile => profile.built).map(profile => ({ id: profile.name, label: `${profile.name} (your clone)` })),
      { id: AI_VOICE, label: "ai (built-in AI voice)" },
    ];
    send(res, 200, {
      voices,
      limits: { minSpeakers: MIN_SPEAKERS, maxSpeakers: MAX_SPEAKERS, documentMb: MAX_DOCUMENT_BYTES / 1024 / 1024 },
      groqReady: Boolean(process.env.GROQ_API_KEY?.trim()),
      groqKey: maskKey(process.env.GROQ_API_KEY),
      styles: listStyles(root),
      job: podcastJob,
      episodes: listEpisodes(root),
    });
    return true;
  }

  if (method === "POST" && url.pathname === "/api/podcast/groq-key") {
    const body = await helpers.readJson(req);
    const key = String(body.key ?? "").trim();
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) throw new Error("That does not look like a Groq API key. Keys start with gsk_.");
    const check = await checkGroqKey(key);
    if (check === "refused") throw new Error("Groq did not accept that key. Copy it again from console.groq.com/keys, or create a new one.");
    if (check === "unreachable") throw new Error("Could not reach Groq to check the key. Check your internet connection and try again.");
    saveEnvValue("GROQ_API_KEY", key, root);
    send(res, 200, { ok: true });
    return true;
  }

  if (method === "DELETE" && url.pathname === "/api/podcast/groq-key") {
    removeEnvValue("GROQ_API_KEY", root);
    send(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && url.pathname === "/api/podcast/upload") {
    const name = documentName(url.searchParams.get("file") ?? "");
    if (!name) {
      send(res, 400, { ok: false, error: `Use one of: ${[...DOCUMENT_EXTENSIONS].join(", ")}` });
      return true;
    }
    fs.mkdirSync(uploadsDir(root), { recursive: true });
    const bytes = await helpers.saveBody(req, path.join(uploadsDir(root), name), MAX_DOCUMENT_BYTES);
    send(res, 200, { ok: true, source: `upload:${name}`, bytes });
    return true;
  }

  if (method === "POST" && url.pathname === "/api/podcast") {
    const body = await helpers.readJson(req);
    if (podcastRunning()) throw new Error("An episode is already being made.");
    const minutes = Number(body.minutes ?? 5);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 30) throw new Error("Length must be 1 to 30 minutes.");
    const folder = createEpisode(
      {
        source: resolvePageSource(String(body.source ?? "").trim(), root),
        voices: (Array.isArray(body.voices) ? body.voices : []).map(String),
        names: (Array.isArray(body.names) ? body.names : []).map(String),
        minutes,
        tone: checkTone(body.tone),
        engine: checkEngine(body.engine),
        format: checkFormat(body.format, body.style ? String(body.style) : undefined),
        ...(body.style ? { style: String(body.style) } : {}),
      },
      root
    );
    const job = start(folder, root, helpers.claimGpu);
    send(res, 200, { ok: true, job: job.id, folder: job.folder });
    return true;
  }

  if (method === "POST" && url.pathname === "/api/podcast/resume") {
    const body = await helpers.readJson(req);
    const folder = helpers.safeJoin(podcastsDir(root), path.basename(String(body.folder ?? "")));
    if (!folder || !fs.existsSync(path.join(folder, "episode.json"))) throw new Error("Unknown episode.");
    const job = start(folder, root, helpers.claimGpu);
    send(res, 200, { ok: true, job: job.id });
    return true;
  }

  // Finished episode files, read-only.
  if (method === "GET" && url.pathname.startsWith("/podcasts/")) {
    const [, , folder = "", file = ""] = url.pathname.split("/").map(decodeURIComponent);
    const target = EPISODE_FILES.has(file) ? helpers.safeJoin(podcastsDir(root), path.join(path.basename(folder), file)) : null;
    if (!target || !fs.existsSync(target)) {
      send(res, 404, { ok: false, error: "not found" });
      return true;
    }
    const types: Record<string, string> = {
      ".mp3": "audio/mpeg", ".wav": "audio/wav", ".md": "text/markdown; charset=utf-8", ".json": "application/json; charset=utf-8",
    };
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
      ...(url.searchParams.has("download") ? { "Content-Disposition": `attachment; filename="${path.basename(folder)}-${file}"` } : {}),
    });
    fs.createReadStream(target).pipe(res);
    return true;
  }
  return false;
}

/** Enough of a key to recognise it (gsk_…1a2b), never the whole key. */
export function maskKey(key: string | undefined): string | null {
  const value = key?.trim();
  if (!value) return null;
  return value.length <= 12 ? "…" + value.slice(-2) : `${value.slice(0, 4)}…${value.slice(-4)}`;
}
