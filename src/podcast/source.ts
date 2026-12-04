import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveVoicePython } from "../python.js";
import { cleanDocumentText, MAX_SOURCE_CHARS } from "./text.js";
import { appDir } from "../app-dir.js";

/** Loads what the episode is about: a local file or a web address. */

export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
const MIN_SOURCE_CHARS = 400;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export type SourceDocument = {
  /** The file name or address the text came from. */
  origin: string;
  kind: string;
  title: string;
  text: string;
  /** True when the document was longer than the limit and was cut. */
  truncated: boolean;
};

export function isUrl(source: string): boolean {
  return /^https?:\/\//i.test(source);
}

/** arXiv abstract pages only hold a summary: use the full paper instead. */
export function resolvePaperUrl(source: string): string {
  const url = new URL(source);
  if (/^(www\.|export\.)?arxiv\.org$/i.test(url.hostname)) {
    const match = url.pathname.match(/^\/abs\/(.+?)\/?$/);
    if (match) return `https://arxiv.org/pdf/${match[1]}`;
  }
  return url.toString();
}

async function download(source: string, target: string): Promise<void> {
  const response = await fetch(resolvePaperUrl(source), {
    headers: { "User-Agent": "podcast-studio/1.0" },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) throw new Error(`Could not download ${source} (HTTP ${response.status}).`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_DOCUMENT_BYTES) throw new Error("The document is too large (limit 50 MB).");
    chunks.push(chunk);
  }
  fs.writeFileSync(target, Buffer.concat(chunks));
}

type Extracted = { kind: string; title: string; text: string };

function extract(file: string, root: string): Promise<Extracted> {
  const python = resolveVoicePython(root);
  const script = path.join(appDir(root), "tools", "python", "extract_document.py");
  return new Promise((resolve, reject) => {
    execFile(
      python.command,
      // -I: never import Python files that sit next to an untrusted document.
      [...python.baseArgs, "-I", script, file],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(`Could not read the document: ${(stderr || error.message).slice(-500)}`));
        const result = JSON.parse(stdout) as Extracted & { error?: string };
        if (result.error) return reject(new Error(`Could not read the document: ${result.error}`));
        resolve(result);
      }
    );
  });
}

export async function loadSource(source: string, root = process.cwd()): Promise<SourceDocument> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-source-"));
  try {
    let file = path.resolve(source);
    if (isUrl(source)) {
      file = path.join(scratch, "document");
      await download(source, file);
    } else if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`File not found: ${source}`);
    } else if (fs.statSync(file).size > MAX_DOCUMENT_BYTES) {
      throw new Error("The document is too large (limit 50 MB).");
    }
    const extracted = await extract(file, root);
    const text = cleanDocumentText(extracted.text);
    if (text.length < MIN_SOURCE_CHARS) {
      throw new Error(
        `Only ${text.length} characters of text were found, which is too little for an episode. ` +
          "A scanned PDF holds pictures of text: run text recognition (OCR) on it first."
      );
    }
    return {
      origin: isUrl(source) ? source : path.basename(file),
      kind: extracted.kind,
      title: extracted.title,
      text: text.slice(0, MAX_SOURCE_CHARS),
      truncated: text.length > MAX_SOURCE_CHARS,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
