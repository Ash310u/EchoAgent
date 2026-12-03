# Voice Studio: one-command install of the desktop app (Windows).
# Linux/macOS: install/app.sh
#
#   irm https://raw.githubusercontent.com/Ash310u/EchoAgent/main/install/app.ps1 | iex
#
# Downloads Voice Studio into %USERPROFILE%\.voice-studio, installs its packages
# and the voice engine (several GB, one time), and adds "Voice Studio" to the
# Start menu and the desktop. Running it again updates everything.
#
#   $env:VOICE_STUDIO_HOME   install somewhere else
#   $env:VOICE_STUDIO_REPO   clone from another URL or a local folder
#   $env:VOICE_STUDIO_REF    branch or tag to install (default main)
#   $env:SKIP_ENGINE = "1"   skip the voice engine (install it later: npm run voice:setup)
$ErrorActionPreference = "Stop"

$Repo = if ($env:VOICE_STUDIO_REPO) { $env:VOICE_STUDIO_REPO } else { "https://github.com/Ash310u/EchoAgent.git" }
$Ref = if ($env:VOICE_STUDIO_REF) { $env:VOICE_STUDIO_REF } else { "main" }
$Dir = if ($env:VOICE_STUDIO_HOME) { $env:VOICE_STUDIO_HOME } else { Join-Path $env:USERPROFILE ".voice-studio" }

function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "x $text" -ForegroundColor Red; exit 1 }

Write-Host "Voice Studio installer" -ForegroundColor White
Write-Host "Installs into $Dir"

# ---- 1. requirements ---------------------------------------------------------
Step "Checking requirements"
$hints = @{
  git = "winget install --id Git.Git -e"
  node = "winget install --id OpenJS.NodeJS.LTS -e"
  npm = "winget install --id OpenJS.NodeJS.LTS -e"
  ffmpeg = "winget install --id Gyan.FFmpeg -e"
  ffprobe = "winget install --id Gyan.FFmpeg -e"
}
$missing = $false
foreach ($tool in "git", "node", "npm", "ffmpeg", "ffprobe") {
  if (Get-Command $tool -ErrorAction SilentlyContinue) { Write-Host "  ok  $tool" }
  else { Write-Host "  --  $tool missing: $($hints[$tool])"; $missing = $true }
}
if ($missing) { Fail "Install the missing tools above, open a new terminal, then run this command again." }
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)"
if ($LASTEXITCODE -ne 0) { Fail "Node.js 22.5 or newer is needed (found $(node --version)). $($hints.node)" }

if ($env:SKIP_ENGINE -ne "1" -and -not (Get-Command uv -ErrorAction SilentlyContinue) -and -not (Get-Command py -ErrorAction SilentlyContinue)) {
  Step "Installing uv (a Python manager for the voice engine, into your user folder)"
  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
  $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
}

# ---- 2. download or update ----------------------------------------------------
if (Test-Path (Join-Path $Dir ".git")) {
  Step "Updating Voice Studio"
  git -C $Dir fetch --quiet --depth 1 origin $Ref
  git -C $Dir checkout --quiet -B $Ref FETCH_HEAD
} else {
  if (Test-Path $Dir) { Fail "$Dir exists but is not a Voice Studio folder. Move it away or set VOICE_STUDIO_HOME." }
  Step "Downloading Voice Studio"
  git clone --quiet --depth 1 --branch $Ref $Repo $Dir
}
if ($LASTEXITCODE -ne 0) { Fail "Could not download Voice Studio." }
Set-Location $Dir

# ---- 3. packages and the desktop runtime -----------------------------------------
Step "Installing packages"
npm install --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE -ne 0) { Fail "npm install failed." }
node desktop/launch.mjs --check
if ($LASTEXITCODE -ne 0) { Fail "The desktop runtime could not start." }
if (-not (Test-Path ".env")) { Copy-Item ".env.example" ".env" }

# ---- 4. voice engine -------------------------------------------------------------
if ($env:SKIP_ENGINE -eq "1") {
  Step "Skipping the voice engine (SKIP_ENGINE=1). Install it later with: cd $Dir; npm run voice:setup"
} else {
  Step "Installing the voice engine (several GB the first time; this takes a while)"
  cmd /c "install\voice.bat < nul"
  if ($LASTEXITCODE -ne 0) { Fail "The voice engine did not install. Fix the error above and run this command again." }
}

# ---- 5. shortcuts ----------------------------------------------------------------
Step "Adding Voice Studio to the Start menu and the desktop"
$node = (Get-Command node).Source
$electron = Join-Path $Dir "node_modules\electron\dist\electron.exe"
$icon = if (Test-Path $electron) { "$electron,0" } else { "" }
$shell = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath("Programs")) "Voice Studio.lnk"),
  (Join-Path ([Environment]::GetFolderPath("Desktop")) "Voice Studio.lnk")
)
foreach ($path in $targets) {
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = $node
  $link.Arguments = "`"$Dir\desktop\launch.mjs`""
  $link.WorkingDirectory = $Dir
  $link.WindowStyle = 7   # minimized: the launcher's console stays out of the way
  if ($icon) { $link.IconLocation = $icon }
  $link.Description = "Voice Studio"
  $link.Save()
  Write-Host "  shortcut  $path"
}

Step "Voice Studio is installed"
Write-Host "Open it from the Start menu or the desktop shortcut."
Write-Host "Podcasts need a Groq key: set GROQ_API_KEY in $Dir\.env"
