# Voice Cloning Reading Script

Read this aloud to create your voice profile. The full guide is in
[`../voice-cloning.md`](../voice-cloning.md).

**How much to read**

| Part | Lines | Reading time | Needed for |
| --- | --- | --- | --- |
| Consent | `L000` | ~5 seconds | **Required**: the build refuses without it |
| Core | `L001`–`L024` | **~3 minutes** | **Required**: this is all you need |
| Extras | `L201`–`L208` | ~3 minutes | Optional: a steadier voice, or spare takes if your room is noisy |

The core is short on purpose. The cloning engine copies your voice from
about 10 seconds of your best audio and confirms who you are from a few dozen
clean clips, so it needs *variety and quality*, not length. Each line is
built for that:

- **4–10 seconds long**, the length the engine learns from best;
- **every English sound** packed into a few dense sentences (`L001`–`L007`);
- **the words your videos say**: tech terms and numbers (`L008`–`L013`);
- **three energies**: excited hooks (`L014`–`L018`), calm explanations and
  endings (`L019`–`L024`), so your clone isn't monotone.

The build needs the consent line plus **1 minute** of clean speech (about the
first 10 lines). **2 minutes** is recommended (all of the core, allowing for a
few rejected takes), and **3½ minutes or more** (core plus extras) is excellent.

**How to read**

- Read each line the way you want your videos to sound: relaxed, curious and
  clear. Let the excited lines be excited and the calm lines calm.
- Don't read the `L008 |` label. Say only the text after the bar.
- Leave a short pause (about one second) between lines.
- If you stumble, pause and read the whole line again. The build keeps the
  clean take and drops the broken one.
- Say tech words the way you would on camera. The profile learns *your*
  pronunciation.

---

## Consent

L000 | My name is [say your name], and I am recording my own voice to create a voice profile.

---

## Core

### Every sound

L001 | The quick brown fox jumps over the lazy dog, then naps beside the warm kitchen fire.
L002 | She measured the beige garage twice, but the usual vision of the plan still felt strange.
L003 | Thank you for watching, though I think the weather outside is rather thrilling today.
L004 | Choose a cheerful judge who enjoys orange juice and cheap cherry jam each morning.
L005 | Our loyal neighbor found a hidden coin while riding a bike around the quiet town.
L006 | Very wise wolves wander through the valley while the wind whistles over the river.
L007 | Fresh fish were shipped to the shore, so she shared a lush dish with everyone.

### Developer words and numbers

L008 | This open source project has forty two thousand stars on GitHub, and it's written in TypeScript.
L009 | You install it with one npm command, add your API key, and run it on Linux, macOS, or Windows.
L010 | Version three point two is twice as fast, and the whole download is only twelve megabytes.
L011 | It runs a local AI model on your GPU, stores everything in SQLite, and exports clean JSON.
L012 | The command line tool ships with a Python SDK, Docker support, and a simple REST API.
L013 | It launched in twenty twenty four, and more than two hundred and fifty developers have contributed.

### Excited

L014 | Stop scrolling, because this might be the most useful tool I've found all month!
L015 | Honestly, I expected it to break, and it worked perfectly the very first time.
L016 | Wait, it does all of that for free? No sign up, no credit card, and no catch.
L017 | This is huge. It replaces an expensive service that most teams pay for every single month.
L018 | And here's the part that surprised me the most, because it's genuinely clever.

### Calm and closing

L019 | Here's how it works. You give it a link, it reads the page, and it pulls out what matters.
L020 | Under the hood, it watches your files and updates instantly whenever you save a change.
L021 | It's simple enough for beginners, but powerful enough for experienced engineers.
L022 | If you build anything on the web, this one belongs in your toolbox.
L023 | I'll leave the link in the description, so you can try it yourself this weekend.
L024 | Follow for a new open source discovery every day, and I'll see you in the next one.

---

## Extras (optional)

Read each paragraph in one go, the way you would narrate a real video.

L201 | Today's repository is a command line tool that turns any website into clean, structured data. You give it a link, it opens the page in a real browser, and hands you a tidy JSON file.
L202 | Now let's talk about speed. The project is written in Rust, and it shows. It processes hundreds of pages in parallel and barely touches your CPU while it does it.
L203 | This next project is a personal finance dashboard that you host yourself. It sorts every transaction into a category and shows you exactly where your money goes each month.
L204 | If you work in cybersecurity, bookmark this one. It scans your network, finds outdated software, and explains every risk in plain English, step by step.
L205 | Let's look at an AI project that's been blowing up on GitHub. It reads your codebase, understands how everything connects, and answers questions about it in seconds.
L206 | I tried it with a simple prompt, a cozy cabin in the snow at night, and the result was honestly beautiful. Soft lights in the windows, and smoke from the chimney.
L207 | Let's be honest about the downsides too. It's still young, and some features are experimental. But the pace of development is incredible.
L208 | That's the project. It's fast, it's free, and it solves a real problem. Star the repository if you like it, and tell me in the comments what you built.
