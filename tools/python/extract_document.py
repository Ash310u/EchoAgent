"""Print the text of one document as JSON: {"kind", "title", "text"}.

Documents are untrusted input (they may come from the internet). The caller
runs this file with `python -I`, the type is decided by the content and not
by the file name, nothing is unpacked to disk, and sizes are limited.
"""

import io
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from html.parser import HTMLParser

MAX_PART_BYTES = 20 * 1024 * 1024
MAX_PAGES = 300


def read_pdf(data):
    import pypdfium2

    pdf = pypdfium2.PdfDocument(data)
    pages = []
    for index in range(min(len(pdf), MAX_PAGES)):
        pages.append(pdf[index].get_textpage().get_text_bounded())
    title = (pdf.get_metadata_dict().get("Title") or "").strip()
    return title, "\n\n".join(pages)


def read_part(archive, name):
    if archive.getinfo(name).file_size > MAX_PART_BYTES:
        raise ValueError(f"{name} inside the document is too large")
    data = archive.read(name)
    # Office files never need a DTD; refusing one rules out entity expansion.
    if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
        raise ValueError("the document contains an unexpected XML declaration")
    return ET.fromstring(data)


def paragraphs(root):
    """Text of every paragraph; `p` and `t` mean the same in Word and PowerPoint."""
    lines = []
    for element in root.iter():
        if element.tag.endswith("}p"):
            line = "".join(node.text or "" for node in element.iter() if node.tag.endswith("}t")).strip()
            if line:
                lines.append(line)
    return lines


def read_pptx(archive):
    def numbered(folder, stem):
        pattern = re.compile(rf"ppt/{folder}/{stem}(\d+)\.xml$")
        found = [(int(m.group(1)), m.group(0)) for m in map(pattern.match, archive.namelist()) if m]
        return sorted(found)

    # File numbers can differ from the slide order, which presentation.xml holds.
    rels = read_part(archive, "ppt/_rels/presentation.xml.rels")
    targets = {rel.get("Id"): "ppt/" + rel.get("Target", "").replace("/ppt/", "") for rel in rels}
    order = []
    for node in read_part(archive, "ppt/presentation.xml").iter():
        if node.tag.endswith("}sldId"):
            rel_id = next((v for k, v in node.attrib.items() if k.endswith("}id")), None)
            if targets.get(rel_id) in archive.namelist():
                order.append(targets[rel_id])
    slides = order or [name for _, name in numbered("slides", "slide")]

    out = []
    for number, name in enumerate(slides[:MAX_PAGES], start=1):
        lines = paragraphs(read_part(archive, name))
        rel_name = name.replace("slides/", "slides/_rels/") + ".rels"
        if rel_name in archive.namelist():
            for rel in read_part(archive, rel_name):
                if rel.get("Type", "").endswith("/notesSlide"):
                    notes = "ppt/" + rel.get("Target", "").replace("../", "")
                    if notes in archive.namelist():
                        lines += [line for line in paragraphs(read_part(archive, notes)) if not line.isdigit()]
        if lines:
            out.append(f"Slide {number}\n" + "\n".join(lines))
    return "\n\n".join(out)


class PageText(HTMLParser):
    SKIP = {"script", "style", "noscript", "nav", "footer", "header", "svg", "form", "template"}
    BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "section", "article", "blockquote"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.title, self.skipping, self.in_title = [], "", 0, False

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skipping += 1
        elif tag == "title":
            self.in_title = True
        elif tag in self.BLOCK:
            self.parts.append("\n\n" if tag != "br" else "\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag == "title":
            self.in_title = False
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif not self.skipping:
            # Line breaks in HTML source are only spaces.
            self.parts.append(re.sub(r"\s+", " ", data))


def looks_like_html(text):
    head = text[:3000].lower()
    return "<!doctype html" in head or "<html" in head or ("<body" in head and "</" in head)


def extract(path):
    with open(path, "rb") as handle:
        data = handle.read()
    if b"%PDF-" in data[:1024]:
        title, text = read_pdf(data)
        return {"kind": "pdf", "title": title, "text": text}
    if data[:4] == b"PK\x03\x04":
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            if "ppt/presentation.xml" in names:
                return {"kind": "pptx", "title": "", "text": read_pptx(archive)}
            if "word/document.xml" in names:
                text = "\n\n".join(paragraphs(read_part(archive, "word/document.xml")))
                return {"kind": "docx", "title": "", "text": text}
        raise ValueError("this archive is not a PowerPoint (.pptx) or Word (.docx) file")
    if data[:4] == b"\xd0\xcf\x11\xe0":
        raise ValueError("old .ppt and .doc files are not supported: save the file as .pptx, .docx or PDF")
    if b"\x00" in data[:4096] and data[:2] not in (b"\xff\xfe", b"\xfe\xff"):
        raise ValueError("unsupported file type: use PDF, PPTX, DOCX, HTML, TXT or Markdown")
    encoding = "utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig"
    text = data.decode(encoding, errors="replace")
    if looks_like_html(text):
        page = PageText()
        page.feed(text)
        page.close()
        return {"kind": "html", "title": " ".join(page.title.split()), "text": "".join(page.parts)}
    return {"kind": "text", "title": "", "text": text}


if __name__ == "__main__":
    try:
        result = extract(sys.argv[1])
    except Exception as error:  # noqa: BLE001
        result = {"error": str(error) or type(error).__name__}
    json.dump(result, sys.stdout)
