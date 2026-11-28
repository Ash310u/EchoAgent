import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  QUALITY,
  READINESS,
  alignWords,
  assessReadiness,
  compressIdRanges,
  evaluateClip,
  evaluateClips,
  gradeSimilarity,
  matchClips,
  normalizeWords,
  numberToWords,
  selectEmbeddingClips,
  selectReferenceClips,
  spellNumbers,
  type AnalyzedClip,
  type AudioMetrics,
  type EvaluatedClip,
} from "../src/voice-clone/analysis.js";
import { parseReadingScript } from "../src/voice-clone/reading-script.js";

const SCRIPT = parseReadingScript(`
## Consent
L000 | My name is [say your name], and I am recording my own voice to create a voice profile for my videos.
## Part A
### A1
L001 | The birch canoe slid on the smooth planks.
L002 | Glue the sheet to the dark blue background.
L003 | Version two point zero landed on March fifteenth.
L004 | Wow.
## Part B
L201 | Today's repository is a command line tool that turns any website into clean, structured data.
`);

