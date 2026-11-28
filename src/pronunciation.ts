/**
 * Pronunciation dictionary.
 *
 * Display text keeps the correct spelling ("Next.js", "npx", "CLI"). Spoken
 * text uses a form a TTS model can actually pronounce. The mapping is
 * explicit and whole-token: a blind global substitution would corrupt
 * unrelated words.
 *
 * Casing is never a reason for a mispronunciation: "CLI", "cli" and "Cli"
 * all become "C L I". Lowercase acronyms are the worst case for Kokoro —
 * it reads "cli" as "KLI" and "llm" as "LM". Entries are case-insensitive
 * by default. `matchMode: "exact"` is reserved for tokens that are also
 * ordinary English words (e.g. "rag", "go", "rest") and must only be
 * rewritten when the author actually wrote the acronym.
 */

export type PronunciationEntry = {
  display: string;
  spoken: string;
  matchMode: "exact" | "case-insensitive";
};

const EXACT: PronunciationEntry[] = [
  { display: "Next.js", spoken: "Next dot J S", matchMode: "case-insensitive" },
  { display: "Nuxt.js", spoken: "Nuxt dot J S", matchMode: "case-insensitive" },
  { display: "Vue.js", spoken: "Vue dot J S", matchMode: "case-insensitive" },
  { display: "Node.js", spoken: "Node dot J S", matchMode: "case-insensitive" },
  { display: "Deno.js", spoken: "Deno dot J S", matchMode: "case-insensitive" },
  { display: "Three.js", spoken: "Three dot J S", matchMode: "case-insensitive" },
  { display: "Docker", spoken: "Docker", matchMode: "exact" },
  { display: "Postgres", spoken: "Postgres", matchMode: "exact" },
  { display: "SQLite", spoken: "S Q Lite", matchMode: "case-insensitive" },
  { display: "SQL", spoken: "S Q L", matchMode: "case-insensitive" },
  { display: "HTTP", spoken: "H T T P", matchMode: "case-insensitive" },
  { display: "JSON", spoken: "J S O N", matchMode: "case-insensitive" },
  { display: "YAML", spoken: "Y A M L", matchMode: "case-insensitive" },
  { display: "CLI", spoken: "C L I", matchMode: "case-insensitive" },
  { display: "GPU", spoken: "G P U", matchMode: "case-insensitive" },
  { display: "CPU", spoken: "C P U", matchMode: "case-insensitive" },
  { display: "API", spoken: "A P I", matchMode: "case-insensitive" },
  { display: "SDK", spoken: "S D K", matchMode: "case-insensitive" },
  { display: "TUI", spoken: "T U I", matchMode: "case-insensitive" },
  { display: "SSR", spoken: "S S R", matchMode: "case-insensitive" },
  { display: "TLS", spoken: "T L S", matchMode: "case-insensitive" },
  { display: "SSH", spoken: "S S H", matchMode: "case-insensitive" },
  { display: "UI", spoken: "U I", matchMode: "case-insensitive" },
  { display: "URL", spoken: "U R L", matchMode: "case-insensitive" },
  { display: "CPU-only", spoken: "CPU only", matchMode: "case-insensitive" },
  { display: "MIT license", spoken: "M I T license", matchMode: "case-insensitive" },
  { display: "Apache 2.0", spoken: "Apache two point zero", matchMode: "exact" },
  { display: "GPL", spoken: "G P L", matchMode: "case-insensitive" },
  { display: "AGPL", spoken: "A G P L", matchMode: "case-insensitive" },
  { display: "MPL 2.0", spoken: "M P L two point zero", matchMode: "case-insensitive" },
  { display: "Rust", spoken: "Rust", matchMode: "exact" },
  { display: "Go", spoken: "Go", matchMode: "exact" },
  { display: "LangChain", spoken: "Lang Chain", matchMode: "exact" },
  { display: "PyTorch", spoken: "Pytorch", matchMode: "exact" },
  { display: "ffmpeg", spoken: "F F M P E G", matchMode: "case-insensitive" },
  { display: "npx", spoken: "n p x", matchMode: "case-insensitive" },
  { display: "npm", spoken: "n p m", matchMode: "case-insensitive" },
  { display: "pnpm", spoken: "p n p m", matchMode: "case-insensitive" },
  { display: "pip", spoken: "pip", matchMode: "case-insensitive" },
  { display: "JSONL", spoken: "J S O N L", matchMode: "case-insensitive" },
  { display: "GitHub Actions", spoken: "GitHub Actions", matchMode: "exact" },
  { display: "macOS", spoken: "Mac O S", matchMode: "exact" },
  { display: "Linux", spoken: "Linux", matchMode: "exact" },
  { display: "Windows", spoken: "Windows", matchMode: "exact" },
  { display: "PostgreSQL", spoken: "Postgres Q L", matchMode: "exact" },
  { display: "FFI", spoken: "F F I", matchMode: "case-insensitive" },
  { display: "PEP 8", spoken: "P E P eight", matchMode: "exact" },
