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

