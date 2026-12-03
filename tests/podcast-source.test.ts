import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { resolveVoicePython } from "../src/python.js";
import { isUrl, resolvePaperUrl } from "../src/podcast/source.js";
import { chunkText, cleanDocumentText } from "../src/podcast/text.js";

describe("document text", () => {
  test("joins hyphenated lines and removes page numbers", () => {
    assert.equal(cleanDocumentText("The trans-\nformer model.\n12\nNext page."), "The transformer model.\n\nNext page.");
  });

  test("drops the reference list but keeps the appendix", () => {
    const body = "Body text. ".repeat(20).trim();
    const cleaned = cleanDocumentText(`${body}\nReferences\n[1] Someone, 2017.\nAppendix A\nMore results.`);
    assert.ok(!cleaned.includes("Someone"));
    assert.ok(cleaned.endsWith("Appendix A\nMore results."));
  });

  test("an early mention of references is kept", () => {
    const text = `References\n${"Body text. ".repeat(20).trim()}`;
    assert.equal(cleanDocumentText(text), text);
  });

  test("parts stay under the limit and lose no words", () => {
    const text = Array.from({ length: 300 }, (_, i) => `Sentence number ${i}.`).join(" ");
    const parts = chunkText(text, 500);
    assert.ok(parts.every(part => part.length <= 500));
    assert.equal(parts.join(" "), text);
    assert.equal(chunkText("x".repeat(1200), 500).join(""), "x".repeat(1200));
  });
});

describe("document addresses", () => {
  test("arXiv abstract pages become the full paper", () => {
    assert.equal(resolvePaperUrl("https://arxiv.org/abs/1706.03762"), "https://arxiv.org/pdf/1706.03762");
    assert.equal(resolvePaperUrl("https://example.org/abs/1"), "https://example.org/abs/1");
  });

  test("only http and https count as addresses", () => {
    assert.equal(isUrl("https://example.org/paper.pdf"), true);
    assert.equal(isUrl("paper.pdf"), false);
    assert.equal(isUrl("file:///etc/passwd"), false);
  });
});

function enginePython(): string | null {
  try {
    return resolveVoicePython().command;
  } catch {
    return null;
  }
}
const python = enginePython();

describe("document extractor", { skip: python ? false : "voice engine not installed (.venv-voice)" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podcast-extract-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  function extract(name: string, content: string | Buffer): Record<string, string> {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return run(file);
  }
  function run(file: string): Record<string, string> {
    const script = path.resolve("tools", "python", "extract_document.py");
    const result = spawnSync(python!, ["-I", script, file], { encoding: "utf8" });
    return JSON.parse(result.stdout) as Record<string, string>;
  }
  /** Build an Office-style archive out of named XML parts. */
  function archive(name: string, parts: Record<string, string>): string {
    const file = path.join(dir, name);
    const code =
      "import json,sys,zipfile\n" +
      "with zipfile.ZipFile(sys.argv[1],'w') as z:\n" +
      "    [z.writestr(k,v) for k,v in json.loads(sys.argv[2]).items()]";
    assert.equal(spawnSync(python!, ["-I", "-c", code, file, JSON.stringify(parts)]).status, 0);
    return file;
  }

  test("HTML keeps the article and skips scripts and navigation", () => {
    const result = extract("page", "<!doctype html><html><head><title>A page</title><script>bad()</script></head><body><nav>Menu</nav><p>Hello\nthere</p></body></html>");
    assert.equal(result.kind, "html");
    assert.equal(result.title, "A page");
    assert.match(result.text, /Hello there/);
    assert.doesNotMatch(result.text, /bad|Menu/);
  });

  test("PowerPoint slides follow the presentation order and include notes", () => {
    const ns = 'xmlns:a="urn:a" xmlns:p="urn:p" xmlns:r="urn:r"';
    const slide = (text: string) => `<p:sld ${ns}><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
    const file = archive("deck.pptx", {
      "ppt/presentation.xml": `<p:presentation ${ns}><p:sldId id="1" r:id="rB"/><p:sldId id="2" r:id="rA"/></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": '<R><X Id="rA" Target="slides/slide1.xml"/><X Id="rB" Target="slides/slide2.xml"/></R>',
      "ppt/slides/slide1.xml": slide("Shown second"),
      "ppt/slides/slide2.xml": slide("Shown first"),
      "ppt/slides/_rels/slide2.xml.rels": '<R><X Id="n" Type="x/notesSlide" Target="../notesSlides/notesSlide1.xml"/></R>',
      "ppt/notesSlides/notesSlide1.xml": slide("A speaker note"),
    });
    const result = run(file);
    assert.equal(result.kind, "pptx");
    assert.equal(result.text, "Slide 1\nShown first\nA speaker note\n\nSlide 2\nShown second");
  });

  test("Word paragraphs are read, and XML with a DTD is refused", () => {
    const body = '<w:document xmlns:w="urn:w"><w:p><w:r><w:t>One </w:t></w:r><w:r><w:t>line</w:t></w:r></w:p></w:document>';
    assert.equal(run(archive("a.docx", { "word/document.xml": body })).text, "One line");
    const bomb = `<!DOCTYPE x [<!ENTITY a "b">]>${body}`;
    assert.match(run(archive("b.docx", { "word/document.xml": bomb })).error, /unexpected XML/);
  });

  test("old Office files and unknown binary files give a clear error", () => {
    assert.match(extract("old.ppt", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0])).error, /\.pptx/);
    assert.match(extract("image.png", Buffer.from([0x89, 0x50, 0, 0, 1])).error, /unsupported/);
  });
});
