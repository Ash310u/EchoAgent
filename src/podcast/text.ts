/** Cleaning and splitting of document text before it goes to the model. */

/** Keeps a very long document from using up a whole day's token allowance. */
export const MAX_SOURCE_CHARS = 120_000;

/**
 * Remove what the episode never needs: hyphenated line breaks, page numbers
 * and the reference list.
 */
export function cleanDocumentText(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    // pdfium marks a hyphenated line break with U+FFFE or U+0002.
    .replace(/[￾\u0002]\n?/g, "")
    .replace(/[\u0000-\u0008\u000B-\u001F­]/g, "")
    .replace(/([a-z])-\n([a-z])/g, "$1$2")
    .replace(/^[ \t]*\d{1,4}[ \t]*$/gm, "")
    .replace(/[ \t ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return dropReferences(text);
}

/** Cut a reference list in the second half, but keep an appendix after it. */
function dropReferences(text: string): string {
  const heading = /^(?:\d+\.? )?(?:references|bibliography)$/gim;
  let start = -1;
  for (const match of text.matchAll(heading)) {
    if (match.index > text.length * 0.4) start = match.index;
  }
  if (start < 0) return text;
  const rest = text.slice(start);
  const appendix = rest.search(/^(?:appendix\b.*|supplementary material.*)$/im);
  return (text.slice(0, start) + (appendix > 0 ? rest.slice(appendix) : "")).trim();
}

/** Split text into parts of at most `max` characters, at the best boundary available. */
export function chunkText(text: string, max: number): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const candidates = [window.lastIndexOf("\n\n"), window.lastIndexOf(". ") + 1, window.lastIndexOf("\n"), window.lastIndexOf(" ")];
    const cut = candidates.find(index => index > max * 0.5) ?? max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
