import fs from "node:fs";
import path from "node:path";

/**
 * Minimal .env loader (no dependency).
 *
 * Reads `<cwd>/.env` once and sets any missing `process.env` entries from it.
 * Existing environment variables always win — a shell-exported value is never
 * overwritten by the file. Lines are `KEY=value`; blank lines and `#` comment
 * lines are ignored; surrounding quotes on values are stripped.
 *
 * This module must be imported BEFORE `src/config.ts` (and anything else that
 * reads `process.env` at module scope) so the file lands in time. In
 * `src/index.ts` it is the first import.
 */

let loaded = false;

export function loadEnvFile(
  cwd: string = process.cwd(),
  options: { force?: boolean } = {}
): void {
  if (loaded && !options.force) return;
  loaded = true;
  const file = path.join(cwd, ".env");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // No .env file — perfectly fine, everything may come from the shell.
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    // Strip one pair of surrounding quotes, if any.
    if (value.length >= 2) {
      const first = value.charAt(0);
      const last = value.charAt(value.length - 1);
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1);
      }
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

/**
 * Set `key=value` in `<cwd>/.env`, replacing an existing line for that key and
 * keeping every other line as it is, then apply it to `process.env`.
 */
export function saveEnvValue(key: string, value: string, cwd: string = process.cwd()): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid setting name: ${key}`);
  if (/[\r\n]/.test(value)) throw new Error("A setting must be on one line.");
  const file = path.join(cwd, ".env");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
  const pattern = new RegExp(`^\\s*${key}\\s*=`);
  const index = lines.findIndex(line => pattern.test(line));
  if (index >= 0) lines[index] = `${key}=${value}`;
  else {
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(`${key}=${value}`, "");
  }
  fs.writeFileSync(file, lines.join("\n"), { mode: 0o600 });
  process.env[key] = value;
}

/** Remove `key` from `<cwd>/.env` and from `process.env`, keeping every other line. */
export function removeEnvValue(key: string, cwd: string = process.cwd()): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid setting name: ${key}`);
  const file = path.join(cwd, ".env");
  if (fs.existsSync(file)) {
    const pattern = new RegExp(`^\\s*${key}\\s*=`);
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(line => !pattern.test(line));
    fs.writeFileSync(file, lines.join("\n"), { mode: 0o600 });
  }
  delete process.env[key];
}
