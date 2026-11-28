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

