// Runs the real engine client against the fake worker in its own process,
// because the bug under test is the *process* exiting early.
import os from "node:os";
import path from "node:path";
import { CloneVoiceEngine } from "../../../src/voice-clone/engine.js";
import { DEFAULT_SETTINGS } from "../../../src/voice-clone/profile.js";

const worker = path.join(path.dirname(new URL(import.meta.url).pathname), "fake-worker.mjs");
const engine = new CloneVoiceEngine("fake", "unused", DEFAULT_SETTINGS, process.cwd(), {
  command: process.execPath,
  args: [worker],
});
await engine.start();
await engine.synthesize("hello", path.join(os.tmpdir(), `voice-lifecycle-${process.pid}.wav`));
console.log("synthesized");
await engine.close();
console.log("after-close");
