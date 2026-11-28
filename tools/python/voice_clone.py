"""Voice-cloning toolbox for the showcase pipeline (runs in .venv-voice).

The TypeScript side (src/voice-clone/) makes every decision; this file only
does the heavy lifting that needs PyTorch / faster-whisper:

  analyze   transcribe recordings, cut them into line-sized clips, measure
            loudness / noise / clipping for each clip
  profile   build the cached voice conditioning (conds.pt) from the chosen
            reference clips, average the speaker embedding over many clips,
            then synthesize self-test sentences and score their similarity
  serve     long-lived synthesis worker: loads the model and the profile once,
            then answers one JSON request per stdin line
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

