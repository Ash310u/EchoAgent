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

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Voice profile: ${escapeHtml(name)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:1200px;margin:2rem auto;padding:0 1rem;color:#222}
h1{margin-bottom:.2rem}.badge{display:inline-block;padding:.3rem .8rem;border-radius:999px;color:#fff;font-weight:700}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem;margin:1rem 0}
.card{border:1px solid #ddd;border-radius:10px;padding:.8rem 1rem}.card b{font-size:1.4rem;display:block}
.bar{height:8px;background:#eee;border-radius:4px;overflow:hidden;margin-top:.4rem}.bar span{display:block;height:100%}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #eee;padding:.35rem;text-align:left;vertical-align:top}
.tag{padding:.1rem .45rem;border-radius:4px;font-size:12px;color:#fff}.ok{background:#1e8449}.ref{background:#2471a3}.bad{background:#c0392b}
.heard{max-width:320px;color:#555}audio{height:28px;width:220px}
</style></head><body>
<h1>Voice profile: ${escapeHtml(name)}</h1>
<p><span class="badge" style="background:${color}">${LEVEL_LABEL[readiness.level]}</span>
${manifest ? ` built ${escapeHtml(manifest.updatedAt)} on ${escapeHtml(manifest.device)}` : " (not built)"}</p>
<div class="grid">
<div class="card">Clean speech<b>${minutes.toFixed(1)} min</b>${bar(readiness.usableSec, READINESS.excellentSec, color)}
<small>minimum ${READINESS.minimumSec / 60} · recommended ${READINESS.recommendedSec / 60} · excellent ${READINESS.excellentSec / 60}</small></div>
<div class="card">Core lines<b>${Math.round(readiness.coreCoverage * 100)}%</b>${bar(readiness.coreCoverage, 1, color)}</div>
<div class="card">Extras (optional)<b>${Math.round(readiness.narrationCoverage * 100)}%</b>${bar(readiness.narrationCoverage, 1, color)}</div>
<div class="card">Consent line<b>${readiness.consent ? "✔ recorded" : "✘ missing"}</b></div>
</div>
<h2>What to do next</h2>
${advice}
${selftest}
<h2>Every clip (${clips.length})</h2>
<table><tr><th></th><th>Source</th><th>Length</th><th>SNR</th><th>Score</th><th>Lines</th><th>Heard</th><th>Notes</th><th>Listen</th></tr>
${rows}
</table>
</body></html>
`;
}
