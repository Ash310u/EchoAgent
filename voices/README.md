# voices/

Personal voice profiles for voice cloning. Everything in this folder except
this README is gitignored, because recordings of your voice must never be
committed.

```
voices/
  active.json          the default profile (set in Voice Studio or with `voice:clone use`)
  <name>/
    raw/               your recordings
    reading-script.md  what to read
    settings.json      delivery tuning
    work/              intermediate files (safe to delete; rebuilt by `build`)
    profile/           the built voice: voice.json, conds.pt, report.html, …
```

Start with `npm run voice:studio` (or `npm run voice:clone -- init <name>`). The full guide is in
[`docs/voice-cloning.md`](../docs/voice-cloning.md).
