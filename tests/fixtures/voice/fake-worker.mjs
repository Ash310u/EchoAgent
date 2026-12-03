// Stand-in for `voice_clone.py serve`: same protocol, no model. Each output
// file holds the request, so tests can see which voice and text were asked for.
import fs from "node:fs";
import readline from "node:readline";

const emit = payload => process.stdout.write(`@@voice ${JSON.stringify(payload)}\n`);
const config = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], "utf8")) : {};
const voices = Object.keys(config.voices ?? { default: {} });
emit({ ready: true, device: "fake", sampleRate: 24000, voices });
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", line => {
  const request = JSON.parse(line);
  if (request.shutdown) {
    // Exit a little later, like the real worker unloading the model.
    setTimeout(() => process.exit(0), 300);
    return;
  }
  const voice = request.voice ?? voices[0];
  if (!voices.includes(voice)) {
    emit({ id: request.id, ok: false, error: `ValueError: unknown voice '${voice}'` });
    return;
  }
  fs.writeFileSync(request.output, JSON.stringify({ ...request, voice, model: config.model ?? "standard" }));
  emit({ id: request.id, ok: true, durationSec: 1, attempts: 1, generateSec: 0.1 });
});
