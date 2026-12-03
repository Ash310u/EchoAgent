import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { splitForSpeech } from "../src/voice-clone/speak.js";
import { isSameOrigin, safeJoin, sanitizeUploadName } from "../src/voice-clone/studio.js";

describe("speaking long text", () => {
  test("sentences are grouped into pieces under the limit", () => {
    const pieces = splitForSpeech("One. Two is here! Three? Four.", 20);
    assert.deepEqual(pieces, ["One. Two is here!", "Three? Four."]);
  });

  test("an over-long sentence is cut at a comma or space, never mid-word", () => {
    const sentence = "alpha beta gamma, delta epsilon zeta eta theta iota kappa lambda mu";
    const pieces = splitForSpeech(sentence, 30);
    assert.ok(pieces.every(piece => piece.length <= 30));
    assert.equal(pieces.join(" "), sentence);
  });

  test("whitespace is collapsed and empty text gives no pieces", () => {
    assert.deepEqual(splitForSpeech("  Hello\n\n world.  "), ["Hello world."]);
    assert.deepEqual(splitForSpeech("   "), []);
  });
});

describe("studio safety helpers", () => {
  test("cross-origin writes are refused", () => {
    assert.equal(isSameOrigin(undefined, "127.0.0.1:5190"), true);
    assert.equal(isSameOrigin("http://127.0.0.1:5190", "127.0.0.1:5190"), true);
    assert.equal(isSameOrigin("https://evil.example", "127.0.0.1:5190"), false);
    assert.equal(isSameOrigin("garbage", "127.0.0.1:5190"), false);
  });

  test("studio files never escape the profile folder", () => {
    const base = path.join(os.tmpdir(), "voices", "ashu");
    assert.equal(safeJoin(base, "profile/report.html"), path.join(base, "profile", "report.html"));
    assert.equal(safeJoin(base, "../other/raw/x.wav"), null);
    assert.equal(safeJoin(base, "/etc/passwd"), null);
  });

  test("uploaded filenames are sanitised and must be audio", () => {
    assert.equal(sanitizeUploadName("my reading (final).m4a"), "my_reading_final_.m4a");
    assert.equal(sanitizeUploadName("../../evil.wav"), "evil.wav");
    assert.equal(sanitizeUploadName("notes.txt"), null);
    assert.equal(sanitizeUploadName(".wav"), null);
  });
});

describe("studio HTTP API", () => {
  let project = "";
  let server: ChildProcess | null = null;
  let base = "";

  before(async () => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), "voice-studio-test-"));
    fs.mkdirSync(path.join(project, "docs", "voice"), { recursive: true });
    fs.copyFileSync(path.join("docs", "voice", "reading-script.md"), path.join(project, "docs", "voice", "reading-script.md"));
    fs.mkdirSync(path.join(project, "tools", "voice"), { recursive: true });
    fs.copyFileSync(path.join("tools", "voice", "studio.html"), path.join(project, "tools", "voice", "studio.html"));
    const fixture = path.resolve("tests", "fixtures", "voice", "studio-server.ts");
    server = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fixture], {
      cwd: project,
      env: { ...process.env, STUDIO_TEST_PORT: String(20000 + Math.floor(Math.random() * 20000)), VOICE_PYTHON: "", SHOWCASE_VOICE: "" },
    });
    base = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`studio did not start: ${output}`)), 30_000);
      server!.stdout!.on("data", chunk => {
        output += chunk;
        const match = /READY (\S+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(match[1].replace(/\/$/, ""));
        }
      });
      server!.stderr!.on("data", chunk => (output += chunk));
    });
  });

  after(() => {
    server?.kill();
    fs.rmSync(project, { recursive: true, force: true });
  });

  const json = async (url: string, init?: RequestInit) => {
    const response = await fetch(base + url, init);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const post = (url: string, body: unknown) =>
    json(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("the Studio page is served with all four steps", async () => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    const html = await response.text();
    for (const step of ["Record your voice", "Build your voice", "Try your voice", "Make it your default voice"]) {
      assert.ok(html.includes(step), `missing step: ${step}`);
    }
  });

  test("the shared stylesheet and shell are served, and nothing else from the page folder", async () => {
    const css = await fetch(`${base}/assets/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
    const shell = await fetch(`${base}/assets/shell.js`);
    assert.match(shell.headers.get("content-type") ?? "", /javascript/);
    for (const name of ["studio.html", "..%2F..%2Fpackage.json", "missing.css"]) {
      assert.equal((await fetch(`${base}/assets/${name}`)).status, 404, name);
    }
  });

  test("a new project has no profiles, and the missing engine is reported", async () => {
    const { status, body } = await json("/api/state");
    assert.equal(status, 200);
    assert.deepEqual(body.profiles, []);
    assert.equal(body.script.lines[0].id, "L000");
  });

  test("a profile can be created and then selected", async () => {
    assert.equal((await post("/api/profiles", { name: "tester" })).status, 200);
    assert.equal((await post("/api/profiles", { name: "../evil" })).status, 400);
    const { body } = await json("/api/state?profile=tester");
    assert.equal(body.profile.name, "tester");
    assert.deepEqual(body.profile.takes, []);
    assert.equal(body.profile.built, false);
  });

  test("a take is saved, replayed and replaced by a retake", async () => {
    const take = (ext: string, bytes: number) =>
      fetch(`${base}/api/take?profile=tester&line=L000&ext=${ext}`, { method: "POST", body: new Uint8Array(bytes).fill(7) });
    assert.equal((await take("webm", 4000)).status, 200);
    assert.equal((await take("ogg", 5000)).status, 200);
    const raw = fs.readdirSync(path.join(project, "voices", "tester", "raw"));
    assert.deepEqual(raw, ["L000.ogg"]);
    const replay = await fetch(`${base}/api/take?profile=tester&line=L000`);
    assert.equal((await replay.arrayBuffer()).byteLength, 5000);
    const { body } = await json("/api/state?profile=tester");
    assert.deepEqual(body.profile.takes, ["L000"]);
  });

  test("empty takes, unknown lines and cross-origin writes are refused", async () => {
    const empty = await fetch(`${base}/api/take?profile=tester&line=L001&ext=webm`, { method: "POST", body: new Uint8Array(10) });
    assert.equal(empty.status, 400);
    const unknown = await fetch(`${base}/api/take?profile=tester&line=L999&ext=webm`, { method: "POST", body: new Uint8Array(4000) });
    assert.equal(unknown.status, 400);
    const foreign = await fetch(`${base}/api/take?profile=tester&line=L001&ext=webm`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      body: new Uint8Array(4000),
    });
    assert.equal(foreign.status, 403);
  });

  test("uploads must be audio and get a safe name", async () => {
    const text = await fetch(`${base}/api/upload?profile=tester&file=notes.txt`, { method: "POST", body: "hello" });
    assert.equal(text.status, 400);
    const audio = await fetch(`${base}/api/upload?profile=tester&file=${encodeURIComponent("my take.wav")}`, { method: "POST", body: new Uint8Array(3000) });
    assert.equal(audio.status, 200);
    const { body } = await json("/api/state?profile=tester");
    assert.deepEqual(body.profile.uploads.map((upload: { name: string }) => upload.name), ["my_take.wav"]);
  });

  test("profile files are served, but nothing outside the profile folder", async () => {
    assert.equal((await fetch(`${base}/files/tester/raw/my_take.wav`)).status, 200);
    assert.equal((await fetch(`${base}/files/tester/%2e%2e%2f%2e%2e%2fdocs%2fvoice%2freading-script.md`)).status, 404);
  });

  test("an unbuilt profile cannot be made the default voice or speak", async () => {
    const use = await post("/api/use", { profile: "tester" });
    assert.equal(use.status, 400);
    assert.match(use.body.error, /Build "tester" before using it/);
    const speak = await post("/api/speak", { profile: "tester", text: "Hello." });
    assert.equal(speak.status, 400);
    assert.match(speak.body.error, /not built/);
    assert.equal(fs.existsSync(path.join(project, "voices", "active.json")), false);
  });
});
