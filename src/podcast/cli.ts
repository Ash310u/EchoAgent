import fs from "node:fs";
import path from "node:path";
import { loadEnvFile } from "../load-env.js";
import { closeCloneEngines } from "../voice-clone/engine.js";
import { checkEngine, checkFormat, checkTone, createEpisode, formatTime, runEpisode } from "./pipeline.js";

const HELP = `Podcast Studio: turn a paper into a conversation between your voices.

  npm run podcast -- <file or URL> [options]
  npm run podcast -- --resume podcasts/<episode>

  <file or URL>        PDF, PPTX, DOCX, HTML, TXT or Markdown; or a web address
                       (arXiv abstract pages are fetched as the full paper)
  --voices a,b         2 to 4 voices in speaking order: built profiles, or "ai"
                       for the engine's own voice (default: ashu,ai). A voice
                       may repeat (ashu,ashu): each speaker gets its own name
  --names A,B          names the speakers use (default: from the voice)
  --minutes N          length of the episode (default: 5)
  --tone T             playful (default): jokes, teasing and laughter, with
                       highs and lows; serious: explanation only
  --engine E           turbo (default): laughs and sighs on cue; standard:
                       the Studio's original model
  --format F           panel (default): everyone discusses; interview: the
                       first voice hosts and asks, the second explains
  --style S            talk like a show learned with npm run podcast:style
                       (implies --format interview)
  --resume <folder>    continue a stopped episode; finished steps are kept

Needs a Groq key: save one on the Podcasts page in the app, or set GROQ_API_KEY
in .env (see .env.example).`;

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const list = (value: string | undefined) => (value ?? "").split(",").map(item => item.trim()).filter(Boolean);

async function main(): Promise<void> {
  loadEnvFile();
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }
  let dir = option(args, "resume");
  if (dir) {
    if (!fs.existsSync(path.join(dir, "episode.json"))) throw new Error(`${dir} is not an episode folder.`);
  } else {
    const valued = new Set(["--voices", "--names", "--minutes", "--tone", "--engine", "--format", "--style"]);
    const source = args.find((arg, index) => !arg.startsWith("--") && !valued.has(args[index - 1]));
    if (!source) throw new Error("Give a file or a web address.");
    const minutes = Number(option(args, "minutes") ?? 5);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 30) throw new Error("--minutes must be between 1 and 30.");
    dir = createEpisode({
      source,
      voices: list(option(args, "voices") ?? "ashu,ai"),
      names: list(option(args, "names")),
      minutes,
      tone: checkTone(option(args, "tone")),
      engine: checkEngine(option(args, "engine")),
      format: checkFormat(option(args, "format"), option(args, "style")),
      ...(option(args, "style") ? { style: option(args, "style") } : {}),
    });
  }
  console.log(`Episode folder: ${path.relative(process.cwd(), dir)}`);
  const started = Date.now();
  const result = await runEpisode(dir, { log: message => console.log(message) });
  console.log(`
"${result.title}": ${formatTime(result.durationSec * 1000)}, ${result.turns} turns, ${result.clips} clips, made in ${formatTime(Date.now() - started)}
  ${path.relative(process.cwd(), result.mp3)}
  ${path.relative(process.cwd(), result.wav)}
  ${path.relative(process.cwd(), result.transcript)}
  ${path.relative(process.cwd(), result.timeline)}`);
}

main()
  .catch(error => {
    console.error(`\n✘ ${(error as Error).message}`);
    console.error("Run the same episode again with --resume <folder> to continue.");
    process.exitCode = 1;
  })
  .finally(() => closeCloneEngines());
