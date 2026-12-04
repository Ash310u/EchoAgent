import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { appDir } from "../src/app-dir.js";
import { toolboxScript } from "../src/voice-clone/engine.js";
import { defaultReadingScriptPath } from "../src/voice-clone/reading-script.js";

test("app files come from the project folder unless VOICE_STUDIO_APP_DIR is set", () => {
  const saved = process.env.VOICE_STUDIO_APP_DIR;
  try {
    delete process.env.VOICE_STUDIO_APP_DIR;
    assert.equal(appDir("/data"), "/data");
    assert.equal(toolboxScript("/data"), path.join("/data", "tools", "python", "voice_clone.py"));

    process.env.VOICE_STUDIO_APP_DIR = "/opt/echoagent/app";
    assert.equal(appDir("/data"), path.resolve("/opt/echoagent/app"));
    assert.equal(toolboxScript("/data"), path.join(path.resolve("/opt/echoagent/app"), "tools", "python", "voice_clone.py"));
    assert.equal(defaultReadingScriptPath("/data"), path.join(path.resolve("/opt/echoagent/app"), "docs", "voice", "reading-script.md"));
  } finally {
    if (saved === undefined) delete process.env.VOICE_STUDIO_APP_DIR;
    else process.env.VOICE_STUDIO_APP_DIR = saved;
  }
});
