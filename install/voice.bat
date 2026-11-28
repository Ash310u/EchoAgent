@echo off
rem GitHub Showcase - voice-cloning engine installer (Windows)
rem Linux/macOS: use install/voice.sh
rem
rem Creates .venv-voice (Python 3.11 + PyTorch + Chatterbox + faster-whisper)
rem and downloads the engine weights (~3 GB, one time). Set SKIP_MODELS=1 to skip.
setlocal enabledelayedexpansion
cd /d "%~dp0.."

echo === Installing the voice-cloning engine (.venv-voice) ===
echo.

if exist .venv-voice\Scripts\python.exe (
  echo Reusing existing .venv-voice
  goto packages
)
where uv >nul 2>nul && (
  uv venv --python 3.11 .venv-voice || goto fail
  goto packages
)
where py >nul 2>nul && (
  py -3.11 -m venv .venv-voice && goto packages
  py -3.12 -m venv .venv-voice && goto packages
)
echo Python 3.10-3.12 is required for the voice engine, and uv was not found.
echo Easiest fix: install uv from https://docs.astral.sh/uv/getting-started/installation/
echo then re-run this file.
pause
exit /b 1

:packages
set "VPY=.venv-voice\Scripts\python.exe"
%VPY% -m pip install --upgrade pip --quiet
rem PyPI torch for Windows is CPU-only; use the CUDA build when an NVIDIA GPU is present.
where nvidia-smi >nul 2>nul && (
  echo NVIDIA GPU found - installing CUDA PyTorch...
  %VPY% -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124 || goto fail
)
%VPY% -m pip install "setuptools<81" wheel cython "numpy>=1.24,<1.27" || goto fail
%VPY% -m pip install -r requirements-voice.txt || goto fail
%VPY% -c "import chatterbox, faster_whisper, torch; print(engine imports OK, torch, torch.__version__, CUDA if torch.cuda.is_available() else CPU only)" || goto fail

if "%SKIP_MODELS%"=="1" (
  echo SKIP_MODELS=1 - weights will download on the first build instead.
) else (
  echo Downloading the engine and recogniser weights, about 3 GB, one time...
  %VPY% tools\python\voice_clone.py warmup || goto fail
)

echo.
echo Voice engine ready: .venv-voice
echo Next:  npm run voice:clone -- check
echo        npm run voice:clone -- init your-name
pause
exit /b 0

:fail
echo.
echo Voice engine installation failed - see the messages above.
pause
exit /b 1
