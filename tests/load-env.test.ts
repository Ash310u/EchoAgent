import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeEnvValue, saveEnvValue } from "../src/load-env.js";

test("saveEnvValue replaces one setting and keeps the rest of .env", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  const saved = process.env.VS_TEST_KEY;
  try {
    fs.writeFileSync(path.join(dir, ".env"), "# comment\nVS_TEST_KEY=old\nOTHER=1\n");
    saveEnvValue("VS_TEST_KEY", "new", dir);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), "# comment\nVS_TEST_KEY=new\nOTHER=1\n");
    assert.equal(process.env.VS_TEST_KEY, "new");

    fs.rmSync(path.join(dir, ".env"));
    saveEnvValue("VS_TEST_KEY", "fresh", dir);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), "VS_TEST_KEY=fresh\n");
    assert.throws(() => saveEnvValue("VS_TEST_KEY", "a\nB=c", dir));
  } finally {
    if (saved === undefined) delete process.env.VS_TEST_KEY;
    else process.env.VS_TEST_KEY = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("removeEnvValue drops one setting and keeps the rest of .env", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  const saved = process.env.VS_TEST_KEY;
  try {
    fs.writeFileSync(path.join(dir, ".env"), "# comment\nVS_TEST_KEY=old\nOTHER=1\n");
    process.env.VS_TEST_KEY = "old";
    removeEnvValue("VS_TEST_KEY", dir);
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), "# comment\nOTHER=1\n");
    assert.equal(process.env.VS_TEST_KEY, undefined);
    fs.rmSync(path.join(dir, ".env"));
    removeEnvValue("VS_TEST_KEY", dir);
    assert.equal(fs.existsSync(path.join(dir, ".env")), false);
  } finally {
    if (saved === undefined) delete process.env.VS_TEST_KEY;
    else process.env.VS_TEST_KEY = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
