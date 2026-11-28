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

export function renderReport(input: {
  name: string;
  clips: EvaluatedClip[];
  readiness: Readiness;
  manifest: VoiceManifest | null;
  root?: string;
}): string {
  const { name, clips, readiness, manifest } = input;
  const reportDir = path.dirname(profilePaths(name, input.root).report);
  const color = LEVEL_COLOR[readiness.level];
  const minutes = readiness.usableSec / 60;
  const referenceIds = new Set(manifest?.reference.clips ?? []);

  const advice = readiness.advice.length
    ? `<ul>${readiness.advice.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
    : "<p>Nothing to fix. 🎉</p>";

  const selftest = manifest
    ? `<h2>Self-test: does it sound like you?</h2>
<p>Overall similarity <b>${manifest.selftest.similarity.toFixed(3)}</b>, graded <b>${manifest.selftest.grade}</b>
(strong ≥ ${SIMILARITY.strong}, good ≥ ${SIMILARITY.good}, weak ≥ ${SIMILARITY.weak}).
Your own recordings agree with each other at ${manifest.embedding.recordingConsistency.toFixed(3)}. That is the ceiling.</p>
<table><tr><th>Sentence</th><th>Similarity</th><th>Listen</th></tr>
${manifest.selftest.samples
  .map(
    sample =>
      `<tr><td>${escapeHtml(sample.text)}</td><td>${sample.similarity.toFixed(3)}</td><td>${audio(sample.file, reportDir)}</td></tr>`
  )
  .join("\n")}
</table>
<h2>Reference voice (${manifest.reference.durationSec}s)</h2>
<p>${audio(path.join(reportDir, "reference.wav"), reportDir)}</p>`
    : "";

  const rows = clips
    .slice()
    .sort((a, b) => a.sourceFile.localeCompare(b.sourceFile) || a.startSec - b.startSec)
    .map(clip => {
      const status = clip.verdict.usable
        ? referenceIds.has(clip.id)
          ? '<span class="tag ref">reference</span>'
          : '<span class="tag ok">usable</span>'
        : '<span class="tag bad">rejected</span>';
      const notes = [...clip.verdict.rejections, ...clip.verdict.warnings].map(escapeHtml).join("; ");
      return `<tr><td>${status}</td><td>${escapeHtml(path.basename(clip.sourceFile))} @ ${clip.startSec.toFixed(1)}s</td>
<td>${clip.durationSec.toFixed(1)}s</td><td>${clip.metrics.snrDb.toFixed(0)} dB</td><td>${clip.verdict.score.toFixed(2)}</td>
<td>${escapeHtml(clip.match.lineIds.join(", "))}</td><td class="heard">${escapeHtml(clip.text)}</td><td>${notes}</td>
<td>${audio(clip.clipFile, reportDir)}</td></tr>`;
    })
    .join("\n");

