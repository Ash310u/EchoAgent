# Podcast Studio

Turn a research paper (or any document) into a finished conversation between
two to four voices, with one command and no manual step in between.

## Plan

1. **Read** a PDF, PowerPoint, Word, text or HTML file, or a web address.
2. **Write** the dialogue with a Groq model: notes per part of the document,
   then an outline, then one scene at a time. The free tier allows 8,000
   tokens a minute, so no request may carry the whole paper.
3. **Cast** each speaker to a voice: a built profile, or `ai`, the voice that
   ships with the engine.
4. **Plan** an ordered array of clips. Every clip names its speaker and voice
   id. One person may speak several times in a row; the order of the array is
   the order of the episode.
5. **Speak** each clip. One worker holds one copy of the model and switches
   between voices, so the number of speakers does not change GPU memory use.
   Finished clips are kept, so a stopped run continues where it ended.
6. **Join** the clips strictly one after another, with pauses that depend on
   who speaks next and the same loudness for every speaker.
7. **Export** WAV, MP3, a transcript and the timeline.

There is no review step. Automatic checks on the script replace it.
