#!/bin/bash
# Voice Studio: one-command install of the desktop app (Linux & macOS).
# Windows: install/app.ps1
#
#   curl -fsSL https://raw.githubusercontent.com/Ash310u/EchoAgent/main/install/app.sh | bash
#
# It downloads Voice Studio into ~/.voice-studio, installs its packages and the
# voice engine (several GB, one time), and adds a "Voice Studio" entry to the
# app menu plus a `voice-studio` command. Running it again updates everything.
#
#   VOICE_STUDIO_HOME=...   install somewhere else (default ~/.voice-studio)
#   VOICE_STUDIO_REPO=...   clone from another URL or a local folder
#   VOICE_STUDIO_REF=...    branch or tag to install (default main)
#   SKIP_ENGINE=1           skip the voice engine (install it later: npm run voice:setup)
set -euo pipefail

REPO="${VOICE_STUDIO_REPO:-https://github.com/Ash310u/EchoAgent.git}"
REF="${VOICE_STUDIO_REF:-main}"
DIR="${VOICE_STUDIO_HOME:-$HOME/.voice-studio}"
BIN_DIR="$HOME/.local/bin"
OS="$(uname -s)"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
step() { printf '\n\033[1;34m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mx\033[0m %s\n' "$*" >&2; exit 1; }

hint() {
  # How to install a missing tool on this system.
  local tool="$1"
  if [ "$OS" = "Darwin" ]; then
    case "$tool" in node) echo "brew install node" ;; *) echo "brew install $tool" ;; esac
  elif command -v apt-get >/dev/null 2>&1; then
    case "$tool" in node) echo "see https://nodejs.org/en/download (Node 22 or newer)" ;; *) echo "sudo apt-get install -y $tool" ;; esac
  elif command -v pacman >/dev/null 2>&1; then
    case "$tool" in node) echo "sudo pacman -S nodejs npm" ;; *) echo "sudo pacman -S $tool" ;; esac
  elif command -v dnf >/dev/null 2>&1; then
    case "$tool" in node) echo "sudo dnf install nodejs" ;; *) echo "sudo dnf install $tool" ;; esac
  else
    echo "install $tool with your package manager"
  fi
}

bold "Voice Studio installer"
echo "Installs into $DIR"

# ---- 1. requirements ---------------------------------------------------------
step "Checking requirements"
missing=0
for tool in git node npm ffmpeg ffprobe; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf '  ok  %s\n' "$tool"
  else
    case "$tool" in npm) package=node ;; ffprobe) package=ffmpeg ;; *) package="$tool" ;; esac
    printf '  --  %s missing: %s\n' "$tool" "$(hint "$package")"
    missing=1
  fi
done
[ "$missing" = 0 ] || fail "Install the missing tools above, then run this command again."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)' \
  || fail "Node.js 22.5 or newer is needed (found $(node --version)). $(hint node)"

# uv brings its own Python 3.11 for the voice engine (PyTorch needs 3.10-3.12).
if [ "${SKIP_ENGINE:-0}" != "1" ] && ! command -v uv >/dev/null 2>&1 \
   && ! command -v python3.11 >/dev/null 2>&1 && ! command -v python3.12 >/dev/null 2>&1 && ! command -v python3.10 >/dev/null 2>&1; then
  step "Installing uv (a Python manager for the voice engine, into your home folder)"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
fi

# ---- 2. download or update ----------------------------------------------------
if [ -d "$DIR/.git" ]; then
  step "Updating Voice Studio"
  git -C "$DIR" fetch --quiet --depth 1 origin "$REF"
  git -C "$DIR" checkout --quiet -B "$REF" FETCH_HEAD
else
  [ -e "$DIR" ] && fail "$DIR exists but is not a Voice Studio folder. Move it away or set VOICE_STUDIO_HOME."
  step "Downloading Voice Studio"
  git clone --quiet --depth 1 --branch "$REF" "$REPO" "$DIR"
fi
cd "$DIR"

# ---- 3. packages and the desktop runtime -----------------------------------------
step "Installing packages"
npm install --no-audit --no-fund --loglevel=error
node desktop/launch.mjs --check   # downloads the Electron runtime if npm skipped it

[ -f .env ] || cp .env.example .env

# ---- 4. voice engine -------------------------------------------------------------
if [ "${SKIP_ENGINE:-0}" = "1" ]; then
  step "Skipping the voice engine (SKIP_ENGINE=1). Install it later with: cd $DIR && npm run voice:setup"
else
  step "Installing the voice engine (several GB the first time; this takes a while)"
  bash install/voice.sh
fi

# ---- 5. launchers ----------------------------------------------------------------
step "Adding Voice Studio to your apps"
NODE_BIN="$(command -v node)"
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/voice-studio" <<EOF
#!/bin/sh
# Opens the Voice Studio desktop app (installed by install/app.sh).
exec "$NODE_BIN" "$DIR/desktop/launch.mjs" "\$@"
EOF
chmod +x "$BIN_DIR/voice-studio"
echo "  command   $BIN_DIR/voice-studio"

if [ "$OS" = "Darwin" ]; then
  APP="$HOME/Applications/Voice Studio.app"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cat > "$APP/Contents/MacOS/voice-studio" <<EOF
#!/bin/sh
exec "$NODE_BIN" "$DIR/desktop/launch.mjs"
EOF
  chmod +x "$APP/Contents/MacOS/voice-studio"
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    ICONSET="$(mktemp -d)/icon.iconset"; mkdir -p "$ICONSET"
    for size in 16 32 128 256 512; do
      sips -z $size $size tools/voice/icon.png --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
      sips -z $((size * 2)) $((size * 2)) tools/voice/icon.png --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
    done
    iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/icon.icns" || true
  fi
  cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Voice Studio</string>
  <key>CFBundleDisplayName</key><string>Voice Studio</string>
  <key>CFBundleIdentifier</key><string>local.voice-studio.launcher</string>
  <key>CFBundleExecutable</key><string>voice-studio</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSMicrophoneUsageDescription</key><string>Voice Studio records your voice to clone it.</string>
</dict></plist>
EOF
  echo "  app       $APP"
else
  APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  mkdir -p "$APPS"
  cat > "$APPS/voice-studio.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Voice Studio
Comment=Clone your voice and turn papers into podcasts, on this computer
Exec="$NODE_BIN" "$DIR/desktop/launch.mjs"
Icon=$DIR/tools/voice/icon.png
Terminal=false
Categories=AudioVideo;Audio;
StartupWMClass=voice-studio
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
  echo "  menu      $APPS/voice-studio.desktop"
fi

# ---- done --------------------------------------------------------------------
step "Voice Studio is installed"
echo "Open it from your app menu, or run:  voice-studio"
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) echo "(add $BIN_DIR to your PATH to use the voice-studio command)" ;; esac
echo "Podcasts need a Groq key: set GROQ_API_KEY in $DIR/.env"
