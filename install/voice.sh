#!/bin/bash
# GitHub Showcase: voice-cloning engine installer (Linux & macOS)
# Windows: use install\voice.bat
#
# Creates .venv-voice (Python 3.11 + PyTorch + Chatterbox + faster-whisper),
# then downloads the engine weights (~3 GB, one time) so the first build
# does not stall. The pipeline finds .venv-voice automatically.
#
#   SKIP_MODELS=1   skip the weight download
#   VOICE_PY=...    use this interpreter instead of uv-managed Python 3.11
set -euo pipefail
cd "$(dirname "$0")/.."

echo "=== Installing the voice-cloning engine (.venv-voice) ==="
echo

# ---- 1. environment --------------------------------------------------------
# uv is preferred: it fetches a private Python 3.11 regardless of the system
# Python (PyTorch has no wheels for very new Pythons such as 3.13/3.14).
if [ -x .venv-voice/bin/python ]; then
  echo "Reusing existing .venv-voice"
elif [ -n "${VOICE_PY:-}" ]; then
  "$VOICE_PY" -m venv .venv-voice
elif command -v uv >/dev/null 2>&1; then
  uv venv --python 3.11 .venv-voice
else
  PY=""
  for candidate in python3.11 python3.12 python3.10; do
    if command -v "$candidate" >/dev/null 2>&1; then PY="$candidate"; break; fi
  done
  if [ -z "$PY" ]; then
    echo "Python 3.10-3.12 is required for the voice engine, and uv was not found."
    echo
    echo "Easiest fix: install uv (it manages Python for you), then re-run this file:"
    echo "  https://docs.astral.sh/uv/getting-started/installation/"
    echo "Or install Python 3.11 and re-run, or point VOICE_PY at one."
    exit 1
  fi
  "$PY" -m venv .venv-voice
fi
VPY=.venv-voice/bin/python

# ---- 2. packages -------------------------------------------------------------
echo "Installing PyTorch, Chatterbox and faster-whisper (several GB the first time)…"
if command -v uv >/dev/null 2>&1; then
  INSTALL=(uv pip install --python "$VPY")
else
  "$VPY" -m pip install --upgrade pip --quiet
  INSTALL=("$VPY" -m pip install)
fi
# Build helpers first: some engine dependencies need numpy at build time.
"${INSTALL[@]}" "setuptools<81" wheel cython "numpy>=1.24,<1.27"
"${INSTALL[@]}" -r requirements-voice.txt

"$VPY" -c "import chatterbox, faster_whisper, torch; print('engine imports OK, torch', torch.__version__, '· CUDA' if torch.cuda.is_available() else '· CPU only')"

# ---- 3. weights ---------------------------------------------------------------
if [ "${SKIP_MODELS:-0}" = "1" ]; then
  echo "SKIP_MODELS=1: weights will download on the first build instead."
else
  echo "Downloading the engine and recogniser weights (~3 GB, one time)…"
  "$VPY" tools/python/voice_clone.py warmup
fi

echo
echo "Voice engine ready:  .venv-voice"
echo "Next:  npm run voice:clone -- check"
echo "       npm run voice:clone -- init <your-name>"
