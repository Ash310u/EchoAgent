#!/bin/bash
# macOS double-click wrapper for the voice-cloning engine installer.
# Finder runs .command files in Terminal; everything lives in voice.sh.
cd "$(dirname "$0")"
exec ./voice.sh "$@"
