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

## 2. What to read, and how much

The text is [`docs/voice/reading-script.md`](voice/reading-script.md) (copied
into `voices/<name>/reading-script.md` by `init`). Every line has an id such as
`L042`.

| Part | Lines | Reading time | Clean speech | |
| --- | --- | --- | --- | --- |
| Consent | `L000` | 5 s | | **Required**: the build refuses without it |
| Core | `L001`–`L024` | **~3 min** | ~2.4 min | **Required, and all you need** |
| Extras | `L201`–`L208` | ~3 min | ~2 min | Optional: a steadier voice, or spare takes if your room is noisy |

**Why so short?** The engine copies a voice from about 10 seconds of your
best audio, and confirms who you are by averaging a few dozen clean clips. It
needs *variety and quality*, not length, so every core line is built for that:

- **4–10 seconds long**, the length the engine learns from best (single words
  are useless to it);
- **every English sound** packed into seven dense sentences (`L001`–`L007`);
- **tech vocabulary and numbers** (`L008`–`L013`), so the clone says them the way you do;
- **three energies**: excited hooks (`L014`–`L018`), calm explanations and
  endings (`L019`–`L024`), so the clone isn't monotone.

Measured on test speakers: a 2 min 48 s reading of the core cloned exactly as
well (similarity 0.913) as a 15-minute reading (0.914), and even 1 minute of
clean speech scored 0.919.

"Clean speech" is what the build keeps: your voice without the pauses between
lines and without rejected takes. The **readiness indicator** grades it:

| Level | Clean speech | Meaning |
| --- | --- | --- |
| ✘ insufficient | under 1 min, or no consent line | not buildable; the build tells you exactly what to record |
| ◐ minimum | 1 min (≈ the first 10 core lines) | works |
| ● recommended | 2 min (the whole core) | the target |
| ★ excellent | 3.5 min (core + extras) | steadiest result, with spares |

**Consent.** `L000` says, in your own voice, that you are recording your own
voice for this purpose. The build will not run without it. Only clone a voice
you have the right to use. Generated audio carries Chatterbox's inaudible
Perth watermark, which marks it as AI-generated.

## 3. Recording

**Option A, record in Voice Studio (recommended):** step 1 of
`npm run voice:studio` shows one line at a time, with a live microphone meter,
clipping and "too quiet" warnings, playback, retakes, and a progress bar
marked with the minimum and recommended amounts. Keys: <kbd>Space</kbd>
record/stop (it auto-advances and starts the next line),
<kbd>←</kbd>/<kbd>→</kbd> move, <kbd>P</kbd> play, <kbd>Esc</kbd> stop without
advancing. Each take is saved as `voices/ashu/raw/L042.webm`, and recording a
line again replaces its take. You can stop and resume at any time.

The Studio turns off the browser's echo cancellation, noise suppression and
auto-gain. Those filters change how a voice sounds, and the clone would learn
the filter instead of you.

**Option B, your own app:** record with anything (phone, Audacity, OBS…) and
drop the file into the Studio's **Upload a recording** tab, or copy it into
`voices/ashu/raw/`. Any of wav, mp3, m4a, aac, flac, ogg,
opus, webm, mp4, mov or mkv works. One long take of the whole script is fine:
the build splits it at your pauses and finds each line itself. Files named
after a line (`L042.wav`, `l042-take2.m4a`) are checked against that line only.

**Tips that matter most:**

- A quiet room: fans, AC and music off. Soft furnishings reduce echo.
- Keep the mic 15–20 cm from your mouth and at the same distance throughout.
- Speak the way you want your clone to sound. The clone copies delivery as
  well as timbre.
- Pause about a second between lines. If you stumble, just read the line again.
- Record everything with the same mic in the same room.

## 4. Building the profile

```bash
npm run voice:clone -- status ashu   # check the recordings only (no profile)
npm run voice:clone -- build ashu    # check, then build
```

What the build does:

1. **Converts** every recording to 24 kHz mono.
2. **Transcribes** it with word timestamps and cuts it into line-sized clips at
   your pauses.
3. **Matches** the clips to the script by aligning each recording's whole word
   stream against the script. A line split by a comma pause still counts, and
   digits the recogniser writes ("2.0", "10,000", "2023") are compared as the
   spoken words in the script.
4. **Checks the quality** of every clip and rejects it with a reason when it is
   too noisy (SNR < 15 dB), clipped, too quiet, mumbled, too long, or (for a
   line-by-line take) the wrong line. Mild noise is a warning, not a rejection.
5. **Stops with advice** if you are below the minimum. For example: *"Only 0.6
   min of clean speech. Record at least 1 more minute…"* or *"Core lines not
   yet captured cleanly (record these next): L011–L024"*.
6. **Builds the voice:**
   - the best 10 seconds (top clips from the same recording, loudness-matched)
     become the reference for timbre and delivery;
   - the speaker identity is averaged over up to 40 of your best clips, so one
     odd take can't skew it;
   - the result is cached as `conds.pt`.
7. **Self-tests** by speaking three sentences that are *not* in the script and
   scoring how much each sounds like your recordings.

`voices/ashu/profile/report.html` shows everything: the readiness badge, coverage
bars, what to do next, the self-test with audio players, the reference voice,
and every clip with its verdict.

### Quality: what the similarity score means

The score is the cosine similarity between speaker embeddings of the
generated speech and of your recordings, measured with the engine's own voice
encoder. Calibration on this project's test speakers (each reading only the
3-minute core, or less):

| Comparison | Similarity |
| --- | --- |
| clone vs. its own speaker | 0.91 – 0.92 |
| clone vs. a different speaker | 0.60 – 0.63 |
| engine's default voice vs. either speaker | 0.55 – 0.60 |

Grades: **strong** ≥ 0.85 · **good** ≥ 0.75 · **weak** ≥ 0.65 · **poor**
below that. A real microphone recording usually scores a little lower than
studio-clean audio. "Good" is fine for everyday use; "weak" or "poor" means record
more clean speech (or in a quieter room) and rebuild.

## 5. Using your voice

**In Voice Studio:** step 3, *Try your voice*, speaks any text up to 5,000
characters. Long text is split into sentence-sized pieces, spoken one by one
and joined with natural pauses into one WAV you can play or download. The
engine loads once (~15 s) and then generates faster than real time on a GPU.
Speech text passes through pronunciation rules first (versions such as
"v1.2.0", acronyms such as "LLM", units, dates).

**From the command line:**

```bash
npm run voice:clone -- test ashu "Any sentence you like" --play
npm run voice:clone -- use ashu      # make ashu the default voice
npm run voice:clone -- use none      # clear the default
npm run voice:clone -- list          # ▶ marks the default
```

**From other apps:** the default profile is stored in `voices/active.json`
(`{"profile": "ashu"}`), and each built profile keeps everything an engine
needs in `voices/<name>/profile/` (`conds.pt`, `voice.json`). Apps that
understand this layout, such as GitHub Showcase, can narrate with your
voice. `SHOWCASE_VOICE=<name>` overrides the default for one run. A profile
that is selected but not built is an error with the exact command to fix it,
never a silent fallback to another voice.

### Tuning the delivery: `voices/<name>/settings.json`

| Key | Default | Effect |
| --- | --- | --- |
| `exaggeration` | `0.5` | energy / expressiveness, 0.25 (flat) … 1.0 (dramatic) |
| `cfgWeight` | `0.5` | how closely pacing follows your reference; lower is faster and looser |
| `temperature` | `0.8` | lower is steadier, higher is livelier |
| `seed` | `1234` | fixed so the same sentence always sounds the same |

Edits apply on the next run. Rebuild if you change `exaggeration` a lot, so
the self-test reflects it.

## 6. Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SHOWCASE_VOICE` | (unset) | a profile name for this run (`kokoro` = none); overrides `voices/active.json` |
| `VOICE_DEVICE` | `auto` | `cuda`, `mps` or `cpu` |
| `VOICE_PRECISION` | (bf16 on capable GPUs) | `fp32` disables the bfloat16 transformer |
| `VOICE_PYTHON` | `.venv-voice` | interpreter with the engine installed |
| `VOICE_POLISH` | `1` | `0` turns off the light denoise and fades applied to every spoken sentence |
| `VOICE_WHISPER_MODEL` | `small.en` | recogniser used by the build (`base.en` is faster, `medium.en` stricter) |
| `VOICE_STUDIO_PORT` | `5190` | first port tried by Voice Studio |
| `VOICE_READY_TIMEOUT_MS` | `1200000` | how long to wait for the engine to load (first run downloads weights) |
| `VOICE_REQUEST_TIMEOUT_MS` | `300000` | per-line synthesis timeout |

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `The voice-cloning engine is not installed` | `npm run voice:setup` |
| "GPU ran out of memory … continuing on the CPU" | Close GPU-heavy apps (games, local AI tools) or accept the CPU speed. `VOICE_DEVICE=cpu` skips the GPU attempt. |
| Many clips "too noisy" | Quieter room; mic closer; turn off fans. Check with `status` before recording everything. |
| "distorted: the input is clipping" | Lower the microphone input level in your OS sound settings. |
| "does not match line L0xx" | That take reads a different line (or is empty): re-record it. |
| Similarity "weak"/"poor" | Record more clean speech, at a consistent distance, then `build` again. |
| The voice is too flat or too excited | Move **Energy** in Voice Studio (or `exaggeration` in `settings.json`), then **Save as default**. |
| Sounds rushed or drawn out | Move **Pace** (or `cfgWeight`; lower = faster). |
| Voice Studio page stops responding during a build | The build fills the GPU, which the browser also uses to draw. Wait for the build to finish and reload the page; the build itself keeps running. |

## 8. Files

```
docs/voice/reading-script.md     the text to read (source of truth)
src/voice-clone/
  studio.ts         Voice Studio server (127.0.0.1): record, upload, build jobs, speak, default
  cli.ts            npm run voice:clone (all commands)
  reading-script.ts script parser, time estimates, filename → line id
  analysis.ts       matching, quality gates, selection, readiness (pure, tested)
  build.ts          the build pipeline
  engine.ts         long-lived synthesis worker client
  profile.ts        profile store, settings, default voice resolution
  speak.ts          speak any text: split, synthesize, join
  report.ts         report.html
src/audio.ts                     ffprobe measurement and ffmpeg joining
src/tts-text.ts, pronunciation.ts  speech normalisation (versions, acronyms, units)
src/python.ts                    finds the .venv-voice interpreter
tools/python/voice_clone.py      engine side: analyze, profile, serve, warmup
tools/voice/studio.html          Voice Studio page
install/voice.{sh,command,bat}   engine installers;  requirements-voice.txt
voices/                          your profiles (gitignored, never committed)
tests/                           unit, CLI and live Studio HTTP tests (the engine
                                 test skips when .venv-voice is missing)
```
