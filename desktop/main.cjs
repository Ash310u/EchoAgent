/**
 * Voice Studio desktop app (Electron).
 *
 *   npm run app
 *
 * Starts the local Voice Studio server with Electron's own Node runtime, so no
 * system Node has to be on PATH when the app is opened from a menu or dock, then
 * shows it in a native window. Closing the window stops the server.
 *
 * The server still listens on 127.0.0.1 only. The window may open pages of
 * that server; every other link opens in the default browser.
 */
const { app, BrowserWindow, Menu, shell, session, dialog } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.resolve(__dirname, "..");
const ICON = path.join(ROOT, "tools", "voice", "icon.png");
const BG = "#0f1012";

let server = null;
let serverUrl = null;
let mainWindow = null;
const log = [];

if (process.argv.includes("--check")) {
  // Used by the installer: prove that Electron starts, without opening a window.
  console.log(`Voice Studio desktop · Electron ${process.versions.electron} · Node ${process.versions.node}`);
  process.exit(0);
}

app.setName("Voice Studio");
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

/** The page shown while the server starts, or when it fails. */
function statusPage(title, detail, isError) {
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const html = `<!doctype html><meta charset="utf-8"><title>Voice Studio</title>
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

/** Start `src/voice-clone/studio.ts` and resolve with the URL it prints. */
function startServer() {
  return new Promise((resolve, reject) => {
    // `--import tsx` resolves from the working directory: the project's own tsx.
    server = spawn(process.execPath, ["--import", "tsx", path.join(ROOT, "src", "voice-clone", "studio.ts"), "--no-open"], {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", FORCE_COLOR: "0" },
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
      if (!serverUrl) reject(new Error(`The Voice Studio server stopped (exit code ${code}).`));
      else if (!app.isQuitting && mainWindow) mainWindow.loadURL(statusPage("Voice Studio stopped", "The local server exited unexpectedly. Restart the app.", true));
    });
  });
}

function stopServer() {
  if (!server) return;
  try { server.kill(); } catch { /* already gone */ }
  server = null;
}

const isLocal = url => serverUrl && url.startsWith(serverUrl);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: BG,
    title: "Voice Studio",
    icon: fs.existsSync(ICON) ? ICON : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => { mainWindow = null; });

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
      { label: "Open Project Folder", click: () => shell.openPath(ROOT) },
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
  ]));
}

app.whenReady().then(async () => {
  // The microphone (for recording takes) is granted to the local server's pages only.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(["media", "clipboard-sanitized-write"].includes(permission) && isLocal(contents.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) =>
    ["media", "clipboard-sanitized-write"].includes(permission) && Boolean(contents && isLocal(contents.getURL())));

  buildMenu();
  const win = createWindow();
  win.loadURL(statusPage("Starting Voice Studio", "Checking the voice engine and your voices…", false));
  try {
    const url = await startServer();
    win.loadURL(url);
  } catch (error) {
    win.loadURL(statusPage("Voice Studio could not start", error.message, true));
    win.show();
  }
});

app.on("activate", () => {
  if (!mainWindow && serverUrl) createWindow().loadURL(serverUrl);
});
app.on("before-quit", () => { app.isQuitting = true; stopServer(); });
app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
process.on("exit", stopServer);
process.on("SIGINT", () => app.quit());
process.on("SIGTERM", () => app.quit());
