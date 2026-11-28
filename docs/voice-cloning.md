# Voice Studio guide: clone your voice and speak any text

Voice Studio clones **your** voice, locally. You read a short provided script
aloud once (about 3 minutes), the system builds a *voice profile* from the
recording, and from then on it can speak any text you type in your voice.
Nothing leaves your machine.

```
your recording ─► build: split · transcribe · check quality · pick best clips
                         · learn your voice · self-test
                ─► voices/<name>/profile/   ─► any text, in your voice
```

## Quick start: Voice Studio (no command line)

```bash
npm run voice:setup      # once: installs the engine (~3 GB of weights)
npm run voice:studio     # opens Voice Studio in your browser
```

Keep the terminal window open while you use the page (`npm start` does the same).

Voice Studio is one page with four steps, and each step unlocks when the one
before it is done:

| Step | What you do | What you see |
| --- | --- | --- |
| **Voice profile** | Type a name and click **Create** (or pick an existing one) | which profiles are built, with their match score |
| **1 · Record** | Read each line shown and press <kbd>Space</kbd> to record or stop. Or switch to **Upload a recording** and drop in a file | mic meter, too-loud / too-quiet warnings, progress toward the minimum and recommended amounts, a grid of recorded lines |
| **2 · Build** | Click **🔨 Build my voice** | live progress and log; readiness (clean minutes, core coverage, consent) and what to record next; **"Sounds like you" %**, with self-test sentences and your reference clip to play |
| **3 · Try your voice** | Type any text (up to 5,000 characters), set **Energy** and **Pace**, click **🔊 Speak** | a player and **⬇ Download WAV**; recent outputs. The first request loads the voice (~15 s); after that it is faster than real time |
| **4 · Default** | Click **✔ Make this my default voice** (or clear it) | which profile is the default (`voices/active.json`) |

**Save as default** stores the Energy and Pace you chose for that voice, so the
CLI and other apps use them too. The page runs on 127.0.0.1 only, and nothing is uploaded
anywhere.

### The same from the command line

```bash
npm run voice:clone -- check            # ffmpeg ✔ engine ✔ GPU ✔
npm run voice:clone -- init ashu        # create voices/ashu/
npm run voice:clone -- record ashu      # opens Voice Studio on this profile
npm run voice:clone -- build ashu       # build the profile (~1 min on a GPU)
npm run voice:clone -- test ashu "Your sentence here" --play
npm run voice:clone -- use ashu         # make it the default voice
```

`npm run voice:clone -- help` lists every command and `npm run voice:clone -- guide`
prints the recording instructions.

## 1. Install the engine

| OS | Command |
| --- | --- |
| any | `npm run voice:setup` |
| Linux | `./install/voice.sh` |
| macOS | `install/voice.command` (double-click) |
| Windows | `install\voice.bat` |

The installer creates `.venv-voice/`, a separate Python 3.11 environment with
PyTorch, [Chatterbox](https://github.com/resemble-ai/chatterbox) (the
cloning engine, MIT license) and faster-whisper (the recogniser that checks
your recordings). It then downloads the weights (~3 GB, one time; set
`SKIP_MODELS=1` to defer). It uses [uv](https://docs.astral.sh/uv/) when
available, which brings its own Python, so your system Python version doesn't
matter.

**Hardware:** an NVIDIA GPU with 4 GB or more is recommended (tested on an RTX 3050
6 GB laptop GPU that a desktop was also using). The engine loads its large
transformer in bfloat16 (~2.4 GB peak). If the GPU is full it says so and
continues on the CPU, which works but is about 5–10× slower. CPU-only machines
work the same way. Apple Silicon uses MPS automatically (not yet tested on a Mac).

