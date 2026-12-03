import { loadEnvFile } from "../load-env.js";
import { GroqClient } from "./groq.js";
import { buildStyle, listStyles, loadStyle, styleFile } from "./style.js";

const HELP = `Podcast styles: learn how a podcast talks from real episodes.

  npm run podcast:style -- build <name> <link or audio file>... [--speakers N]
  npm run podcast:style -- show <name>
  npm run podcast:style -- list

  build   downloads the audio (yt-dlp), transcribes it, tells host and guest
          apart by voice, measures the conversation and asks Groq for rules.
          Use several episodes of one show: the voice in all of them is the host.
  show    prints the measurements and rules of a style

Then: npm run podcast -- <paper> --style <name>`;

async function main(): Promise<void> {
  loadEnvFile();
  const [command, name, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") return void console.log(HELP);
  if (command === "list") return void console.log(listStyles().join("\n") || "No styles yet.");
  if (!name) throw new Error("Give the style a name.");
  if (command === "show") return void console.log(JSON.stringify(loadStyle(name), null, 2));
  if (command !== "build") throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  const index = rest.indexOf("--speakers");
  const speakers = index >= 0 ? Number(rest[index + 1]) : 2;
  const sources = index >= 0 ? rest.filter((_, i) => i !== index && i !== index + 1) : rest;
  const style = await buildStyle({ name, sources, speakers, model: new GroqClient({ log: console.log }), log: console.log });
  console.log(`\nStyle "${style.name}" from ${style.stats.episodes} episode(s), ${style.stats.minutes} minutes: ${styleFile(name)}\n`);
  for (const rule of style.rules) console.log(`- ${rule}`);
}

main().catch(error => {
  console.error(`\n✘ ${(error as Error).message}`);
  process.exitCode = 1;
});
