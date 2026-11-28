import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveVoicePython } from "../python.js";
import {
  assessReadiness,
  evaluateClips,
  gradeSimilarity,
  selectEmbeddingClips,
  selectReferenceClips,
  type AnalyzedClip,
  type EvaluatedClip,
  type Readiness,
} from "./analysis.js";
import { lineSplitter, parseProtocolLine, toolboxScript } from "./engine.js";
import {
  ENGINE_ID,
  MANIFEST_SCHEMA,
  listRecordings,
  profilePaths,
  readManifest,
  readSettings,
  writeManifest,
  type SelftestSample,
  type VoiceManifest,
} from "./profile.js";
import { lineIdFromFilename, loadReadingScript, type ScriptLine } from "./reading-script.js";
import { renderReport } from "./report.js";

/**
 * `npm run voice:clone -- build <name>` (and `status <name>`, which stops
 * after the analysis):
 *
 *   1. convert every recording in raw/ to 24 kHz mono WAV (ffmpeg);
 *   2. transcribe, cut into line-sized clips and measure them (Python);
 *   3. match clips to script lines, gate quality, assess readiness (TS);
 *   4. stop with concrete advice when the recordings are not enough;
 *   5. assemble the reference voice from the best clips (ffmpeg);
 *   6. build the conditioning + averaged speaker embedding, then synthesize
 *      self-test sentences and score their similarity (Python);
 *   7. write voice.json and report.html.
 */

