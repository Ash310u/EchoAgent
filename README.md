# Voice Studio

Clone your own voice **locally** from a 3-minute reading, then speak any text
with it. You do everything in one browser page: record, build, try, download.
Nothing is uploaded anywhere.

```
read ~3 minutes ─► build (≈1 min on a GPU) ─► type any text ─► hear it in your voice
```

- **Short recording:** a consent line plus 24 dense lines that cover every
  English sound, tech vocabulary, numbers, and calm and excited delivery.
- **Honest quality checks:** every take is checked for noise, clipping,
  loudness and misreads. A readiness level tells you exactly which lines to
  record next.
- **A measurable result:** the build speaks sentences you never read and
  scores how much they sound like you ("Sounds like you: 91%").
- **Runs on a laptop GPU:** tested on an RTX 3050 6 GB laptop GPU shared with
  a desktop (bfloat16, about 2.4 GB peak). It falls back to the CPU on its own.
- **Uses Chatterbox** (Resemble AI, MIT license) for cloning and faster-whisper
  for checking recordings. Generated audio carries Chatterbox's inaudible
  watermark.

## Requirements

- Node.js 22.5 or newer
- FFmpeg and `ffprobe` on `PATH`
- [uv](https://docs.astral.sh/uv/) (recommended: it brings its own Python 3.11), or Python 3.10–3.12
- About 10 GB of disk space for the engine and its model files; an NVIDIA GPU with 4 GB or more is recommended

## Quick start

```bash
npm install
npm run voice:setup      # once: installs the engine into .venv-voice (several GB)
npm start                # opens Voice Studio in your browser
```

