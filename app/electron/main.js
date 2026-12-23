"use strict";

// Студія as a desktop program (Electron).
// The window shows the same page as before; the generation server runs inside this process on a free local port.

const { app, BrowserWindow, dialog, ipcMain, shell, Menu, nativeTheme, Notification, powerSaveBlocker } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const APP_ROOT = path.resolve(__dirname, "..");
const ICON = path.join(APP_ROOT, "studio.ico");
const BAR_HEIGHT = 56;
// The same colours as --bg and --side in src/public/style.css.
const COLORS = { dark: { bg: "#0b0b0d", bar: "#101013", ink: "#ededf0" }, light: { bg: "#f4f4f7", bar: "#ffffff", ink: "#1b1b21" } };
const colors = () => COLORS[nativeTheme.shouldUseDarkColors ? "dark" : "light"];

app.setName("Студія");
app.setAppUserModelId("ua.studio.voiceover");

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Keys and projects live in Documents\Студія, so they survive updates and reinstalls.
const DATA_DIR = path.join(app.getPath("documents"), "Студія");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.STUDIO_DATA_DIR = DATA_DIR;
// The real desktop: with OneDrive it is not in the usual place.
process.env.STUDIO_DESKTOP = app.getPath("desktop");
// Keys entered earlier in the older tools are picked up once, so nothing has to be typed again.
const oldRoot = path.join(os.homedir(), "Desktop", "софт");
process.env.STUDIO_IMPORT_ENV = [
  path.join(oldRoot, "Студія", ".env"),
  path.join(oldRoot, ".env"),
  path.join(oldRoot, "FLUX_генератор", ".env")
].join(";");

// Everything the app prints goes to Documents\Студія\studio.log.
const logStream = fs.createWriteStream(path.join(DATA_DIR, "studio.log"), { flags: "w" });
const writeLog = (...args) => !logStream.writableEnded && logStream.write(`${new Date().toISOString()}  ${args.map(String).join(" ")}\n`);
console.log = writeLog;
console.error = writeLog;
process.on("uncaughtException", (error) => writeLog(`Помилка: ${error && error.stack ? error.stack : error}`));

const studio = require("../src/server");
studio.hooks.quit = () => app.quit();
const UNINSTALL = path.join(path.dirname(process.execPath), "uninstall.exe");
studio.hooks.canRemove = () => process.platform === "win32" && fs.existsSync(UNINSTALL);
studio.hooks.remove = (what) => removeProgram(what).catch((error) => {
  dialog.showErrorBox("Студія", `Не вдалося видалити все.\n\n${error.message || error}`);
  app.exit(1);
});
nativeTheme.themeSource = studio.readLook().theme;

// The theme is switched in the page; the title bar with the window buttons is painted here.
ipcMain.on("theme", (_event, theme) => {
  if (["system", "light", "dark"].includes(theme)) nativeTheme.themeSource = theme;
});
// The work is over while the user is elsewhere: a message of Windows and a blinking button on the taskbar.
ipcMain.on("done", (_event, text) => {
  if (!mainWindow || mainWindow.isFocused()) return;
  mainWindow.flashFrame(true);
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: "Студія", body: String(text).slice(0, 200), icon: ICON });
  note.on("click", showWindow);
  note.show();
});
function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Windows must not fall asleep in the middle of the work. The screen may go dark.
let awake = null;
setInterval(() => {
  const busy = studio.isRunning();
  if (busy && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
  else if (!busy && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}, 5000);

nativeTheme.on("updated", () => {
  if (!mainWindow) return;
  mainWindow.setBackgroundColor(colors().bg);
  mainWindow.setTitleBarOverlay({ color: colors().bar, symbolColor: colors().ink, height: BAR_HEIGHT });
});

// ---------- window size and position are remembered ----------

const STATE_FILE = path.join(DATA_DIR, "window.json");

function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {}
  return { width: 1320, height: 960 };
}

function saveWindowState(win) {
  try {
    const bounds = win.getNormalBounds();
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...bounds, maximized: win.isMaximized() }));
  } catch {}
}

// ---------- the window ----------

let mainWindow = null;
let quitting = false;

function createWindow(url) {
  const state = loadWindowState();
  mainWindow = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 980,
    minHeight: 640,
    title: "Студія",
    icon: ICON,
    show: false,
    backgroundColor: colors().bg,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: colors().bar, symbolColor: colors().ink, height: BAR_HEIGHT },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: path.join(__dirname, "preload.js")
    }
  });
  if (state.maximized) mainWindow.maximize();

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.on("preload-error", (_event, file, error) => writeLog(`Помилка preload (${file}): ${error && error.message}`));
  mainWindow.webContents.on("console-message", (event) => {
    const text = event && (event.message || "");
    if (/studioFiles/.test(text)) writeLog(text);
  });

  // Links to websites open in the normal browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target) && !target.startsWith(url)) shell.openExternal(target);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, target) => {
    if (!target.startsWith(url)) {
      event.preventDefault();
      if (/^https?:\/\//.test(target)) shell.openExternal(target);
    }
  });

  // Keys: F5 reload, F12 developer tools, Ctrl +/-/0 zoom.
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const wc = mainWindow.webContents;
    if (input.key === "F5") {
      wc.reload();
      event.preventDefault();
    } else if (input.key === "F12") {
      wc.toggleDevTools();
      event.preventDefault();
    } else if (input.control && (input.key === "=" || input.key === "+")) {
      wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 4));
      event.preventDefault();
    } else if (input.control && input.key === "-") {
      wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -3));
      event.preventDefault();
    } else if (input.control && input.key === "0") {
      wc.setZoomLevel(0);
      event.preventDefault();
    }
  });

  // Closing while a generation is running asks first.
  mainWindow.on("close", (event) => {
    saveWindowState(mainWindow);
    if (quitting || !studio.isRunning()) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "warning",
      title: "Студія",
      message: "Робота ще йде.",
      detail: "Якщо закрити програму, робота зупиниться. Готові файли збережуться, а після відкриття кнопка «Продовжити» зробить решту.",
      buttons: ["Закрити і зупинити", "Не закривати"],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    });
    if (choice === 1) {
      event.preventDefault();
      return;
    }
    studio.stopRun();
  });

  mainWindow.on("focus", () => mainWindow.flashFrame(false));

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.loadURL(url);
}

app.on("second-instance", showWindow);

app.on("before-quit", () => {
  quitting = true;
  studio.stopRun();
});

app.on("window-all-closed", () => {
  if (!removing) app.quit();
});

// «Видалити Студію» in the settings. Files go to the Recycle Bin, keys and the Google sign-in are erased for good.
let removing = false;
async function removeProgram({ data, works }) {
  removing = true;
  quitting = true;
  await studio.letGo();
  if (mainWindow) mainWindow.destroy();
  const left = [];
  const toBin = async (dir) => {
    if (!fs.existsSync(dir)) return;
    try {
      await shell.trashItem(dir);
    } catch {
      left.push(dir);
    }
  };
  for (const dir of works) await toBin(dir);
  if (works.length) {
    try {
      fs.rmdirSync(studio.standardFolder()); // only if nothing else is in it
    } catch {}
  }
  if (data) {
    await new Promise((resolve) => logStream.end(resolve));
    for (const secret of [".env", "flow-browser"]) fs.rmSync(path.join(DATA_DIR, secret), { recursive: true, force: true, maxRetries: 5 });
    process.chdir(os.tmpdir());
    await toBin(DATA_DIR);
  }
  if (left.length) dialog.showMessageBoxSync({ type: "warning", title: "Студія", message: "Ці папки не вдалося прибрати, видаліть їх самі:", detail: left.join("\n") });
  spawn(UNINSTALL, ["/NOW"], { detached: true, stdio: "ignore", cwd: os.tmpdir() }).unref();
  setTimeout(() => app.exit(0), 300);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    const url = await studio.start({ port: 0 });
    createWindow(url);
  } catch (error) {
    writeLog(`Не вдалося запустити: ${error && error.stack ? error.stack : error}`);
    dialog.showErrorBox("Студія", `Не вдалося запустити програму.\n\n${error.message || error}`);
    app.quit();
  }
});
