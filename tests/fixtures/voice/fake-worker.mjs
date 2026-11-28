// Stand-in for `voice_clone.py serve`: same protocol, no model.
import fs from "node:fs";
import readline from "node:readline";

const emit = payload => process.stdout.write(`@@voice ${JSON.stringify(payload)}\n`);
emit({ ready: true, device: "fake", sampleRate: 24000 });
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", line => {
  const request = JSON.parse(line);
  if (request.shutdown) {
    // Exit a little later, like the real worker unloading the model.
    setTimeout(() => process.exit(0), 300);
    return;
  }
  fs.writeFileSync(request.output, "RIFF");
  emit({ id: request.id, ok: true, durationSec: 1, attempts: 1, generateSec: 0.1 });
});
