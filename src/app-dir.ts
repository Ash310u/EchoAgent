import path from "node:path";

/**
 * Where Voice Studio's own files live: the pages, the Python tools and the
 * reading script.
 *
 * Normally that is the project folder you run from, the same folder that holds
 * your voices. The packaged desktop app keeps its files in its (read-only)
 * install folder and your data in a separate folder, so it points
 * `VOICE_STUDIO_APP_DIR` at the install folder and runs from the data folder.
 */
export function appDir(root = process.cwd()): string {
  const dir = process.env.VOICE_STUDIO_APP_DIR?.trim();
  return dir ? path.resolve(dir) : root;
}
