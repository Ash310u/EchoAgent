/**
 * Download the programs the packaged desktop app ships with, so people do not
 * have to install them first:
 *
 *   uv       sets up Python and the voice engine on first launch
 *   ffmpeg   records, cleans and mixes audio
 *   ffprobe  reads audio lengths
 *
 *   node desktop/vendor.mjs [--platform linux|darwin|win32] [--arch x64|arm64]
 *
 * Files land in vendor/<platform>-<arch>/, which electron-builder copies into
 * the app's resources/vendor folder. Defaults to this computer's platform.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = name => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
};
const platform = arg("platform") ?? process.platform;
const arch = arg("arch") ?? process.arch;
const key = `${platform}-${arch}`;

const UV = "https://github.com/astral-sh/uv/releases/latest/download";
const BTBN = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";
const RIEDL = "https://ffmpeg.martin-riedl.de/redirect/latest/macos";

/** Where to get each program, and where it sits inside the archive. */
const SOURCES = {
  "linux-x64": [
    { url: `${UV}/uv-x86_64-unknown-linux-gnu.tar.gz`, files: { "uv-x86_64-unknown-linux-gnu/uv": "uv" } },
    {
      url: `${BTBN}/ffmpeg-master-latest-linux64-lgpl.tar.xz`,
      files: { "ffmpeg-master-latest-linux64-lgpl/bin/ffmpeg": "ffmpeg", "ffmpeg-master-latest-linux64-lgpl/bin/ffprobe": "ffprobe" },
    },
  ],
  "darwin-arm64": [
    { url: `${UV}/uv-aarch64-apple-darwin.tar.gz`, files: { "uv-aarch64-apple-darwin/uv": "uv" } },
    { url: `${RIEDL}/arm64/release/ffmpeg.zip`, files: { ffmpeg: "ffmpeg" } },
    { url: `${RIEDL}/arm64/release/ffprobe.zip`, files: { ffprobe: "ffprobe" } },
  ],
  "win32-x64": [
    { url: `${UV}/uv-x86_64-pc-windows-msvc.zip`, files: { "uv.exe": "uv.exe" } },
    {
      url: `${BTBN}/ffmpeg-master-latest-win64-lgpl.zip`,
      files: { "ffmpeg-master-latest-win64-lgpl/bin/ffmpeg.exe": "ffmpeg.exe", "ffmpeg-master-latest-win64-lgpl/bin/ffprobe.exe": "ffprobe.exe" },
    },
  ],
};

// On Windows, use the system tar.exe rather than Git's GNU tar, which cannot open .zip files.
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";

const sources = SOURCES[key];
if (!sources) {
  console.error(`No downloads for ${key}. Supported: ${Object.keys(SOURCES).join(", ")}`);
  process.exit(1);
}

const out = path.join(root, "vendor", key);
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), "echoagent-vendor-"));

try {
  for (const source of sources) {
    const wanted = Object.values(source.files);
    if (wanted.every(name => fs.existsSync(path.join(out, name)))) {
      console.log(`✓ ${wanted.join(", ")} already in vendor/${key}`);
      continue;
    }
    console.log(`↓ ${source.url}`);
    const response = await fetch(source.url, { redirect: "follow" });
    if (!response.ok) throw new Error(`${source.url}: HTTP ${response.status}`);
    const archive = path.join(work, path.basename(new URL(response.url).pathname) || "download");
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));

    const dir = fs.mkdtempSync(path.join(work, "x-"));
    // bsdtar (macOS, and Windows' own tar.exe) reads .zip too; GNU tar on Linux does not.
    if (archive.endsWith(".zip") && process.platform === "linux") execFileSync("unzip", ["-q", archive, "-d", dir]);
    else execFileSync(TAR, ["-xf", archive, "-C", dir]);

    for (const [inside, name] of Object.entries(source.files)) {
      const from = path.join(dir, inside);
      if (!fs.existsSync(from)) throw new Error(`${inside} is missing from ${source.url}`);
      fs.copyFileSync(from, path.join(out, name));
      fs.chmodSync(path.join(out, name), 0o755);
      console.log(`✓ vendor/${key}/${name}`);
    }
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
