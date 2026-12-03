"""Who says what in a recorded conversation (runs in .venv-voice).

Used to learn the style of a podcast from real episodes. For each audio file:

  1. transcribe with faster-whisper, with word times
  2. cut the speech into short units at pauses and sentence ends
  3. tell the speakers apart by voice: embed each unit with the cloning
     engine's speaker encoder and cluster the embeddings
  4. join consecutive units of one speaker into turns
  5. find the host: with several episodes of one show, the voice that is in
     all of them; with one file, the speaker who asks more questions per word

Prints one protocol line, "@@style {json}", with the turns of every file.
Only the TypeScript side decides what to keep; the transcripts stay local.

    python -I analyze_style.py --speakers 2 a.m4a b.webm
"""

import argparse
import json
import os
import sys
import time
import warnings

PROTOCOL = sys.stdout
sys.stdout = sys.stderr
warnings.filterwarnings("ignore")
os.environ.setdefault("TQDM_DISABLE", "1")

import numpy as np  # noqa: E402

SAMPLE_RATE = 16_000
UNIT_MAX_SEC = 6.0
UNIT_GAP_SEC = 0.45
TURN_GAP_SEC = 1.5
CLUSTER_MIN_SEC = 1.5


def log(message):
    print(f"[style] {message}", file=sys.stderr, flush=True)


def emit(payload):
    PROTOCOL.write("@@style " + json.dumps(payload) + "\n")
    PROTOCOL.flush()


def transcribe(model, path):
    segments, info = model.transcribe(path, word_timestamps=True, vad_filter=True, beam_size=1)
    words = [w for segment in segments for w in (segment.words or [])]
    return words, info.duration


def units_from_words(words):
    """Short stretches of speech, cut at pauses, sentence ends and a length cap."""
    units, current = [], []
    for word in words:
        if current:
            gap = word.start - current[-1].end
            long = word.end - current[0].start > UNIT_MAX_SEC
            sentence_end = current[-1].word.strip().endswith((".", "?", "!"))
            if gap > UNIT_GAP_SEC or long or sentence_end:
                units.append(current)
                current = []
        current.append(word)
    if current:
        units.append(current)
    return [
        {"start": u[0].start, "end": u[-1].end, "text": "".join(w.word for w in u).strip()}
        for u in units
    ]


def load_encoder(device):
    import glob

    import torch
    from chatterbox.models.voice_encoder import VoiceEncoder
    from safetensors.torch import load_file

    pattern = os.path.expanduser("~/.cache/huggingface/hub/models--ResembleAI--chatterbox/snapshots/*/ve.safetensors")
    files = glob.glob(pattern)
    if not files:
        raise RuntimeError("speaker encoder weights not found; run npm run voice:setup first")
    encoder = VoiceEncoder()
    encoder.load_state_dict(load_file(files[0]))
    return torch, encoder.to(device).eval()


def embed_units(torch, encoder, audio, units):
    wavs = []
    for unit in units:
        a = int(unit["start"] * SAMPLE_RATE)
        b = max(a + int(0.4 * SAMPLE_RATE), int(unit["end"] * SAMPLE_RATE))
        wavs.append(audio[a:b])
    with torch.inference_mode():
        return encoder.embeds_from_wavs(wavs, sample_rate=SAMPLE_RATE, batch_size=16)


def cluster(embeddings, durations, speakers):
    """Cluster the longer units (reliable voices), then give every unit its nearest voice.

    Average-linkage clustering put a few odd units in a cluster of their own
    and everything else in the other; k-means splits by the two big voices.
    """
    from sklearn.cluster import KMeans

    reliable = np.where(durations >= CLUSTER_MIN_SEC)[0]
    if len(reliable) < speakers * 2:
        reliable = np.arange(len(embeddings))
    # Embeddings are unit length, so k-means on them follows cosine similarity.
    labels = KMeans(n_clusters=speakers, n_init=10, random_state=0).fit_predict(embeddings[reliable])
    centroids = np.stack([embeddings[reliable][labels == k].mean(axis=0) for k in range(speakers)])
    centroids /= np.linalg.norm(centroids, axis=1, keepdims=True)
    return (embeddings @ centroids.T).argmax(axis=1), centroids


def join_turns(units, labels):
    turns = []
    for unit, label in zip(units, labels):
        speaker = chr(ord("A") + int(label))
        last = turns[-1] if turns else None
        if last and last["speaker"] == speaker and unit["start"] - last["end"] < TURN_GAP_SEC:
            last["end"] = unit["end"]
            last["text"] = f"{last['text']} {unit['text']}"
        else:
            turns.append({"speaker": speaker, "start": round(unit["start"], 2), "end": round(unit["end"], 2), "text": unit["text"]})
    for turn in turns:
        turn["end"] = round(turn["end"], 2)
    return turns


def guess_host(turns):
    """The host asks: the speaker with the most questions per word spoken."""
    stats = {}
    for turn in turns:
        s = stats.setdefault(turn["speaker"], {"questions": 0, "words": 0, "turns": 0})
        s["questions"] += turn["text"].count("?")
        s["words"] += len(turn["text"].split())
        s["turns"] += 1
    host = max(stats, key=lambda k: stats[k]["questions"] / max(1, stats[k]["words"]))
    return host, stats


def same_voice_across(centroids_per_file):
    """Pick one speaker per file so that the picked voices are as alike as possible.

    Episodes of one show share their host, so the host is the voice that
    recurs. Brute force over every choice; a style uses only a few files.
    """
    import itertools

    best, best_score = None, -2.0
    for choice in itertools.product(*[range(len(c)) for c in centroids_per_file]):
        picked = np.stack([c[k] for c, k in zip(centroids_per_file, choice)])
        sims = picked @ picked.T
        score = (sims.sum() - len(picked)) / (len(picked) * (len(picked) - 1))
        if score > best_score:
            best, best_score = choice, score
    return best, best_score


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--speakers", type=int, default=2)
    parser.add_argument("--whisper-model", default="small.en")
    parser.add_argument("--same-host", action=argparse.BooleanOptionalAction, default=True,
                        help="the files are episodes of one show: the recurring voice is the host")
    parser.add_argument("--device", default=os.environ.get("VOICE_DEVICE", "auto"))
    parser.add_argument("files", nargs="+")
    args = parser.parse_args()

    import librosa
    import torch
    from faster_whisper import WhisperModel

    device = "cuda" if args.device in ("auto", "cuda") and torch.cuda.is_available() else "cpu"
    asr = WhisperModel(args.whisper_model, device=device, compute_type="float16" if device == "cuda" else "int8")
    torch_mod, encoder = load_encoder(device)

    results, centroids_per_file = [], []
    for path in args.files:
        started = time.time()
        words, duration = transcribe(asr, path)
        units = units_from_words(words)
        audio, _ = librosa.load(path, sr=SAMPLE_RATE, mono=True)
        embeddings = embed_units(torch_mod, encoder, audio, units)
        durations = np.array([u["end"] - u["start"] for u in units])
        labels, centroids = cluster(embeddings, durations, args.speakers)
        centroids_per_file.append(centroids)
        turns = join_turns(units, labels)
        host, stats = guess_host(turns)
        log(f"{os.path.basename(path)}: {duration / 60:.1f} min, {len(turns)} turns, {time.time() - started:.0f}s")
        results.append({"file": path, "durationSec": round(duration, 1), "host": host, "hostBy": "questions", "speakers": stats, "turns": turns})
    if len(results) > 1 and args.same_host:
        choice, score = same_voice_across(centroids_per_file)
        log(f"the recurring voice matches itself across files at {score:.2f}")
        for result, k in zip(results, choice):
            result["host"], result["hostBy"] = chr(ord("A") + k), "recurring voice"
    for result in results:
        log(f"{os.path.basename(result['file'])}: host {result['host']} ({result['hostBy']})")
    emit({"files": results})


if __name__ == "__main__":
    main()
