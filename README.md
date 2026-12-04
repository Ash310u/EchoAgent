# Voice Studio

Clone your own voice **locally** from a 3-minute reading, then speak any text
with it. You do everything in one desktop app (or a browser page): record,
build, try, download. Nothing is uploaded anywhere.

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

## Install the desktop app

Download the installer for your computer from the
[latest release](https://github.com/Ash310u/EchoAgent/releases/latest):

| Computer | Installer |
| --- | --- |
| Windows 10/11, 64-bit | [EchoAgent-windows-x64-setup.exe](https://github.com/Ash310u/EchoAgent/releases/latest/download/EchoAgent-windows-x64-setup.exe) |
| Mac with Apple Silicon (M1 or newer) | [EchoAgent-mac-arm64.dmg](https://github.com/Ash310u/EchoAgent/releases/latest/download/EchoAgent-mac-arm64.dmg) |
| Linux, x86-64 | [EchoAgent-linux-x86_64.AppImage](https://github.com/Ash310u/EchoAgent/releases/latest/download/EchoAgent-linux-x86_64.AppImage) or [EchoAgent-linux-amd64.deb](https://github.com/Ash310u/EchoAgent/releases/latest/download/EchoAgent-linux-amd64.deb) |

Open **EchoAgent** like any other app. On first launch it shows which GPU it
will use and sets up its voice engine (Python, PyTorch and the models, about
10 GB, one time). Nothing else needs installing: the app ships with uv and
FFmpeg. Your voices, podcasts and the engine live in one data folder
(**File → Open Data Folder**):

| System | Data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\EchoAgent` |
| macOS | `~/Library/Application Support/EchoAgent` |
| Linux | `~/.local/share/EchoAgent` |

The installers are not signed yet. Windows shows "Windows protected your PC"
(choose **More info → Run anyway**); macOS asks once (System Settings →
Privacy & Security → **Open Anyway**). Intel Macs are not supported, because
PyTorch no longer ships builds for them.

### Install from the command line instead

This clones the project into `~/.voice-studio` and needs Git, Node.js 22.5+
and FFmpeg installed first:

```bash
# Linux and macOS
curl -fsSL https://raw.githubusercontent.com/Ash310u/EchoAgent/main/install/app.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Ash310u/EchoAgent/main/install/app.ps1 | iex
```

### Build the installers

```bash
npm run vendor     # download uv and FFmpeg for this platform into vendor/
npm run dist       # installers in release/
```

Pushing a tag such as `v1.0.0` runs `.github/workflows/release.yml`, which
builds all of them on Linux, macOS and Windows and publishes the release.

## Quick start from a clone

```bash
npm install
npm run voice:setup      # once: installs the engine into .venv-voice (several GB)
npm run app              # opens the desktop app
npm start                # or: opens Voice Studio in your browser
```

Windows: run `install\voice.bat` (it installs CUDA PyTorch when an NVIDIA GPU
is present), then `npm run app`. macOS: double-click `install/voice.command`.

The desktop app is a thin Electron window around the same local server: it
starts the server with Electron's own Node runtime, asks for the microphone
only for its own pages, and stops the server when you close the window.

## The four steps

| Step | What you do |
| --- | --- |
| **New voice** | Type a name and click **Create voice** |
| **1 · Record** | Read each line shown and press <kbd>Space</kbd> to record or stop. Lines to record again are marked amber. Or upload a recording made in any app |
| **2 · Build** | Click **Build voice**. Watch the progress, the readiness level and the "Sounds like you" score |
| **3 · Try** | Type any text, set **Energy** and **Pace**, click **Speak**, then play or download the WAV |
| **4 · Default** | Optionally make the voice your default, for the CLI and other apps |

## Podcast Studio

Turn a research paper into a conversation between your cloned voice and an
AI voice (or 2 to 4 voices in all): `npm run podcast -- <pdf, pptx or URL>`,
or **Podcasts** in the Voice Studio sidebar. By default the script is playful,
with jokes and laughter that the Turbo voice engine performs. `--style <name>`
makes it an interview in a style learned from real episodes (`npm run podcast:style`). The dialogue is written with a Groq
model (`GROQ_API_KEY` in `.env`); the voices are made on this computer. See
[docs/podcast-studio.md](docs/podcast-studio.md).

## Command line

The same features are available without the browser:

```bash
npm run voice:clone -- help
npm run voice:clone -- check                 # ffmpeg, engine, GPU
npm run voice:clone -- init ashu
npm run voice:clone -- build ashu            # after recording into voices/ashu/raw/
npm run voice:clone -- test ashu "Any text" --play
npm run voice:clone -- use ashu              # default voice
```

## Using your voice in other projects

A built profile lives in `voices/<name>/profile/` and the default is stored
in `voices/active.json`. Apps that read this layout can narrate with your
voice. [GitHub Showcase](https://github.com/Ash310u/repoVidGen) uses it for
its video voice-overs.

## Development

```bash
npm run check    # TypeScript
npm test         # unit, CLI and live Studio HTTP tests
```

The full guide (reading script, quality thresholds, similarity calibration,
settings, environment variables, troubleshooting) is in
[docs/voice-cloning.md](docs/voice-cloning.md).

## Consent

Only clone a voice you have the right to use. The reading script starts with
a consent line in your own voice, and the build refuses to run without it.
