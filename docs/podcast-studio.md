# Podcast Studio

Turn a research paper (or any document) into a finished conversation between
two to four voices, with no manual step in between: your cloned voice and,
for example, the engine's built-in AI voice.

```bash
npm run podcast -- https://arxiv.org/abs/1706.03762                 # ashu + ai, 5 minutes
npm run podcast -- paper.pdf --voices ashu,ai --names Ashu,Alex --minutes 8
npm run podcast -- slides.pptx --voices ashu,ai,sam                  # 3 speakers
npm run podcast -- --resume podcasts/20261202-0530-1706-03762        # continue a stopped run
```

Or open Voice Studio (`npm start`) and click **🎧 Podcast Studio**: paste a
link or drop a file, choose the speakers, and press **Make the episode**.

## Setup

1. A built voice profile for every cloned speaker (see the main README).
   `ai` needs nothing: it is the voice that ships with the engine.
2. A Groq API key: copy `.env.example` to `.env` and set `GROQ_API_KEY`.
   `GROQ_MODEL` picks the model (default `openai/gpt-oss-120b`).
3. `npm run voice:setup` once more if your engine was installed before
   Podcast Studio: it adds `pypdfium2` for reading PDFs.

## What goes in, what comes out

| In | |
| --- | --- |
| Documents | PDF, PPTX (slides and speaker notes), DOCX, HTML, TXT, Markdown |
| Web addresses | any of the above; arXiv abstract pages are fetched as the full paper |
| Speakers | 2 to 4 different voices, in order: host, guest, skeptic, newcomer |

Each episode gets its own folder in `podcasts/` (not committed to git):

| File | What it is |
| --- | --- |
| `podcast.mp3`, `podcast.wav` | the episode, -16 LUFS, peaks under -1.5 dB |
| `transcript.md` | who says what, with times and the notes each line relies on |
| `timeline.json` | `voiceOrder` (the voice id of every clip, in playing order) and every clip's text, voice, start and end |
| `script.json` | the dialogue: speakers, notes, turns |
| `clips/` | one WAV per clip, named after a hash of its voice and text |
| `work/` | the extracted text and every model answer, step by step |

## Architecture

```mermaid
flowchart LR
  A[File or URL] --> B[extract_document.py<br/>PDF, PPTX, DOCX, HTML]
  B --> C[Clean text<br/>drop references]
  C --> D[Notes per part<br/>Groq]
  D --> E[Outline<br/>Groq]
  E --> F[Draft scene<br/>Groq]
  F --> G[Code checks]
  G --> H[Editor: fact-check<br/>and fix, Groq]
  H --> I[Timeline<br/>ordered clips + voice ids]
  I --> J[One engine worker<br/>all voices, one model]
  J --> K[Mix<br/>loudness, pauses, limiter]
  K --> L[MP3, WAV,<br/>transcript, timeline]
```

| Stage | Code | Notes |
| --- | --- | --- |
| Read | `src/podcast/source.ts`, `tools/python/extract_document.py` | The type is decided by content. Documents are untrusted: the extractor runs with `python -I`, unpacks nothing to disk, and refuses XML with a DTD. |
| Write | `src/podcast/writer.ts`, `prompts.ts`, `groq.ts` | Notes for each 10,000-character part, then an outline, then one scene at a time. Every request stays under the free tier's 8,000 tokens a minute; on a rate limit the client waits as long as Groq asks. |
| Check | `src/podcast/checks.ts` | Replaces a human review. Code repairs what it can and lists problems: digits, symbols, formulas read aloud, stock phrases, strict alternation, missing names, wrong length. An editor pass then checks every line against the notes and fixes the list. If the editor fails, the checked draft is kept. |
| Plan | `src/podcast/timeline.ts` | Each turn becomes one or more clips. The array order is the playing order, and one speaker may own several clips in a row. Turn energy sets the engine's expressiveness. |
| Speak | `src/podcast/render.ts`, `tools/python/voice_clone.py serve` | One worker loads the model once and switches between voices per request, so 2 or 4 speakers use the same GPU memory (about 2.4 GB). Finished clips are reused. |
| Mix | `src/podcast/mix.ts` | One gain per speaker from the median loudness of their clips, then the clips in order with pauses, then a peak limiter. |

### Pauses

| Between | Silence |
| --- | --- |
| pieces of one long turn | 180 ms |
| two people | 320 ms |
| two turns of the same person | 520 ms |
| scenes | 850 ms |

### Resuming

Every finished step is saved in the episode folder: the text, each model
answer, each clip. Clips the script no longer uses are deleted. Running the folder again (`--resume`, or **Continue** on
the page) skips everything that is done.

Groq's free tier also limits tokens per day, over a rolling window. When it
is reached, the run waits by itself, up to 20 minutes per request
(`GROQ_MAX_WAIT_MS` changes this), and says so in the log. If the wait would
be longer, the run stops with the time until the reset; resume it then, or
finish it with the smaller model, which Groq counts separately:
`GROQ_MODEL=openai/gpt-oss-20b npm run podcast -- --resume <folder>`. It
writes noticeably weaker scripts (more stock phrases, looser facts). One
five-minute episode of a 30-page paper uses roughly 40,000 to 60,000 tokens.

## Limits

- The script is only as good as the model's reading of the text. The editor
  pass catches most invented claims, but not all; the transcript lists the
  notes each line relies on, so a claim can be checked against them.
- Text is read, not pictures: figures, tables drawn as images and scanned
  PDFs are not understood. Run text recognition on a scanned PDF first.
- English only, like the voice engine.
- Clips play one after another; speakers never talk over each other.
- Each clip is spoken without hearing the one before it, so reactions are
  in the words more than in the tone.

## Consent

Only use voices of people who agreed to it, and say that an episode is
AI-generated when you share it. The transcript and the MP3 tags say so.
