"""Voice-cloning toolbox for the showcase pipeline (runs in .venv-voice).

The TypeScript side (src/voice-clone/) makes every decision; this file only
does the heavy lifting that needs PyTorch / faster-whisper:

  analyze   transcribe recordings, cut them into line-sized clips, measure
            loudness / noise / clipping for each clip
  profile   build the cached voice conditioning (conds.pt) from the chosen
            reference clips, average the speaker embedding over many clips,
            then synthesize self-test sentences and score their similarity
  serve     long-lived synthesis worker: loads the model and one or more
            voices once, then answers one JSON request per stdin line.
            "model": "turbo" loads Chatterbox Turbo instead, which follows
            tags such as [laugh] and [sigh] written in the text
  warmup    download the engine and recogniser weights ahead of time

Protocol lines written to stdout start with "@@voice " followed by JSON.
Everything else (library logs, progress bars) goes to stderr, so a chatty
dependency can never corrupt the protocol.
"""

import argparse
import json
import math
import os
import sys
import time
import warnings

PROTOCOL = sys.stdout
sys.stdout = sys.stderr
warnings.filterwarnings("ignore")
os.environ.setdefault("TQDM_DISABLE", "1")
# Laptop GPUs are shared with the desktop: let PyTorch grow its pool in
# segments instead of failing on fragmentation.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


def emit(payload):
    PROTOCOL.write("@@voice " + json.dumps(payload) + "\n")
    PROTOCOL.flush()


def log(message):
    sys.stderr.write(f"[voice] {message}\n")
    sys.stderr.flush()


# --------------------------------------------------------------------------
# Audio measurement
# --------------------------------------------------------------------------

FRAME_SEC = 0.02


def to_db(value):
    return 20.0 * math.log10(max(float(value), 1e-9))


def frame_rms(samples, sample_rate):
    size = max(1, int(sample_rate * FRAME_SEC))
    count = len(samples) // size
    if count == 0:
        return np.array([float(np.sqrt(np.mean(samples ** 2)))]) if len(samples) else np.array([0.0])
    frames = samples[: count * size].reshape(count, size)
    return np.sqrt(np.mean(frames ** 2, axis=1))


def measure(samples, sample_rate, noise_floor_db=None):
    """Loudness and cleanliness metrics for one clip (float32, -1..1)."""
    if len(samples) == 0:
        return {
            "durationSec": 0.0, "peakDb": -180.0, "rmsDb": -180.0,
            "noiseFloorDb": -180.0, "speechLevelDb": -180.0, "snrDb": 0.0,
            "clippingRatio": 0.0,
        }
    rms = frame_rms(samples, sample_rate)
    levels = np.array([to_db(v) for v in rms])
    floor = noise_floor_db if noise_floor_db is not None else float(np.percentile(levels, 10))
    speech = float(np.percentile(levels, 90))
    return {
        "durationSec": round(len(samples) / float(sample_rate), 3),
        "peakDb": round(to_db(np.max(np.abs(samples))), 2),
        "rmsDb": round(to_db(np.sqrt(np.mean(samples ** 2))), 2),
        "noiseFloorDb": round(floor, 2),
        "speechLevelDb": round(speech, 2),
        "snrDb": round(speech - floor, 2),
        "clippingRatio": round(float(np.mean(np.abs(samples) >= 0.999)), 6),
    }


def load_mono(path):
    samples, sample_rate = sf.read(path, dtype="float32", always_2d=True)
    return samples.mean(axis=1), sample_rate


# --------------------------------------------------------------------------
# analyze
# --------------------------------------------------------------------------

# A reader pauses ~1 s between script lines; a gap this long ends a clip.
CLIP_GAP_SEC = 0.5
SOFT_MAX_CLIP_SEC = 10.0
HARD_MAX_CLIP_SEC = 18.0


def group_words(words):
    """Split a recording's word stream into line-sized clips."""
    clips, current = [], []
    for word in words:
        if current:
            gap = word["start"] - current[-1]["end"]
            length = current[-1]["end"] - current[0]["start"]
            sentence_end = current[-1]["word"].strip().endswith((".", "!", "?"))
            if (
                gap >= CLIP_GAP_SEC
                or (length >= SOFT_MAX_CLIP_SEC and sentence_end)
                or length >= HARD_MAX_CLIP_SEC
            ):
                clips.append(current)
                current = []
        current.append(word)
    if current:
        clips.append(current)
    return clips


def resolve_device(requested):
    if requested != "auto":
        return requested
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
    except Exception:  # noqa: BLE001
        pass
    return "cpu"


def cmd_analyze(args):
    from faster_whisper import WhisperModel

    with open(args.inputs, encoding="utf-8") as handle:
        inputs = json.load(handle)
    device = resolve_device(args.device)
    whisper_device = "cuda" if device == "cuda" else "cpu"
    compute = "float16" if whisper_device == "cuda" else "int8"
    log(f"loading recogniser {args.whisper_model} on {whisper_device} ({compute})")
    model = WhisperModel(args.whisper_model, device=whisper_device, compute_type=compute)
    os.makedirs(args.clips_dir, exist_ok=True)

    files = []
    for index, item in enumerate(inputs):
        path = item["converted"]
        samples, sample_rate = load_mono(path)
        log(f"[{index + 1}/{len(inputs)}] transcribing {os.path.basename(item['source'])}")
        segments, _info = model.transcribe(
            path,
            language="en",
            word_timestamps=True,
            vad_filter=True,
            beam_size=5,
            condition_on_previous_text=False,
        )
        words, no_speech = [], {}
        for segment in segments:
            for word in segment.words or []:
                entry = {
                    "start": float(word.start),
                    "end": float(word.end),
                    "word": word.word,
                    "probability": float(word.probability),
                    "segment": segment.id,
                }
                words.append(entry)
            no_speech[segment.id] = float(segment.no_speech_prob)

        # Room tone: every frame outside the spoken words.
        rms = frame_rms(samples, sample_rate)
        spoken = np.zeros(len(rms), dtype=bool)
        for word in words:
            a = int(word["start"] / FRAME_SEC)
            b = int(math.ceil(word["end"] / FRAME_SEC))
            spoken[max(0, a):min(len(rms), b)] = True
        gaps = rms[~spoken]
        if len(gaps) >= 10:
            noise_floor_db = float(np.percentile([to_db(v) for v in gaps], 50))
        else:
            noise_floor_db = float(np.percentile([to_db(v) for v in rms], 10))

        groups = group_words(words)
        clips = []
        total = len(samples) / float(sample_rate)
        for clip_index, group in enumerate(groups):
            previous_end = groups[clip_index - 1][-1]["end"] if clip_index > 0 else 0.0
            next_start = groups[clip_index + 1][0]["start"] if clip_index + 1 < len(groups) else total
            start = max(previous_end, group[0]["start"] - 0.12, 0.0)
            end = min(next_start, group[-1]["end"] + 0.2, total)
            a, b = int(start * sample_rate), int(end * sample_rate)
            piece = samples[a:b]
            clip_id = f"{item['id']}-{clip_index + 1:03d}"
            clip_file = os.path.join(args.clips_dir, f"{clip_id}.wav")
            sf.write(clip_file, piece, sample_rate, subtype="PCM_16")
            probabilities = [max(w["probability"], 1e-6) for w in group]
            clips.append({
                "id": clip_id,
                "sourceFile": item["source"],
                "clipFile": clip_file,
                "startSec": round(start, 3),
                "endSec": round(end, 3),
                "durationSec": round(end - start, 3),
                "text": "".join(w["word"] for w in group).strip(),
                "avgLogprob": round(float(np.mean(np.log(probabilities))), 4),
                "noSpeechProb": round(max(no_speech.get(w["segment"], 0.0) for w in group), 4),
                "metrics": measure(piece, sample_rate, noise_floor_db),
                "expectedLineId": item.get("expectedLineId"),
            })
        files.append({
            "source": item["source"],
            "converted": path,
            "metrics": measure(samples, sample_rate, noise_floor_db),
            "clips": len(clips),
        })
        for clip in clips:
            emit({"clip": clip})
    emit({"done": True, "files": files})


# --------------------------------------------------------------------------
# Engine helpers
# --------------------------------------------------------------------------


def use_bf16(torch, device):
    """bfloat16 for the 0.5B text-to-speech transformer on GPUs that support it.

    Halves its weights (peak VRAM ~3.4 GB → ~2.4 GB) with no measurable loss
    in speaker similarity, so the engine fits next to a desktop's own GPU use.
    VOICE_PRECISION=fp32 turns it off.
    """
    if device != "cuda" or os.environ.get("VOICE_PRECISION", "").lower() == "fp32":
        return False
    return bool(torch.cuda.is_bf16_supported())


TURBO = "turbo"


def load_engine(device, kind="standard"):
    import torch

    started = time.time()
    if kind == TURBO:
        # Turbo is small enough to stay in fp32 (~2.7 GB); it has no
        # exaggeration control, but it laughs, sighs and chuckles on cue.
        from chatterbox.tts_turbo import ChatterboxTurboTTS

        model = ChatterboxTurboTTS.from_pretrained(device=device)
        model.kind = TURBO
        log(f"turbo engine loaded on {device} in {time.time() - started:.1f}s")
        return torch, model

    from chatterbox.tts import ChatterboxTTS

    if use_bf16(torch, device):
        # Load on the CPU, shrink the transformer, then move: the fp32 copy
        # never has to fit on the GPU.
        model = ChatterboxTTS.from_pretrained(device="cpu")
        model.t3.to(dtype=torch.bfloat16).to(device)
        model.s3gen.to(device)
        model.ve.to(device)
        model.device = device
        precision = "bf16"
    else:
        model = ChatterboxTTS.from_pretrained(device=device)
        precision = "fp32"
    model.kind = "standard"
    log(f"engine loaded on {device} ({precision}) in {time.time() - started:.1f}s")
    return torch, model


def ready_conds(torch, model, exaggeration):
    """Match the conditioning to the transformer's dtype and the energy setting.

    Setting emotion_adv here (instead of letting generate() rebuild it) keeps
    it in the transformer's dtype. Turbo has no such setting.
    """
    if getattr(model, "kind", "") == TURBO:
        return
    dtype = next(model.t3.parameters()).dtype
    cond = model.conds.t3
    cond.emotion_adv = exaggeration * torch.ones(1, 1, 1)
    model.conds.t3 = cond.to(device=model.device)
    for key, value in vars(model.conds.t3).items():
        if torch.is_tensor(value) and value.is_floating_point():
            setattr(model.conds.t3, key, value.to(dtype))


def embed_files(model, files):
    import librosa
    import torch
    from chatterbox.models.s3tokenizer import S3_SR

    wavs = [librosa.load(path, sr=S3_SR)[0] for path in files]
    with torch.inference_mode():
        return model.ve.embeds_from_wavs(wavs, sample_rate=S3_SR, batch_size=8)


def is_oom(error):
    return "out of memory" in str(error).lower()


def free_gpu(model=None):
    import gc

    import torch

    del model
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


GPU_FULL_HINT = (
    "the GPU ran out of memory (other apps are using it); continuing on the CPU, "
    "which is slower. Close GPU-heavy apps or set VOICE_DEVICE=cpu to skip the GPU attempt."
)


def trim_silence(wav, sample_rate, threshold_db=-50.0, lead_sec=0.06, tail_sec=0.12, below_speech_db=28.0):
    """Cut leading and trailing silence, keeping a little air on both sides.

    The engine sometimes keeps generating a faint rumble for a few seconds
    after the last word. That tail sits well above digital silence, so the
    cut-off follows the speech itself: anything more than `below_speech_db`
    under the loud part of the sentence counts as silence at the edges.
    """
    rms = frame_rms(wav, sample_rate)
    levels = np.array([to_db(v) for v in rms])
    if len(levels) == 0:
        return wav
    speech_db = float(np.percentile(levels, 95))
    threshold_db = max(threshold_db, speech_db - below_speech_db)
    loud = np.where(levels > threshold_db)[0]
    if len(loud) == 0:
        return wav
    size = int(sample_rate * FRAME_SEC)
    a = max(0, loud[0] * size - int(sample_rate * lead_sec))
    b = min(len(wav), (loud[-1] + 1) * size + int(sample_rate * tail_sec))
    return wav[a:b]


def shorten_pauses(wav, sample_rate, below_speech_db=28.0, max_pause_sec=0.45, keep_pause_sec=0.3):
    """Shorten over-long quiet gaps inside an utterance.

    Between sentences the engine sometimes leaves a gap of several seconds
    filled with faint rumble. Any quiet run longer than `max_pause_sec` is cut
    down to `keep_pause_sec`, joined with short crossfades so no click is
    introduced. Normal pauses at commas and full stops are left alone.
    """
    rms = frame_rms(wav, sample_rate)
    levels = np.array([to_db(v) for v in rms])
    if len(levels) == 0:
        return wav
    threshold = float(np.percentile(levels, 95)) - below_speech_db
    size = int(sample_rate * FRAME_SEC)
    quiet = levels <= threshold
    max_frames = int(max_pause_sec / FRAME_SEC)
    keep = int(sample_rate * keep_pause_sec)
    fade = int(sample_rate * 0.015)
    pieces = []
    cursor = 0
    i = 0
    while i < len(quiet):
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < len(quiet) and quiet[j]:
            j += 1
        # only interior gaps: the edges are handled by trim_silence
        if i > 0 and j < len(quiet) and (j - i) > max_frames:
            start, end = i * size, j * size
            head_end = start + keep // 2
            tail_start = end - keep // 2
            pieces.append(np.array(wav[cursor:head_end], dtype=np.float32))
            tail = np.array(wav[tail_start:end], dtype=np.float32)
            if fade > 1 and len(pieces[-1]) > fade and len(tail) > fade:
                ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
                pieces[-1][-fade:] = pieces[-1][-fade:] * (1 - ramp) + tail[:fade] * ramp
                tail = tail[fade:]
            pieces.append(tail)
            cursor = end
        i = j
    if not pieces:
        return wav
    pieces.append(np.array(wav[cursor:], dtype=np.float32))
    return np.concatenate(pieces)


def soften_edges(wav, sample_rate, fade_in_sec=0.025, fade_out_sec=0.12):
    """Raised-cosine fades so a sentence never starts with a click or stops dead.

    The engine often ends an utterance mid-decay; without a fade the last
    breath of sound is cut straight to digital silence, which is heard as an
    abrupt stop followed by the background noise of the next sentence.
    """
    out = np.array(wav, dtype=np.float32, copy=True)
    n_in = min(len(out) // 4, int(sample_rate * fade_in_sec))
    n_out = min(len(out) // 3, int(sample_rate * fade_out_sec))
    if n_in > 1:
        out[:n_in] *= 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, n_in, dtype=np.float32))
    if n_out > 1:
        out[-n_out:] *= 0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, n_out, dtype=np.float32))
    return out


def expected_seconds(text):
    words = max(1, len(text.split()))
    return words / 2.6


def synthesize(torch, model, text, output, settings, seed):
    """Generate one utterance; re-roll when the length is implausible."""
    budget = expected_seconds(text)
    attempts = 0
    for attempt in range(3):
        attempts = attempt + 1
        torch.manual_seed(seed + attempt)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed + attempt)
        with torch.inference_mode():
            if getattr(model, "kind", "") == TURBO:
                wav = model.generate(text, temperature=settings["temperature"])
            else:
                wav = model.generate(
                    text,
                    exaggeration=settings["exaggeration"],
                    cfg_weight=settings["cfgWeight"],
                    temperature=settings["temperature"],
                )
        samples = trim_silence(wav.squeeze(0).float().cpu().numpy().astype(np.float32), model.sr)
        samples = shorten_pauses(samples, model.sr)
        samples = soften_edges(samples, model.sr)
        seconds = len(samples) / float(model.sr)
        if budget * 0.35 <= seconds <= max(4.0, budget * 2.2):
            break
        log(f"implausible length {seconds:.1f}s for ~{budget:.1f}s of text, retrying")
    sf.write(output, samples, model.sr, subtype="PCM_16")
    return {"durationSec": round(len(samples) / float(model.sr), 3), "attempts": attempts}


# --------------------------------------------------------------------------
# profile
# --------------------------------------------------------------------------


REFERENCE_MAX_SEC = 10.0


def run_profile(config, device):
    torch, model = load_engine(device)
    settings = config["settings"]

    log("building conditioning from the reference clip")
    # The engine conditions on the first 10 s; trimming first keeps memory low.
    reference, sample_rate = load_mono(config["reference"])
    trimmed = config["reference"] + ".trimmed.wav"
    sf.write(trimmed, reference[: int(REFERENCE_MAX_SEC * sample_rate)], sample_rate, subtype="PCM_16")
    with torch.inference_mode():
        model.prepare_conditionals(trimmed, exaggeration=settings["exaggeration"])
    os.remove(trimmed)

    from chatterbox.models.voice_encoder import VoiceEncoder

    embeddings = embed_files(model, config["embeddingClips"])
    speaker = VoiceEncoder.utt_to_spk_embed(embeddings)
    consistency = [float(e @ speaker) for e in embeddings]
    model.conds.t3.speaker_emb = (
        torch.from_numpy(speaker.astype(np.float32)).unsqueeze(0).to(model.conds.t3.speaker_emb.device)
    )
    # Saved in fp32 so the profile loads on any device and precision.
    model.conds.save(config["condsOut"])
    np.save(config["speakerOut"], speaker)
    log(f"speaker embedding averaged over {len(embeddings)} clips")
    ready_conds(torch, model, settings["exaggeration"])

    os.makedirs(config["selftestDir"], exist_ok=True)
    samples = []
    for index, text in enumerate(config["selftestSentences"]):
        output = os.path.join(config["selftestDir"], f"selftest-{index + 1:02d}.wav")
        started = time.time()
        result = synthesize(torch, model, text, output, settings, settings["seed"])
        elapsed = time.time() - started
        similarity = float(embed_files(model, [output])[0] @ speaker)
        samples.append({
            "text": text,
            "file": output,
            "similarity": round(similarity, 4),
            "durationSec": result["durationSec"],
            "generateSec": round(elapsed, 2),
            "attempts": result["attempts"],
        })
        log(f"self-test {index + 1}: similarity {similarity:.3f}")
    return {
        "done": True,
        "device": device,
        "embeddingClips": len(embeddings),
        "recordingConsistency": round(float(np.mean(consistency)), 4),
        "samples": samples,
    }


def cmd_profile(args):
    with open(args.config, encoding="utf-8") as handle:
        config = json.load(handle)
    device = resolve_device(args.device)
    result, fallback = None, False
    try:
        result = run_profile(config, device)
    except Exception as error:  # noqa: BLE001
        if device == "cpu" or not is_oom(error):
            raise
        fallback = True
    if fallback:
        # Outside the except block: the traceback no longer pins the GPU model.
        log(GPU_FULL_HINT)
        free_gpu()
        result = run_profile(config, "cpu")
    emit(result)


# --------------------------------------------------------------------------
# serve
# --------------------------------------------------------------------------


def load_voices(torch, model, voices, device):
    """Conditioning for every voice. `conds: null` is the engine's own voice.

    One model serves all voices: a voice is only its conditioning (a few MB),
    so a conversation with several speakers needs no extra GPU memory.
    Turbo cannot read the standard engine's conds.pt, so it conditions on the
    profile's reference recording instead.
    """
    import copy

    from chatterbox.tts import Conditionals

    builtin = model.conds
    loaded = {}
    for voice_id, voice in voices.items():
        if getattr(model, "kind", "") == TURBO and voice.get("reference"):
            with torch.inference_mode():
                model.prepare_conditionals(voice["reference"], norm_loudness=True)
            loaded[voice_id] = model.conds
            model.conds = builtin
        elif voice.get("conds"):
            loaded[voice_id] = Conditionals.load(voice["conds"], map_location="cpu").to(device)
        elif builtin is not None:
            loaded[voice_id] = copy.deepcopy(builtin)
        else:
            raise ValueError("the engine has no built-in voice")
    return loaded


def cmd_serve(args):
    with open(args.config, encoding="utf-8") as handle:
        config = json.load(handle)
    # Older callers send one profile; newer ones a map of named voices.
    voices = config.get("voices") or {"default": {"conds": config["conds"], "settings": config["settings"]}}
    default_voice = next(iter(voices))
    device = resolve_device(args.device)
    torch = model = loaded = None
    failure = None
    for attempt_device in [device] if device == "cpu" else [device, "cpu"]:
        retry = False
        try:
            torch, model = load_engine(attempt_device, config.get("model", "standard"))
            loaded = load_voices(torch, model, voices, attempt_device)
            device, failure = attempt_device, None
            break
        except Exception as error:  # noqa: BLE001
            failure = f"{type(error).__name__}: {error}"
            retry = is_oom(error) and attempt_device != "cpu"
        model = loaded = None
        if not retry:
            break
        log(GPU_FULL_HINT)
        free_gpu()
    if failure:
        emit({"ready": False, "error": failure})
        return
    emit({"ready": True, "device": device, "sampleRate": model.sr, "voices": list(voices), "model": model.kind})
    current = None
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        request = {}
        try:
            request = json.loads(raw)
            if request.get("shutdown"):
                break
            voice_id = request.get("voice") or default_voice
            if voice_id not in voices:
                raise ValueError(f"unknown voice {voice_id!r}")
            base = voices[voice_id]["settings"]
            # Per-request delivery overrides (the Studio's sliders, a
            # speaker's energy) apply without reloading the model.
            settings = {**base, **{k: v for k, v in (request.get("settings") or {}).items() if k in base}}
            if current != (voice_id, settings["exaggeration"]):
                model.conds = loaded[voice_id]
                ready_conds(torch, model, settings["exaggeration"])
                current = (voice_id, settings["exaggeration"])
            started = time.time()
            result = synthesize(
                torch, model, request["text"], request["output"], settings,
                int(request.get("seed", settings["seed"])),
            )
            emit({
                "id": request["id"],
                "ok": True,
                "durationSec": result["durationSec"],
                "attempts": result["attempts"],
                "generateSec": round(time.time() - started, 2),
            })
        except Exception as error:  # noqa: BLE001
            emit({"id": request.get("id"), "ok": False, "error": f"{type(error).__name__}: {error}"})


# --------------------------------------------------------------------------
# warmup
# --------------------------------------------------------------------------


def cmd_warmup(args):
    device = resolve_device(args.device)
    load_engine(device)
    from faster_whisper import WhisperModel

    WhisperModel(args.whisper_model, device="cpu", compute_type="int8")
    emit({"done": True, "device": device})


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--device", default=os.environ.get("VOICE_DEVICE", "auto"))
    sub = parser.add_subparsers(dest="command", required=True)

    analyze = sub.add_parser("analyze")
    analyze.add_argument("--inputs", required=True)
    analyze.add_argument("--clips-dir", required=True)
    analyze.add_argument("--whisper-model", default="small.en")

    profile = sub.add_parser("profile")
    profile.add_argument("--config", required=True)

    serve = sub.add_parser("serve")
    serve.add_argument("--config", required=True)

    warmup = sub.add_parser("warmup")
    warmup.add_argument("--whisper-model", default="small.en")

    args = parser.parse_args()
    {"analyze": cmd_analyze, "profile": cmd_profile, "serve": cmd_serve, "warmup": cmd_warmup}[args.command](args)


if __name__ == "__main__":
    main()
