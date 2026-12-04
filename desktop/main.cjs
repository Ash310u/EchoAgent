/**
 * EchoAgent desktop app (Electron).
 *
 *   npm run app             from a project checkout
 *   EchoAgent installers    built by `npm run dist` (see electron-builder.yml)
 *
 * Starts the local Voice Studio server with Electron's own Node runtime, so no
 * system Node has to be on PATH, then shows it in a native window. Closing the
 * window stops the server.
 *
 * From a checkout, the project folder holds both the app and your data. The
 * installed app keeps its own files read-only and your voices, podcasts and
 * the voice engine in a data folder (see dataFolder), and ships uv and FFmpeg
 * in resources/vendor. On first launch it offers to set up the voice engine.
 *
 * The server still listens on 127.0.0.1 only. The window may open pages of
 * that server; every other link opens in the default browser.
 */
const { app, BrowserWindow, Menu, shell, session, ipcMain, systemPreferences } = require("electron");
const { spawn } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const setup = require("./engine-setup.cjs");

const NAME = "EchoAgent";
const ROOT = path.resolve(__dirname, "..");
const PACKAGED = app.isPackaged;
const ICON = path.join(ROOT, "tools", "voice", "icon.png");
const BG = "#0f1012";

/** Where voices, podcasts, settings and the voice engine live. */
function dataFolder() {
  if (process.env.ECHOAGENT_HOME) return path.resolve(process.env.ECHOAGENT_HOME);
  if (!PACKAGED) return ROOT;
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), NAME);
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", NAME);
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), NAME);
}
const DATA = dataFolder();

/** uv, ffmpeg and ffprobe shipped with the app (or fetched by `npm run vendor` in a checkout). */
const VENDOR = PACKAGED
  ? path.join(process.resourcesPath, "vendor")
  : path.join(ROOT, "vendor", `${process.platform}-${process.arch}`);

/** Environment for the server and the engine setup. */
function childEnv() {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", FORCE_COLOR: "0", VOICE_STUDIO_APP_DIR: ROOT, VOICE_STUDIO_DESKTOP: "1" };
  if (fs.existsSync(VENDOR)) {
    // Windows spells it "Path"; reuse whatever key exists so there is only one.
    const key = Object.keys(env).find(name => name.toUpperCase() === "PATH") ?? "PATH";
    env[key] = `${VENDOR}${path.delimiter}${env[key] ?? ""}`;
  }
  if (PACKAGED) {
    // Keep Python, downloads and models in the data folder, so removing it removes everything.
    env.UV_PYTHON_INSTALL_DIR = path.join(DATA, "python");
    env.UV_CACHE_DIR = path.join(DATA, "cache", "uv");
    env.HF_HOME = path.join(DATA, "models");
  }
  return env;
}

// An AppImage cannot carry Chromium's setuid sandbox helper, so Chromium falls back to user
// namespaces, which Ubuntu 23.10+ blocks for unconfined apps. There, start again with
// --no-sandbox (the window only shows this app's own local pages).
if (process.platform === "linux" && process.env.APPIMAGE && !process.argv.includes("--no-sandbox")) {
  let restricted = process.env.ECHOAGENT_NO_SANDBOX === "1";
  try { restricted ||= fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1"; } catch { /* not Ubuntu */ }
  if (restricted) {
    spawn(process.env.APPIMAGE, [...process.argv.slice(1), "--no-sandbox"], { detached: true, stdio: "ignore" }).unref();
    process.exit(0);
  }
}

let server = null;
let serverUrl = null;
let mainWindow = null;
let engineJob = null;
const log = [];

if (process.argv.includes("--check")) {
  // Used by the installer: prove that Electron starts, without opening a window.
  console.log(`${NAME} desktop · Electron ${process.versions.electron} · Node ${process.versions.node}`);
  process.exit(0);
}

app.setName(NAME);
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

/** The page shown while the server starts, or when it fails. */
function statusPage(title, detail, isError) {
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const html = `<!doctype html><meta charset="utf-8"><title>${NAME}</title>
<style>
body{margin:0;height:100vh;display:grid;place-items:center;background:${BG};color:#ececee;font:14px/1.5 Inter,-apple-system,"Segoe UI",system-ui,sans-serif}
.box{width:min(640px,90vw);text-align:${isError ? "left" : "center"}}
.mark{width:44px;height:44px;border-radius:10px;background:#4c82f7;display:grid;place-items:center;margin:${isError ? "0 0 18px" : "0 auto 18px"}}
h1{font-size:17px;font-weight:600;margin:0 0 6px}p{color:#8a8f98;margin:0}
.spin{width:18px;height:18px;border:2px solid #4c82f7;border-right-color:transparent;border-radius:50%;animation:s .7s linear infinite;margin:22px auto 0}
@keyframes s{to{transform:rotate(360deg)}}
pre{background:#0a0b0c;border:1px solid #2a2c31;border-radius:6px;padding:12px;font:12px/1.5 ui-monospace,monospace;color:#b9bec8;max-height:50vh;overflow:auto;white-space:pre-wrap;margin-top:16px}
</style>
<div class="box"><div class="mark"><svg width="22" height="22" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round"><path d="M8 1.5a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0V4A2.5 2.5 0 0 0 8 1.5Z"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"/></svg></div>
<h1>${esc(title)}</h1><p>${esc(detail)}</p>${isError ? `<pre>${esc(log.join("").slice(-6000))}</pre>` : '<div class="spin"></div>'}</div>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** Start the Voice Studio server and resolve with the URL it prints. */
function startServer() {
  return new Promise((resolve, reject) => {
    // The installed app runs the bundled server (desktop/build-server.mjs); a checkout runs
    // the TypeScript source through the project's own tsx, wherever the data folder is.
    const tsx = pathToFileURL(path.join(ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;
    const args = PACKAGED
      ? [path.join(ROOT, "desktop", "dist", "studio.mjs"), "--no-open"]
      : ["--import", tsx, path.join(ROOT, "src", "voice-clone", "studio.ts"), "--no-open"];
    server = spawn(process.execPath, args, {
      cwd: DATA,
      env: childEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const onData = chunk => {
      const text = chunk.toString();
      log.push(text);
      const match = !serverUrl && text.match(/running at (http:\/\/127\.0\.0\.1:\d+\/)/);
      if (match) {
        serverUrl = match[1];
        resolve(serverUrl);
      }
    };
    server.stdout.on("data", onData);
    server.stderr.on("data", onData);
    server.on("error", reject);
    server.on("exit", code => {
      server = null;
      if (!serverUrl) reject(new Error(`The ${NAME} server stopped (exit code ${code}).`));
      else if (!app.isQuitting && mainWindow) mainWindow.loadURL(statusPage(`${NAME} stopped`, "The local server exited unexpectedly. Restart the app.", true));
    });
  });
}

function stopServer() {
  if (!server) return;
  server.removeAllListeners("exit");
  try { server.kill(); } catch { /* already gone */ }
  server = null;
  serverUrl = null;
}

/** First copy of files the data folder needs: the bundled podcast styles. */
function prepareDataFolder() {
  fs.mkdirSync(DATA, { recursive: true });
  const styles = path.join(ROOT, "styles");
  if (DATA !== ROOT && fs.existsSync(styles) && !fs.existsSync(path.join(DATA, "styles"))) {
    fs.cpSync(styles, path.join(DATA, "styles"), { recursive: true });
  }
}

/** (Re)start the server and show the app. */
async function launch() {
  const win = mainWindow ?? createWindow();
  stopServer();
  log.length = 0;
  win.loadURL(statusPage(`Starting ${NAME}`, "Checking the voice engine and your voices…", false));
  try {
    win.loadURL(await startServer());
  } catch (error) {
    win.loadURL(statusPage(`${NAME} could not start`, error.message, true));
    win.show();
  }
}

/** The first-launch screen that sets up the voice engine. */
function showSetup() {
  const win = mainWindow ?? createWindow();
  win.loadFile(path.join(__dirname, "setup.html"));
  win.show();
}

function registerSetupHandlers() {
  const fromSetup = event => event.senderFrame?.url?.startsWith("file:");
  const send = data => mainWindow?.webContents.send("setup:progress", data);
  ipcMain.handle("setup:info", event => fromSetup(event) && { hardware: setup.describeHardware(), dataDir: DATA, steps: setup.STEPS });
  ipcMain.handle("setup:open-folder", event => fromSetup(event) && shell.openPath(DATA));
  ipcMain.handle("setup:skip", event => fromSetup(event) && launch());
  ipcMain.handle("setup:start", event => {
    if (!fromSetup(event) || engineJob) return;
    stopServer(); // the engine may be replaced; the server restarts afterwards
    let current = null;
    engineJob = setup.runSetup({
      appDir: ROOT,
      dataDir: DATA,
      vendorDir: VENDOR,
      env: { ...childEnv(), ELECTRON_RUN_AS_NODE: undefined },
      report: data => {
        if (data.status === "running") current = data.step;
        send(data);
      },
    });
    engineJob.done
      .then(() => { engineJob = null; launch(); })
      .catch(error => {
        engineJob = null;
        send({ step: current, status: "failed", error: error.message });
      });
  });
}

const isLocal = url => serverUrl && url.startsWith(serverUrl);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: BG,
    title: NAME,
    icon: fs.existsSync(ICON) ? ICON : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, preload: path.join(__dirname, "preload.cjs") },
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => { mainWindow = null; });
  mainWindow.on("page-title-updated", event => event.preventDefault());

  const contents = mainWindow.webContents;
  // Pages of the local server (report, transcript) open in their own window; anything else in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url)) {
      return { action: "allow", overrideBrowserWindowOptions: { width: 1100, height: 800, backgroundColor: BG, autoHideMenuBar: true } };
    }
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isLocal(url) || url.startsWith("data:")) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
  return mainWindow;
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const go = hash => () => mainWindow && serverUrl && mainWindow.loadURL(new URL(hash, serverUrl).href);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: "appMenu" }] : []),
    { label: "File", submenu: [
      { label: PACKAGED ? "Open Data Folder" : "Open Project Folder", click: () => shell.openPath(DATA) },
      { label: "Open in Browser", click: () => serverUrl && shell.openExternal(serverUrl) },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" },
    ] },
    { role: "editMenu" },
    { label: "Go", submenu: [
      { label: "Voices", accelerator: "CmdOrCtrl+1", click: go("/#record") },
      { label: "Speak", accelerator: "CmdOrCtrl+2", click: go("/#try") },
      { label: "Podcasts", accelerator: "CmdOrCtrl+3", click: go("/podcast") },
    ] },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    { role: "help", submenu: [
      { label: "Set Up Voice Engine…", click: () => showSetup() },
      { label: "Restart Server", click: () => launch() },
      { type: "separator" },
      { label: `${NAME} on GitHub`, click: () => shell.openExternal("https://github.com/Ash310u/EchoAgent") },
    ] },
  ]));
}

app.whenReady().then(async () => {
  // The microphone (for recording takes) is granted to the local server's pages only.
  session.defaultSession.setPermissionRequestHandler(async (contents, permission, callback) => {
    const allowed = ["media", "clipboard-sanitized-write"].includes(permission) && isLocal(contents.getURL());
    // macOS asks the user once for the microphone; the app then remembers the answer.
    if (allowed && permission === "media" && process.platform === "darwin") {
      return callback(await systemPreferences.askForMediaAccess("microphone"));
    }
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) =>
    ["media", "clipboard-sanitized-write"].includes(permission) && Boolean(contents && isLocal(contents.getURL())));

  buildMenu();
  registerSetupHandlers();
  prepareDataFolder();
  createWindow();
  // A checkout set up with install/voice.sh has no setup mark; its .venv-voice is enough.
  if (setup.engineReady(DATA, { requireMark: PACKAGED })) launch();
  else showSetup();
});

app.on("activate", () => {
  if (!mainWindow && serverUrl) createWindow().loadURL(serverUrl);
});
app.on("before-quit", () => { app.isQuitting = true; engineJob?.cancel(); stopServer(); });
app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
process.on("exit", stopServer);
process.on("SIGINT", () => app.quit());
process.on("SIGTERM", () => app.quit());
