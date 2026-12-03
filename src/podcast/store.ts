import fs from "node:fs";
import path from "node:path";

/** JSON files that survive a crash half way through a write. */

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Return the saved result of a step, or run the step and save its result. */
export async function step<T>(file: string, run: () => Promise<T>): Promise<T> {
  const saved = readJson<T>(file);
  if (saved !== null) return saved;
  const value = await run();
  writeJson(file, value);
  return value;
}
