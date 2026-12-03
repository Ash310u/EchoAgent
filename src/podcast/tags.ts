/**
 * Sound tags the Turbo voice engine performs instead of reading them out:
 * "[laugh] No way." laughs, then speaks. Only tags that worked in Ashu's
 * cloned voice are allowed; anything else in brackets is removed.
 */

export const SOUND_TAGS = ["laugh", "chuckle", "sigh", "gasp", "happy", "surprised", "sarcastic"] as const;
export type SoundTag = (typeof SOUND_TAGS)[number];

/** Tags that are laughter, which a reply usually follows quickly. */
export const LAUGH_TAGS: readonly SoundTag[] = ["laugh", "chuckle"];

const ANY_BRACKET = /\[\s*([^\]]*?)\s*\]/g;

/** Keep known tags (lower-cased), drop every other bracketed text. */
export function normalizeTags(text: string): string {
  return text
    .replace(ANY_BRACKET, (_, inner: string) => {
      const tag = inner.toLowerCase();
      return (SOUND_TAGS as readonly string[]).includes(tag) ? ` [${tag}] ` : " ";
    })
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .trim();
}

export function stripTags(text: string): string {
  return text.replace(ANY_BRACKET, " ").replace(/\s+/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
}

export function tagsIn(text: string): SoundTag[] {
  return [...text.matchAll(ANY_BRACKET)]
    .map(match => match[1].toLowerCase())
    .filter((tag): tag is SoundTag => (SOUND_TAGS as readonly string[]).includes(tag));
}

export function startsWithLaugh(text: string): boolean {
  const first = text.trim().match(/^\[\s*([a-z]+)\s*\]/i);
  return Boolean(first && (LAUGH_TAGS as readonly string[]).includes(first[1].toLowerCase()));
}
