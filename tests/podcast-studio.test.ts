import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { documentName, listEpisodes, resolvePageSource } from "../src/podcast/studio-routes.js";

describe("podcast page safety", () => {
  test("uploaded document names are cleaned and limited to document types", () => {
    assert.equal(documentName("../../My Paper (v2).PDF"), "My_Paper_v2_.PDF");
    assert.equal(documentName("slides.pptx"), "slides.pptx");
    assert.equal(documentName("run.sh"), null);
    assert.equal(documentName(".pdf"), null);
  });

  test("the page can only use web addresses and its own uploads", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-page-"));
    try {
      fs.mkdirSync(path.join(root, "podcasts", "uploads"), { recursive: true });
      fs.writeFileSync(path.join(root, "podcasts", "uploads", "paper.pdf"), "%PDF-");
      assert.equal(resolvePageSource("https://arxiv.org/abs/1", root), "https://arxiv.org/abs/1");
      assert.equal(resolvePageSource("upload:paper.pdf", root), path.join(root, "podcasts", "uploads", "paper.pdf"));
      assert.throws(() => resolvePageSource("upload:../../etc/passwd", root), /Upload a document/);
      assert.throws(() => resolvePageSource("/etc/passwd", root), /Upload a document/);
      assert.throws(() => resolvePageSource("file:///etc/passwd", root), /Upload a document/);
      assert.throws(() => resolvePageSource("upload:missing.pdf", root), /Upload a document/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("episodes are listed newest first, finished or not", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-list-"));
    try {
      const make = (folder: string, createdAt: string, finished: boolean) => {
        const dir = path.join(root, "podcasts", folder);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "episode.json"), JSON.stringify({ source: "/x/paper.pdf", voices: ["ashu", "ai"], names: [], minutes: 5, createdAt }));
        if (finished) {
          fs.writeFileSync(path.join(dir, "podcast.mp3"), "");
          fs.writeFileSync(path.join(dir, "timeline.json"), JSON.stringify({ title: "Done one", durationMs: 65_000 }));
        }
      };
      make("old", "2026-12-01T00:00:00Z", true);
      make("new", "2026-12-02T00:00:00Z", false);
      fs.mkdirSync(path.join(root, "podcasts", "uploads"));
      const episodes = listEpisodes(root);
      assert.deepEqual(episodes.map(item => item.folder), ["new", "old"]);
      assert.deepEqual(episodes.map(item => item.finished), [false, true]);
      assert.equal(episodes[1].duration, "1:05");
      assert.equal(episodes[0].source, "paper.pdf");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
