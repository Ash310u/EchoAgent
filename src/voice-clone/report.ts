import path from "node:path";
import { READINESS, SIMILARITY, type EvaluatedClip, type Readiness } from "./analysis.js";
import { profilePaths, type VoiceManifest } from "./profile.js";

/** Self-contained `profile/report.html`: open it in any browser. */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const LEVEL_LABEL: Record<Readiness["level"], string> = {
  insufficient: "Not enough yet",
  minimum: "Minimum: works",
  recommended: "Recommended quality",
  excellent: "Excellent",
};

const LEVEL_COLOR: Record<Readiness["level"], string> = {
  insufficient: "#c0392b",
  minimum: "#d68910",
  recommended: "#1e8449",
  excellent: "#117a65",
};

function bar(value: number, max: number, color: string): string {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return `<div class="bar"><span style="width:${pct.toFixed(1)}%;background:${color}"></span></div>`;
}

function audio(file: string, reportDir: string): string {
  const rel = path.relative(reportDir, file).split(path.sep).join("/");
  return `<audio controls preload="none" src="${escapeHtml(rel)}"></audio>`;
}

