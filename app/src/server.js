#!/usr/bin/env node
"use strict";

// Студія: one window, three tools — «Відео» (the whole chain below), «Озвучка» and «Картинки» (batch.js).
// Text -> numbered lines -> world bible (Claude) -> prompts (Claude) -> mp3 (Edge voices) + pictures (FLUX) -> check.
// Page: http://127.0.0.1:3790

const fs = require("fs");
const fsp = require("fs/promises");
const http = require("http");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const pipeline = require("./pipeline");
const claude = require("./claude");
const images = require("./images");
const tts = require("./tts");
const montage = require("./montage");
const flow = require("./flow");
const { parseNumbered, splitIntoLines } = require("./lines");
const { LANGUAGES, detectLanguage, voiceLanguage } = require("./language");
const { needsPerson } = require("./patience");
const troublesLog = require("./troubles");
const { Batch, nameFrom, safeFile } = require("./batch");
const voiceSpec = require("./batch-voice");
const imageSpec = require("./batch-images");
const aiLink = require("./ai-link");
const { Remote } = require("./remote");
const update = require("./update");

const ROOT = path.resolve(__dirname, "..").replace(/app\.asar$/, "app.asar.unpacked");
// Writable data (keys, projects). The Electron app points this at Documents\Студія.
const DATA_DIR = process.env.STUDIO_DATA_DIR || ROOT;
const ENV_PATH = path.join(DATA_DIR, ".env");
const PROJECTS_DIR = path.join(DATA_DIR, "projects");
// Shared for every video: music\, talking_logo\ (open.png + closed.png), fonts\.
const MONTAGE_DIR = path.join(DATA_DIR, "монтаж");
// What went wrong, kept for good; also the whole journal, one file a day.
const troubles = troublesLog.open(path.join(DATA_DIR, "журнал"));
process.on("uncaughtExceptionMonitor", (error) => troubles.add("error", "", "програма", error && error.message));
// The queue is on disk too, so it is still there after closing the program or a power cut.
const QUEUE_PATH = path.join(DATA_DIR, "черга.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const PAGE_PATH = path.join(PUBLIC_DIR, "index.html");
// How the window looks: { "theme": "system" | "light" | "dark" }. Kept here, because the address of the page (its port)
// is new on every start and the browser would forget it.
const LOOK_PATH = path.join(DATA_DIR, "вигляд.json");
const ICON_PATH = path.join(ROOT, "studio.ico");
const PORT = Number(process.env.STUDIO_PORT) || 3790;
const HOST = "127.0.0.1";
const BASE_URL = `http://${HOST}:${PORT}`;

// --app: started from the desktop icon with no black window. The page opens as its own program window,
// output goes to studio.log, and the server quits by itself after the window is closed.
const APP_MODE = process.argv.includes("--app");
if (APP_MODE) {
  const logStream = fs.createWriteStream(path.join(ROOT, "studio.log"), { flags: "w" });
  const write = (...args) => logStream.write(`${args.map(String).join(" ")}\n`);
  console.log = write;
  console.error = write;
  process.on("uncaughtException", (error) => {
    write(`Помилка: ${error && error.stack ? error.stack : error}`);
    setTimeout(() => process.exit(1), 200);
  });
}

// What a new work begins with right after the program is installed. The user's own choice is kept in стандарти.json.
const FACTORY = {
  video: {
    voice: "uk-UA-OstapNeural", // when the language of the text is not clear; otherwise the voice follows the text
    voiceAuto: true,
    rate: 0,
    volume: 0,
    format: "horizontal",
    style: "realistic",
    concurrency: 4,
    withAudio: true,
    withVideo: true,
    subtitles: false,
    layout: "full",
    split: { mode: "auto", min: 40, max: 150 }
  },
  voice: { voice: "uk-UA-OstapNeural", voiceAuto: true, rate: 0, volume: 0, split: "asis", max: 180, min: 150, prefix: false },
  images: { format: "horizontal", concurrency: 4, numbers: "one" } // 1.jpg goes with 1.mp3
};

// For the fields missing in works of the older versions: they stay as they were made.
const DEFAULT_SETTINGS = {
  voice: "en-US-ChristopherNeural",
  voiceAuto: true, // the voice follows the language of the script
  rate: 0,
  volume: 0,
  format: "horizontal",
  style: "realistic",
  concurrency: 4,
  withAudio: true,
  withVideo: true,
  subtitles: false,
  layout: "panels",
  split: { mode: "auto", min: 40, max: 150 }
};

// ---------- .env ----------

function parseEnv(text) {
  const values = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) values[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return values;
}

async function readEnv() {
  try {
    return parseEnv(await fsp.readFile(ENV_PATH, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeEnv(updates) {
  let text = "";
  try {
    text = await fsp.readFile(ENV_PATH, "utf8");
  } catch {}
  const lines = text ? text.split(/\r?\n/) : [];
  const pending = { ...updates };
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(lines[i]);
    if (m && Object.prototype.hasOwnProperty.call(pending, m[1])) {
      lines[i] = `${m[1]}=${pending[m[1]]}`;
      delete pending[m[1]];
    }
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  for (const [k, v] of Object.entries(pending)) lines.push(`${k}=${v}`);
  await fsp.writeFile(ENV_PATH, `${lines.join("\n")}\n`, "utf8");
}

const PROVIDERS = ["inworld", "whitetools", "anthropic"];
const MODEL_ENV = { inworld: "LLM_MODEL", whitetools: "WHITETOOLS_MODEL" };

const realValue = (v) => {
  const t = String(v || "").trim();
  return /your_|_here$/i.test(t) ? "" : t;
};

async function getKeys() {
  const env = await readEnv();
  const anthropic = realValue(env.ANTHROPIC_API_KEY);
  const inworld = realValue(env.INWORLD_API_KEY);
  const whitetools = realValue(env.WHITETOOLS_API_KEY);
  // Who writes the bible and prompts: Inworld, WhiteTools (both: one balance, many models) or Claude directly.
  // Without an explicit choice: whichever key is there, Inworld first.
  let provider = PROVIDERS.includes(env.LLM_PROVIDER) ? env.LLM_PROVIDER : "";
  if (!provider) provider = inworld || (!anthropic && !whitetools) ? "inworld" : whitetools ? "whitetools" : "anthropic";
  // Each gateway has its own model names, so each keeps its own choice.
  const models = {
    inworld: String(env.LLM_MODEL || "").trim() || claude.GATEWAYS.inworld.defaultModel,
    whitetools: String(env.WHITETOOLS_MODEL || "").trim() || claude.GATEWAYS.whitetools.defaultModel,
    anthropic: claude.MODEL
  };
  troubles.hide([anthropic, inworld, whitetools, env.CLOUDFLARE_API_TOKEN, env.CLOUDFLARE_ACCOUNT_ID]);
  const apiKeys = { inworld, whitetools, anthropic };
  const model = models[provider];
  return {
    anthropic,
    inworld,
    whitetools,
    provider,
    model,
    llm: { provider, apiKey: apiKeys[provider], model },
    cfAccount: realValue(env.CLOUDFLARE_ACCOUNT_ID),
    cfToken: realValue(env.CLOUDFLARE_API_TOKEN),
    // Who makes the pictures: Cloudflare FLUX (keys) or Google Flow (the user's project in a window of the app).
    imageProvider: IMAGE_PROVIDERS.includes(env.IMAGE_PROVIDER) ? env.IMAGE_PROVIDER : "cloudflare",
    flowUrl: flow.normalizeUrl(env.FLOW_PROJECT_URL),
    // Flow tabs working at the same time: each makes one picture at a time.
    flowTabs: Math.max(1, Math.min(4, Number(env.FLOW_TABS) || 1)),
    // Prompts sent one after another into the same tab, made by Flow at the same time.
    flowPerTab: Math.max(1, Math.min(4, Number(env.FLOW_PER_TAB) || 1)),
    // Character sheets as samples for every frame (a few extra pictures per project).
    flowSheets: env.FLOW_SHEETS !== "0",
    // Flow picture model; "" = the one chosen in Flow itself.
    flowModel: flow.cleanModel(String(env.FLOW_MODEL || "").trim()),
    // Pause between two prompts sent to Flow, seconds.
    flowGap: env.FLOW_GAP_SEC !== undefined && Number.isFinite(Number(env.FLOW_GAP_SEC)) ? Math.max(0, Math.min(120, Number(env.FLOW_GAP_SEC))) : 7
  };
}

const IMAGE_PROVIDERS = ["cloudflare", "flow"];

// First start: take keys the user already entered in the older tools, so nothing has to be typed again.
async function importOldKeys() {
  const keys = await getKeys();
  const updates = {};
  const sources = [
    ...String(process.env.STUDIO_IMPORT_ENV || "").split(";").filter(Boolean),
    path.join(ROOT, "..", ".env"),
    path.join(ROOT, "..", "FLUX_генератор", ".env")
  ].filter((file) => path.resolve(file) !== path.resolve(ENV_PATH));
  for (const file of sources) {
    let values;
    try {
      values = parseEnv(await fsp.readFile(file, "utf8"));
    } catch {
      continue;
    }
    if (!keys.anthropic && !updates.ANTHROPIC_API_KEY && realValue(values.ANTHROPIC_API_KEY)) updates.ANTHROPIC_API_KEY = realValue(values.ANTHROPIC_API_KEY);
    if (!keys.inworld && !updates.INWORLD_API_KEY && realValue(values.INWORLD_API_KEY)) updates.INWORLD_API_KEY = realValue(values.INWORLD_API_KEY);
    if (!keys.cfAccount && !updates.CLOUDFLARE_ACCOUNT_ID && realValue(values.CLOUDFLARE_ACCOUNT_ID)) updates.CLOUDFLARE_ACCOUNT_ID = realValue(values.CLOUDFLARE_ACCOUNT_ID);
    if (!keys.cfToken && !updates.CLOUDFLARE_API_TOKEN && realValue(values.CLOUDFLARE_API_TOKEN)) updates.CLOUDFLARE_API_TOKEN = realValue(values.CLOUDFLARE_API_TOKEN);
  }
  if (Object.keys(updates).length) {
    await writeEnv(updates);
    console.log(`Підхоплено збережені ключі: ${Object.keys(updates).length} шт.`);
  }
}

// ---------- where new folders are made ----------

// Everything new goes to «Студія» on the desktop: Відео\, Озвучка\, Картинки\. The user may choose another folder
// for all (папка.json) or for one text or project.
const FOLDER_PATH = path.join(DATA_DIR, "папка.json");
function standardFolder() {
  const home = os.homedir();
  const places = [process.env.STUDIO_DESKTOP, path.join(process.env.OneDrive || home, "Desktop"), path.join(home, "Desktop")].filter(Boolean);
  return path.join(places.find((d) => fs.existsSync(d)) || home, "Студія");
}
function readFolder() {
  try {
    const { base } = JSON.parse(fs.readFileSync(FOLDER_PATH, "utf8"));
    if (typeof base === "string" && path.isAbsolute(base)) return base;
  } catch {}
  return "";
}
const baseFolder = () => readFolder() || standardFolder();
const homeOf = (section) => path.join(baseFolder(), section);
const folderStatus = () => ({ base: baseFolder(), standard: standardFolder(), own: Boolean(readFolder()) });

function makeFolder(dir) {
  try {
    if (!fs.existsSync(path.parse(dir).root)) throw new Error("no such disk");
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    throw new Error(`Не вдається створити папку ${dir}. Перевірте, чи диск на місці, або виберіть іншу папку.`);
  }
}
// An empty value brings the desktop back.
function writeFolder(base) {
  const dir = String(base || "").trim();
  if (dir) {
    if (!path.isAbsolute(dir)) throw new Error("Вкажіть повний шлях до папки, наприклад D:\\Студія.");
    makeFolder(dir);
    fs.writeFileSync(FOLDER_PATH, `${JSON.stringify({ base: path.resolve(dir) })}\n`, "utf8");
  } else fs.rmSync(FOLDER_PATH, { force: true });
  for (const batch of Object.values(batches)) batch.rehome();
  broadcast({ type: "imported" });
  return folderStatus();
}

// ---------- projects ----------

function safeName(name) {
  const clean = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80);
  if (!clean) throw new Error("Вкажіть назву проєкту.");
  return clean;
}

// Which folder each project lives in. Projects of the older versions without a record here are in Documents\Студія\projects.
const REGISTRY_PATH = path.join(DATA_DIR, "projects.json");

function readRegistry() {
  try {
    const reg = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
    return reg && typeof reg === "object" ? reg : {};
  } catch {
    return {};
  }
}

function writeRegistry(reg) {
  fs.writeFileSync(REGISTRY_PATH, `${JSON.stringify(reg, null, 2)}\n`, "utf8");
}

function projectDir(name) {
  const clean = safeName(name);
  const external = readRegistry()[clean];
  if (external && fs.existsSync(external)) return external;
  return path.join(PROJECTS_DIR, clean);
}

const isStarted = (dir) => fs.existsSync(path.join(dir, pipeline.FILES.lines));

// Desktop, Documents, Downloads, the user folder or a drive root hold many things: a project there gets
// its own subfolder named after the script, so audio\ and media\ never spill over the desktop.
function isSharedFolder(dir) {
  const d = path.resolve(dir);
  const home = path.resolve(os.homedir());
  if (d === path.parse(d).root || d === home) return true;
  const base = path.basename(d).toLowerCase();
  const common = ["desktop", "documents", "downloads", "робочий стіл", "документи", "завантаження", "рабочий стол", "документы", "загрузки"];
  if (path.dirname(d) === home && common.includes(base)) return true;
  return /^onedrive/i.test(path.basename(path.dirname(d))) && common.includes(base);
}

const metaOf = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, pipeline.FILES.project), "utf8"));
  } catch {
    return null;
  }
};
const holdsFiles = (dir) => {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
};

// Where a project lives or will live. chosen: a folder picked by the user; an empty one is taken as it is,
// in one that holds other things the project gets its own subfolder.
function folderFor(name, { scriptPath = "", chosen = "" } = {}) {
  const clean = safeName(name);
  const current = projectDir(clean);
  if (fs.existsSync(current)) return current;
  if (chosen && path.isAbsolute(chosen)) {
    const dir = path.resolve(chosen);
    const taken = Object.values(readRegistry()).some((d) => path.resolve(d).toLowerCase() === dir.toLowerCase());
    return holdsFiles(dir) || taken || isSharedFolder(dir) ? path.join(dir, clean) : dir;
  }
  // The folder of the script already holds this very project (made there by an older version).
  const beside = scriptPath && fs.existsSync(scriptPath) ? path.dirname(path.resolve(scriptPath)) : "";
  const meta = beside && metaOf(beside);
  return meta && meta.name === clean ? beside : path.join(homeOf("Відео"), clean);
}

// Ties a new project to its folder. An existing one keeps its place.
function bindProjectFolder(name, options) {
  const clean = safeName(name);
  const dir = folderFor(clean, options);
  if (path.resolve(projectDir(clean)) === path.resolve(dir)) return dir;
  // Made right now: projectDir passes over a folder that does not exist.
  makeFolder(dir);
  const reg = readRegistry();
  reg[clean] = dir;
  writeRegistry(reg);
  return dir;
}

// Another folder for a project that has not been started: only its settings file has to move.
async function moveProject(name, chosen) {
  const clean = safeName(name);
  const from = projectDir(clean);
  if (isStarted(from) || (run.running && run.project === clean)) throw new Error("Проєкт уже почато, його файли лежать у цій папці. Іншу папку можна вибрати тільки до «Старт».");
  if (!path.isAbsolute(String(chosen || ""))) throw new Error("Вкажіть повний шлях до папки.");
  let dir = path.resolve(chosen);
  if (dir.toLowerCase() === path.resolve(from).toLowerCase()) return from;
  const taken = Object.entries(readRegistry()).some(([n, d]) => n !== clean && path.resolve(d).toLowerCase() === dir.toLowerCase());
  if (holdsFiles(dir) || taken || isSharedFolder(dir)) dir = path.join(dir, clean);
  if (holdsFiles(dir)) throw new Error(`Папка ${dir} уже не порожня. Виберіть іншу.`);
  const text = await pipeline.readText(path.join(from, pipeline.FILES.project));
  makeFolder(dir);
  if (text) await pipeline.writeAtomic(path.join(dir, pipeline.FILES.project), text);
  const reg = readRegistry();
  reg[clean] = dir;
  writeRegistry(reg);
  await fsp.rm(path.join(from, pipeline.FILES.project), { force: true });
  await fsp.rmdir(from).catch(() => {}); // only an empty one goes
  return dir;
}

async function listProjects() {
  const out = new Map();
  let entries = [];
  try {
    entries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true });
  } catch {}
  const created = async (dir) => {
    const stat = await fsp.stat(dir);
    const meta = await pipeline.readJson(path.join(dir, pipeline.FILES.project)).catch(() => null);
    return Date.parse(meta && meta.created) || stat.birthtimeMs || stat.mtimeMs;
  };
  for (const e of entries) {
    if (e.isDirectory()) out.set(e.name, await created(path.join(PROJECTS_DIR, e.name)));
  }
  for (const [name, dir] of Object.entries(readRegistry())) {
    try {
      out.set(name, await created(dir));
    } catch {}
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

// ---------- the voice follows the language of the script ----------

// The voice last picked by the user for each language: { "es": "es-MX-JorgeNeural" }.
const VOICES_PATH = path.join(DATA_DIR, "voices.json");
function readVoices() {
  try {
    return JSON.parse(fs.readFileSync(VOICES_PATH, "utf8")) || {};
  } catch {
    return {};
  }
}
const voiceFor = (language) => cleanSettings({ voice: readVoices()[language] || LANGUAGES[language].voice }).voice;

function rememberVoice(voice) {
  const language = voiceLanguage(voice);
  if (!LANGUAGES[language] || cleanSettings({ voice }).voice !== voice) return;
  fs.writeFileSync(VOICES_PATH, `${JSON.stringify({ ...readVoices(), [language]: voice }, null, 2)}\n`, "utf8");
}

// One project is read by one voice: once it has an mp3, the voice no longer changes by itself.
function hasAudio(dir) {
  try {
    return fs.readdirSync(path.join(dir, pipeline.FILES.audioDir)).some((f) => /\.mp3$/i.test(f));
  } catch {
    return false;
  }
}

function fitVoice(settings, text, dir) {
  const language = detectLanguage(text);
  if (!settings.voiceAuto || !language || voiceLanguage(settings.voice) === language || (dir && hasAudio(dir))) return settings;
  return { ...settings, voice: voiceFor(language) };
}

const languageInfo = (text) => {
  const code = detectLanguage(text);
  return code ? { code, name: LANGUAGES[code].name } : null;
};

// How far a project has got, for the projects panel: counts files only, the full check is verifyProject.
async function projectStatus(dir) {
  const soft = (promise) => promise.catch(() => null);
  const count = async (sub, ext) => ((await soft(fsp.readdir(path.join(dir, sub)))) || []).filter((f) => new RegExp(`^\\d+\\.${ext}$`, "i").test(f)).length;
  const meta = await soft(pipeline.readJson(path.join(dir, pipeline.FILES.project)));
  const total = parseNumbered((await soft(pipeline.readText(path.join(dir, pipeline.FILES.lines)))) || "").length;
  if (!total) return { state: "draft", text: meta ? "ще не запускався" : "порожній" };
  const settings = cleanSettings(meta && meta.settings);
  const steps = [["промти", Object.keys((await soft(pipeline.readJson(path.join(dir, pipeline.FILES.promptsJson)))) || {}).length]];
  if (settings.withAudio) steps.push(["озвучка", await count(pipeline.FILES.audioDir, "mp3")]);
  steps.push(["картинки", await count(pipeline.FILES.imageDir, "jpg")]);
  const left = steps.filter(([, n]) => n < total).map(([label, n]) => `${label} ${n} / ${total}`);
  if (left.length) return { state: "part", text: `не закінчено: ${left.join(", ")}` };
  const video = fs.existsSync(path.join(dir, montage.FINAL));
  if (!video && settings.withVideo && settings.withAudio) return { state: "part", text: "не закінчено: немає відео" };
  return { state: "ready", text: video ? "готово, є відео" : "готово" };
}

// What «Видалити» does to a project. A folder made next to the user's script belongs to the user (it may hold
// other files too): it only leaves the list. The app's own folder in projects\ goes to the Recycle Bin.
async function describeProject(name) {
  const clean = safeName(name);
  const own = path.join(PROJECTS_DIR, clean);
  let external = readRegistry()[clean];
  if (external && path.resolve(external) === path.resolve(own)) external = ""; // a script dropped from projects\ itself
  let files = 0;
  const hasOwn = fs.existsSync(own);
  if (hasOwn) {
    const entries = await fsp.readdir(own, { recursive: true, withFileTypes: true });
    files = entries.filter((e) => e.isFile()).length;
  }
  const text = await scriptOf(projectDir(clean)).catch(() => "");
  return {
    name: clean,
    created: (metaOf(projectDir(clean)) || {}).created || "",
    external: external && fs.existsSync(external) ? external : "",
    missing: external && !fs.existsSync(external) ? external : "",
    own: hasOwn ? own : "",
    files,
    language: languageInfo(text),
    hasText: Boolean(text),
    status: await projectStatus(projectDir(clean))
  };
}

async function moveToTrash(dir) {
  if (process.versions.electron) return require("electron").shell.trashItem(dir);
  // Started without Electron (ЗАПУСТИТИ.cmd). The path goes through the environment, so no quoting is needed.
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; " +
    "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:STUDIO_TRASH,'OnlyErrorDialogs','SendToRecycleBin')";
  await new Promise((resolve, reject) => {
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, STUDIO_TRASH: dir },
      stdio: "ignore",
      windowsHide: true
    });
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`код ${code}`))));
  });
}

async function removeProject(name) {
  const p = await describeProject(name);
  if (run.running && run.project === p.name) throw new Error("Цей проєкт зараз генерується. Спершу натисніть «Стоп».");
  dropFromQueue(p.name);
  // The folder first: if it can't be moved, the project stays in the list.
  if (p.own) {
    try {
      await moveToTrash(p.own);
    } catch (error) {
      throw new Error(`Не вдалося перемістити папку в Кошик (можливо, якийсь файл відкритий): ${error.message}`);
    }
  }
  const reg = readRegistry();
  if (Object.prototype.hasOwnProperty.call(reg, p.name)) {
    delete reg[p.name];
    writeRegistry(reg);
  }
}

function cleanSettings(input) {
  const s = { ...DEFAULT_SETTINGS, ...(input || {}) };
  const num = (v, min, max, d) => (Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : d);
  const split = { ...DEFAULT_SETTINGS.split, ...(s.split || {}) };
  return {
    voice: /^[a-z]{2,3}-[A-Za-z]{2,4}(-[A-Za-z]+)*Neural$/.test(String(s.voice)) ? String(s.voice) : DEFAULT_SETTINGS.voice,
    voiceAuto: s.voiceAuto !== false,
    rate: num(s.rate, -50, 100, 0),
    volume: num(s.volume, -50, 50, 0),
    format: images.FORMATS[s.format] ? s.format : DEFAULT_SETTINGS.format,
    style: claude.styleId(s.style),
    concurrency: num(s.concurrency, 1, 10, 4),
    withAudio: s.withAudio !== false,
    withVideo: s.withVideo !== false,
    subtitles: s.subtitles === true,
    layout: montage.LAYOUTS[s.layout] ? s.layout : "panels",
    split: {
      mode: split.mode === "asis" ? "asis" : "auto",
      min: num(split.min, 0, 400, 40),
      max: num(split.max, 40, 600, 150)
    }
  };
}

// ---------- the standard settings ----------

const STANDARDS_PATH = path.join(DATA_DIR, "стандарти.json");
const CLEAN = { video: (s) => cleanSettings(s), voice: (s) => batches.voice.spec.clean(s), images: (s) => batches.images.spec.clean(s) };
function ownStandards() {
  try {
    const own = JSON.parse(fs.readFileSync(STANDARDS_PATH, "utf8"));
    return own && typeof own === "object" ? own : {};
  } catch {
    return {};
  }
}
const standard = (kind) => CLEAN[kind]({ ...FACTORY[kind], ...ownStandards()[kind] });
const standards = () => ({ video: standard("video"), voice: standard("voice"), images: standard("images"), own: Object.keys(ownStandards()) });
// settings: null brings back what was there after the installation.
function keepStandard(kind, settings) {
  if (!FACTORY[kind]) throw new Error("Невідомий розділ.");
  const own = ownStandards();
  if (settings) {
    own[kind] = CLEAN[kind]({ ...standard(kind), ...settings });
    // The voice of each language is remembered apart (voices.json); a voice for one work must not read all the others.
    delete own[kind].voice;
    delete own[kind].voiceAuto;
  } else delete own[kind];
  if (Object.keys(own).length) fs.writeFileSync(STANDARDS_PATH, `${JSON.stringify(own, null, 2)}\n`, "utf8");
  else fs.rmSync(STANDARDS_PATH, { force: true });
  return standards();
}

// What a script will become, before anything is spent.
function estimate({ script, settings }) {
  const s = cleanSettings({ ...standard("video"), ...settings });
  const text = plainText(script);
  const lines = text ? splitIntoLines(text, s.split) : [];
  const chars = lines.reduce((n, l) => n + l.text.length, 0);
  return { frames: lines.length, seconds: Math.round(chars / 16 / (1 + s.rate / 100)), cost: lines.length * imageSpec.priceOf(s.format), free: imageSpec.freeADay(s.format) };
}

async function loadProject(name) {
  const dir = projectDir(name);
  const meta = (await pipeline.readJson(path.join(dir, pipeline.FILES.project))) || {};
  const script = (await pipeline.readText(path.join(dir, pipeline.FILES.script))) || meta.draft || "";
  const settings = fitVoice(cleanSettings(meta.settings), script, dir);
  const styleFixed = await pipeline.fixedStyle(dir);
  if (styleFixed) settings.style = styleFixed;
  const started = (await pipeline.readText(path.join(dir, pipeline.FILES.lines))) !== null;
  const check = started ? await pipeline.verifyProject(dir, { withAudio: settings.withAudio }) : null;
  const prompts = (await pipeline.readJson(path.join(dir, pipeline.FILES.promptsJson))) || {};
  const bibleText = await pipeline.readText(path.join(dir, pipeline.FILES.bibleText));
  const bible = await pipeline.readJson(path.join(dir, pipeline.FILES.bibleJson)).catch(() => null);
  const bibleStyle = bible ? claude.styleId(bible.style_id) : "";
  const video = fs.existsSync(path.join(dir, montage.FINAL));
  const sheets = await pipeline.listSheets(dir);
  return { name: safeName(name), dir, script, settings, language: languageInfo(script), voiceFixed: hasAudio(dir), styleFixed: Boolean(styleFixed), bibleStyle, started, check, prompts, bibleText, sheets, video };
}

async function saveProjectMeta(name, settings, draft, source) {
  const dir = projectDir(name);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, pipeline.FILES.project);
  const meta = (await pipeline.readJson(file)) || { created: new Date().toISOString() };
  meta.name = safeName(name);
  meta.settings = settings;
  if (draft !== undefined) meta.draft = draft;
  if (source) meta.source = source;
  await pipeline.writeAtomic(file, `${JSON.stringify(meta, null, 2)}\n`);
}

// ---------- adding script files to the list ----------

const plainText = (text) => String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
const scriptOf = async (dir) => {
  if (isStarted(dir)) return plainText(await pipeline.readText(path.join(dir, pipeline.FILES.script)));
  const meta = await pipeline.readJson(path.join(dir, pipeline.FILES.project)).catch(() => null);
  return plainText(meta && meta.draft);
};

// A script becomes a project in the list right away; nothing is generated until «Старт».
// The same script added twice is the same project; another script with a taken name gets a number.
async function addProject({ fileName, script, scriptPath, settings, folder: chosen }) {
  const text = plainText(script);
  if (!text) throw new Error("файл порожній.");
  let base = String(fileName || "").replace(/\.txt$/i, "").trim() || nameFrom(text) || "Нове відео";
  const file = scriptPath && fs.existsSync(scriptPath) ? path.resolve(scriptPath) : "";
  if (file) {
    const folder = path.dirname(file);
    const meta = await pipeline.readJson(path.join(folder, pipeline.FILES.project)).catch(() => null);
    // The folder already holds the project of this very script (e.g. it was taken off the list earlier).
    if (meta && meta.name && (await scriptOf(folder)) === text) base = meta.name;
    // «сценарій.txt» says nothing: the folder's name does.
    else if (/^(сценарій|сценарий|script|scenario|текст|text)$/i.test(base.trim()) && !isSharedFolder(folder)) base = path.basename(folder);
  }
  const listed = new Map((await listProjects()).map((n) => [n.toLowerCase(), n]));
  for (let i = 1; i < 200; i += 1) {
    const title = safeName(i === 1 ? base : `${safeName(base).slice(0, 75)} ${i}`);
    const known = listed.get(title.toLowerCase());
    const name = known || title;
    const dir = folderFor(name, { scriptPath: file, chosen });
    if (known) {
      const current = projectDir(known);
      const has = await scriptOf(current);
      if (has === text) return { name, existed: true };
      // Only a project that is still empty, or the not started one of this same file, takes the new text.
      if (has && (isStarted(current) || !file || (metaOf(current) || {}).source !== file)) continue;
    } else if (holdsFiles(dir)) {
      // A folder with this name is there already: ours with the same text comes back to the list, anything else is left alone.
      const its = metaOf(dir);
      if (!its || (its.name && its.name !== name) || (await scriptOf(dir)) !== text) continue;
    }
    bindProjectFolder(name, { scriptPath: file, chosen });
    const meta = await pipeline.readJson(path.join(dir, pipeline.FILES.project)).catch(() => null);
    let wanted = cleanSettings((meta && meta.settings) || { ...standard("video"), ...settings });
    const language = detectLanguage(text);
    // A new project gets the voice the user picked last for this language.
    if (!(meta && meta.settings) && wanted.voiceAuto && language) wanted = { ...wanted, voice: voiceFor(language) };
    await saveProjectMeta(name, fitVoice(wanted, text, dir), isStarted(dir) ? undefined : text, file);
    return { name, existed: false };
  }
  throw new Error("забагато проєктів з такою назвою.");
}

// ---------- run state ----------

// running stays true until the whole queue is done; project is the one being made now.
// halted: why the queue stands still with projects left in it; pauses: what is waited for now, by stage.
const run = { running: false, project: "", controller: null, progress: {}, log: [], queue: [], halted: "", pauses: {}, control: {} };

function saveQueue() {
  const names = [...(run.running && run.project ? [run.project] : []), ...run.queue].filter((n, i, all) => all.indexOf(n) === i);
  try {
    if (names.length) fs.writeFileSync(QUEUE_PATH, `${JSON.stringify({ names, halted: run.halted }, null, 2)}\n`, "utf8");
    else fs.rmSync(QUEUE_PATH, { force: true });
  } catch (error) {
    console.log(`Не вдалося зберегти чергу: ${error.message}`);
  }
}

// Nothing starts by itself after opening: the window shows what is left and asks.
async function restoreQueue() {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(QUEUE_PATH, "utf8"));
  } catch {
    return;
  }
  const known = new Set(await listProjects());
  run.queue = (Array.isArray(saved.names) ? saved.names : []).filter((n) => known.has(n));
  if (run.queue.length) run.halted = saved.halted || "Програму було закрито, коли черга ще робилася.";
  saveQueue();
}
const clients = new Set();

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}

function log(line) {
  const stamped = `${new Date().toLocaleTimeString("uk-UA")}  ${line}`;
  run.log.push(stamped);
  if (run.log.length > 800) run.log.splice(0, run.log.length - 800);
  console.log(stamped);
  troubles.journal(stamped);
  broadcast({ type: "log", line: stamped });
}

function progress(stage, done, total, extra = {}) {
  run.progress[stage] = { done, total };
  broadcast({ type: "progress", stage, done, total, ...extra });
}

function publicRun() {
  return { running: run.running, project: run.project, progress: run.progress, queue: run.queue, halted: run.halted, pauses: run.pauses };
}

function trouble(kind, project, what, text) {
  troubles.add(kind, project, what, text);
  broadcast({ type: "trouble", unseen: troubles.list().unseen });
}

function dropFromQueue(name) {
  if (!run.queue.includes(name)) return;
  run.queue = run.queue.filter((n) => n !== name);
  if (!run.queue.length) run.halted = "";
  saveQueue();
  broadcast({ type: "state", run: publicRun() });
}

// Puts projects at the end of the queue (first: at its beginning) and starts it if nothing is being made.
async function addToQueue(names, first = false) {
  const keys = await getKeys();
  const ready = [];
  for (const given of names) {
    const name = safeName(given);
    const dir = projectDir(name);
    if (!(await scriptOf(dir))) {
      if (names.length === 1) throw new Error("Вставте текст сценарію.");
      continue;
    }
    if (!keys.llm.apiKey && !fs.existsSync(path.join(dir, pipeline.FILES.promptsJson))) {
      throw new Error(`Не вписаний ключ ${claude.providerName(keys.provider)} («Налаштування» → «Ключі»).`);
    }
    ready.push(name);
  }
  const fresh = ready.filter((name) => !run.queue.includes(name) && !(run.running && run.project === name));
  if (first && !run.running) run.queue.unshift(...fresh);
  else run.queue.push(...fresh);
  if (run.running) {
    saveQueue();
    broadcast({ type: "state", run: publicRun() });
  } else if (run.queue.length) runQueue();
}

// One project after another. A project that fails does not stop the rest, unless it would stop them all in the
// same way: no money or no access halts the queue until the user says «Продовжити». «Стоп» empties it.
let closing = false;
async function runQueue() {
  Object.assign(run, { running: true, halted: "", log: [] });
  let first = true;
  while (run.queue.length && !closing) {
    const name = run.queue.shift();
    const controller = new AbortController();
    Object.assign(run, { project: name, controller, progress: {}, pauses: {}, control: {} });
    saveQueue();
    broadcast({ type: "start", first, run: publicRun() });
    first = false;
    log(`Старт: «${name}».${run.queue.length ? ` Далі в черзі: ${run.queue.length}.` : ""}`);
    let end;
    try {
      const result = await runOne(name, controller.signal);
      end = { ok: result.ok };
      if (result.ok) trouble("done", name, "проєкт", result.video ? "усе сходиться, відео готове" : "усе сходиться");
      else trouble("error", name, "перевірка", result.problems.join(" "));
    } catch (error) {
      const stopped = controller.signal.aborted;
      const halt = !stopped && (needsPerson(error) || error.kind === "limit");
      log(`Зупинено: ${error.message}`);
      end = { ok: false, error: error.message, stopped: stopped || halt };
      if (halt) {
        run.queue.unshift(name);
        run.halted = error.message;
        trouble("stop", name, "черга", error.message);
      } else if (!stopped) trouble("error", name, "проєкт", error.message);
    }
    run.pauses = {};
    broadcast({ type: "end", project: name, ...end });
    if (run.halted) break;
  }
  if (closing) return; // the queue on disk stays as it was, with this project in it
  Object.assign(run, { running: false, controller: null });
  saveQueue();
  broadcast({ type: "state", run: publicRun() });
}

async function runOne(name, signal) {
  const dir = projectDir(name);
  const meta = (await pipeline.readJson(path.join(dir, pipeline.FILES.project))) || {};
  // Only a started project's own copy of the text counts (a user's file may also be called сценарій.txt).
  const saved = isStarted(dir) ? await pipeline.readText(path.join(dir, pipeline.FILES.script)) : null;
  const scriptText = saved !== null ? saved : plainText(meta.draft);
  if (!scriptText) throw new Error("немає тексту сценарію.");
  const settings = fitVoice(cleanSettings(meta.settings), scriptText, dir);
  await saveProjectMeta(name, settings);
  if (settings.withAudio) {
    const language = languageInfo(scriptText);
    log(`Мова сценарію: ${language ? language.name : "не визначена"}. Голос: ${settings.voice}.`);
    if (language && voiceLanguage(settings.voice) !== language.code) log("Увага: голос іншої мови, ніж сценарій.");
  }
  return pipeline.runProject({
    dir,
    name,
    scriptText,
    settings,
    keys: await getKeys(),
    montageAssets: MONTAGE_DIR,
    signal,
    log,
    progress,
    control: run.control,
    note: (kind, what, text) => trouble(kind, name, what, text),
    onPause: (stage, pause) => {
      if (pause) run.pauses[stage] = pause;
      else delete run.pauses[stage];
      broadcast({ type: "pause", pauses: run.pauses });
    }
  });
}

function stopRun() {
  run.queue = [];
  run.halted = "";
  if (run.controller) run.controller.abort();
}

// The program is being closed: the work stops, the queue stays on disk.
function closeRun() {
  if (run.running) closing = true;
  if (run.controller) run.controller.abort();
  for (const batch of Object.values(batches)) batch.close();
}

// ---------- the sections «Озвучка» and «Картинки» ----------

const batchTools = { broadcast, trouble, journal: (line) => {
  const stamped = `${new Date().toLocaleTimeString("uk-UA")}  ${line}`;
  console.log(stamped);
  troubles.journal(stamped);
} };
const batches = {
  voice: new Batch({
    ...batchTools,
    kind: "voice",
    file: path.join(DATA_DIR, "озвучка.json"),
    home: () => homeOf("Озвучка"),
    spec: voiceSpec({
      cleanVoice: (voice) => cleanSettings({ voice }).voice,
      voiceFor,
      detectLanguage,
      voiceLanguage,
      languageName: (code) => LANGUAGES[code].name
    })
  }),
  images: new Batch({
    ...batchTools,
    kind: "images",
    file: path.join(DATA_DIR, "картинки.json"),
    home: () => homeOf("Картинки"),
    spec: imageSpec(getKeys)
  })
};

// Voices marked with a star: [{ voice, label }].
const FAVORITES_PATH = path.join(DATA_DIR, "улюблені голоси.json");
function readFavorites() {
  try {
    const list = JSON.parse(fs.readFileSync(FAVORITES_PATH, "utf8"));
    return Array.isArray(list) ? list.filter((f) => f && f.voice) : [];
  } catch {
    return [];
  }
}
function writeFavorites(list) {
  const seen = new Set();
  const clean = (Array.isArray(list) ? list : [])
    .map((f) => ({ voice: String((f && f.voice) || ""), label: String((f && f.label) || "").trim().slice(0, 40) }))
    .filter((f) => cleanSettings({ voice: f.voice }).voice === f.voice && !seen.has(f.voice) && seen.add(f.voice));
  fs.writeFileSync(FAVORITES_PATH, `${JSON.stringify(clean, null, 2)}\n`, "utf8");
  return clean;
}

// edge_tts_planner_state.json of the separate Озвучка.exe: its projects and favourite voices come here.
async function importOldVoice(old) {
  if (!old || typeof old !== "object" || !Array.isArray(old.projects)) throw new Error("Це не файл edge_tts_planner_state.json від програми «Озвучка».");
  const known = readFavorites();
  const added = Object.entries(old.favorites || {}).map(([label, voice]) => ({ voice, label })).filter((f) => !known.some((k) => k.voice === f.voice));
  const favorites = writeFavorites([...known, ...added]);
  let texts = 0;
  const missing = [];
  for (const project of old.projects.slice().reverse()) {
    const scripts = Array.isArray(project && project.scripts) ? project.scripts : [];
    for (const script of scripts.slice().reverse()) {
      const file = String((script && script.path) || "");
      if (!/\.txt$/i.test(file) || !fs.existsSync(file)) {
        if (file) missing.push(path.basename(file));
        continue;
      }
      const many = scripts.length > 1;
      batches.voice.add({
        name: many || !project.name || /^Новый проект/i.test(project.name) ? path.basename(file, path.extname(file)) : project.name,
        text: await fsp.readFile(file, "utf8"),
        sourcePath: file,
        outDir: project.output_dir || "",
        settings: { voice: project.voice, voiceAuto: false, rate: old.rate, volume: old.volume, max: old.split_max, min: old.split_min, prefix: many }
      });
      texts += 1;
    }
  }
  return { favorites, texts, missing };
}

// Asks for a folder with the window of Windows itself. Resolves with "" when nothing was chosen.
async function pickFolder(from) {
  if (!process.versions.electron) throw new Error("Тут вікна вибору немає: впишіть шлях до папки руками.");
  const { dialog, BrowserWindow } = require("electron");
  const options = { title: "Куди складати файли", properties: ["openDirectory", "createDirectory"] };
  let start = String(from || "");
  while (start && !fs.existsSync(start) && path.dirname(start) !== start) start = path.dirname(start);
  if (start && path.isAbsolute(start)) options.defaultPath = start;
  const result = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], options);
  return result.canceled ? "" : result.filePaths[0] || "";
}

async function batchApi(req, res, kind, action, url) {
  const batch = batches[kind];
  if (req.method === "GET") {
    if (action === "list") return sendJson(res, 200, await batch.list());
    if (action === "item") return sendJson(res, 200, await batch.view(batch.need(url.searchParams.get("id")), true));
    return sendJson(res, 404, { error: "Not found" });
  }
  const body = await readBody(req);
  const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map(String);
  if (action === "add") return sendJson(res, 200, { id: batch.add({ ...body, settings: { ...standard(kind), ...body.settings } }).id });
  if (action === "save") return sendJson(res, 200, await batch.view(batch.update(body.id, body), true));
  if (action === "start") return sendJson(res, 200, await batch.start(ids, { overwrite: body.overwrite === true }));
  if (action === "redo") return sendJson(res, 200, await batch.start([ids[0]], { only: [String(body.stem)] }));
  if (action === "remove") batch.remove(body.id);
  else if (action === "dequeue") batch.dequeue(body.id);
  else if (action === "continue") batch.resume();
  else if (action === "stop") batch.stop();
  else if (action === "open") {
    const item = batch.need(body.id);
    await fsp.mkdir(item.outDir, { recursive: true });
    spawn("explorer", [item.outDir], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } else if (action === "lines" && kind === "voice") {
    // The text as it was cut, one line per mp3.
    const item = batch.need(body.id);
    await fsp.mkdir(item.outDir, { recursive: true });
    const file = path.join(item.outDir, "рядки.txt");
    await fsp.writeFile(file, `${batch.spec.rows(item).rows.map((r) => r.text).join("\r\n")}\r\n`, "utf8");
    return sendJson(res, 200, { file });
  } else if (action === "join" && kind === "voice") {
    // All lines one after another in one mp3, for those who edit the video elsewhere.
    const item = batch.need(body.id);
    const view = await batch.view(item, true);
    if (!view.total || view.left) throw new Error("Спершу озвучте всі рядки: натисніть «Старт».");
    const files = await Promise.all(view.rows.map((r) => batch.fileOf(item.id, r.stem)));
    const file = path.join(item.outDir, `${safeFile(item.name)} — усе разом.mp3`);
    return sendJson(res, 200, { file: await montage.joinSounds(files, file) });
  } else return sendJson(res, 404, { error: "Not found" });
  return sendJson(res, 200, { ok: true });
}

// ---------- Claude and ChatGPT through MCP (mcp.js) ----------

// Where mcp.js finds the running program: the port is new on every start.
const MCP_PATH = path.join(DATA_DIR, "mcp.json");
function tellPort(port) {
  try {
    fs.writeFileSync(MCP_PATH, `${JSON.stringify({ port })}\n`, "utf8");
  } catch (error) {
    console.log(`Claude і ChatGPT не знайдуть програму: ${error.message}`);
  }
}

// From the phone and the browser (remote.js): off until the user turns it on.
const remote = new Remote({ dir: DATA_DIR, tell: () => broadcast({ type: "remote" }), journal: batchTools.journal });

// ---------- HTTP ----------

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024) throw new Error("Завеликий запит");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

let voicesCache = null;
let modelsCache = {}; // provider -> model names
let lastModelCheck = null; // result of the last real test of the chosen model, shown again after a reload
let startupCheck = null;

async function apiKeys(req, res) {
  const body = await readBody(req);
  const updates = {};
  const map = {
    anthropic: "ANTHROPIC_API_KEY",
    inworld: "INWORLD_API_KEY",
    whitetools: "WHITETOOLS_API_KEY",
    cfAccount: "CLOUDFLARE_ACCOUNT_ID",
    cfToken: "CLOUDFLARE_API_TOKEN"
  };
  for (const [field, envName] of Object.entries(map)) {
    const value = String(body[field] || "").replace(/\s+/g, "");
    if (value) updates[envName] = value;
  }
  if (updates.ANTHROPIC_API_KEY && !updates.ANTHROPIC_API_KEY.startsWith("sk-ant-")) {
    return sendJson(res, 400, { error: "Ключ Claude має починатися з sk-ant-" });
  }
  if (PROVIDERS.includes(body.provider)) updates.LLM_PROVIDER = body.provider;
  if (IMAGE_PROVIDERS.includes(body.imageProvider)) updates.IMAGE_PROVIDER = body.imageProvider;
  if (body.flowTabs !== undefined && Number(body.flowTabs) >= 1) updates.FLOW_TABS = String(Math.min(4, Math.round(Number(body.flowTabs))));
  if (body.flowPerTab !== undefined && Number(body.flowPerTab) >= 1) updates.FLOW_PER_TAB = String(Math.min(4, Math.round(Number(body.flowPerTab))));
  if (typeof body.flowSheets === "boolean") updates.FLOW_SHEETS = body.flowSheets ? "1" : "0";
  if (typeof body.flowModel === "string" && (body.flowModel === "" || flow.MODELS.includes(body.flowModel))) updates.FLOW_MODEL = body.flowModel;
  if (body.flowGap !== undefined && body.flowGap !== "" && Number.isFinite(Number(body.flowGap))) {
    updates.FLOW_GAP_SEC = String(Math.max(0, Math.min(120, Math.round(Number(body.flowGap)))));
  }
  if (typeof body.flowUrl === "string" && body.flowUrl.trim()) {
    const flowUrl = flow.normalizeUrl(body.flowUrl);
    if (!flowUrl) return sendJson(res, 400, { error: "Це не посилання на проєкт Google Flow. Воно має виглядати так: https://flow.google.com/project/…" });
    updates.FLOW_PROJECT_URL = flowUrl;
  }
  if (typeof body.model === "string" && body.model.trim() && MODEL_ENV[body.provider]) {
    const model = body.model.trim();
    if (!/^[A-Za-z0-9._:/@-]{2,120}$/.test(model)) return sendJson(res, 400, { error: "Незрозуміла назва моделі" });
    updates[MODEL_ENV[body.provider]] = model;
  }
  if (Object.keys(updates).length) await writeEnv(updates);
  modelsCache = {};
  sendJson(res, 200, { ok: true, status: await keyStatus(true, true) });
}

// Never returns key values: only whether each one is there and works.
async function keyStatus(check, testModel = false) {
  const keys = await getKeys();
  const status = {
    provider: keys.provider,
    model: keys.model,
    anthropic: { set: Boolean(keys.anthropic) },
    inworld: { set: Boolean(keys.inworld) },
    whitetools: { set: Boolean(keys.whitetools) },
    cloudflare: { set: Boolean(keys.cfAccount && keys.cfToken), accountSet: Boolean(keys.cfAccount), tokenSet: Boolean(keys.cfToken) },
    imageProvider: keys.imageProvider,
    flow: { set: Boolean(keys.flowUrl), url: keys.flowUrl, tabs: keys.flowTabs, perTab: keys.flowPerTab, gap: keys.flowGap, sheets: keys.flowSheets, model: keys.flowModel, models: flow.MODELS, available: flow.available() }
  };
  // Signed in to Google in the Flow window? (Only whether a sign-in exists, never its contents.)
  if (keys.flowUrl && flow.available()) {
    try {
      const s = await flow.status();
      status.flow.signedIn = s.signedIn;
      if (s.signedIn === false) {
        status.flow.ok = false;
        status.flow.message = "увійдіть у Google";
      } else if (s.signedIn) status.flow.ok = true;
    } catch {}
  }
  if (!check) return status;
  if (keys.inworld) {
    try {
      modelsCache.inworld = await claude.listModels("inworld", keys.inworld);
      status.inworld.ok = true;
    } catch (error) {
      status.inworld.ok = false;
      status.inworld.message = error.message;
    }
  }
  const gateway = claude.GATEWAYS[keys.provider];
  // The chosen model gets a real one-word request, so "works" means it actually answered on this plan.
  // WhiteTools shows its model list to anyone, so for it this request is also the key check.
  if (testModel && gateway && keys.llm.apiKey && status[keys.provider].ok !== false) {
    try {
      status.modelCheck = { ok: true, answeredBy: await claude.testModel(keys.llm) };
    } catch (error) {
      status.modelCheck = { ok: false, message: error.message };
    }
    lastModelCheck = { provider: keys.provider, model: keys.model, result: status.modelCheck };
  } else if (lastModelCheck && lastModelCheck.provider === keys.provider && lastModelCheck.model === keys.model) {
    status.modelCheck = lastModelCheck.result;
  }
  if (keys.whitetools && status.modelCheck && lastModelCheck && lastModelCheck.provider === "whitetools") {
    status.whitetools.ok = status.modelCheck.ok;
    if (!status.modelCheck.ok) status.whitetools.message = status.modelCheck.message;
  }
  if (keys.anthropic) {
    try {
      await claude.makeClient(keys.anthropic).models.retrieve(claude.MODEL);
      status.anthropic.ok = true;
    } catch (error) {
      status.anthropic.ok = false;
      status.anthropic.message = claude.explainError(error);
    }
  }
  if (keys.cfAccount && keys.cfToken) {
    try {
      const r = await images.verifyCloudflare(keys.cfAccount, keys.cfToken);
      status.cloudflare.ok = r.ok;
      if (!r.ok) status.cloudflare.message = r.message;
    } catch (error) {
      status.cloudflare.ok = false;
      status.cloudflare.message = error.message;
    }
  }
  return status;
}

const THEMES = ["system", "light", "dark"];
function readLook() {
  try {
    const { theme, section } = JSON.parse(fs.readFileSync(LOOK_PATH, "utf8"));
    return { theme: THEMES.includes(theme) ? theme : "system", section: OPENED.includes(section) ? section : "home" };
  } catch {}
  return { theme: "system", section: "home" };
}
// section: the one that was open last, the program opens there again.
const OPENED = ["home", "video", "voice", "pictures"];
function writeLook(changed) {
  const old = readLook();
  const look = {
    theme: THEMES.includes(changed.theme) ? changed.theme : old.theme,
    section: OPENED.includes(changed.section) ? changed.section : old.section
  };
  fs.writeFileSync(LOOK_PATH, `${JSON.stringify(look)}\n`, "utf8");
  return look;
}

async function serveFile(res, file, type) {
  if (!fs.existsSync(file)) return sendJson(res, 404, { error: "Немає файлу" });
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

// Time the program window was last seen. Starts in the future: the window needs a moment to open.
let lastWindowSeen = Date.now() + 60000;

function events(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
  const batchRuns = Object.fromEntries(Object.entries(batches).map(([kind, b]) => [kind, b.publicRun()]));
  res.write(`data: ${JSON.stringify({ type: "hello", run: publicRun(), log: run.log, batches: batchRuns })}\n\n`);
  clients.add(res);
  lastWindowSeen = Math.max(lastWindowSeen, Date.now());
  const ping = setInterval(() => res.write(": ping\n\n"), 20000);
  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
    lastWindowSeen = Math.max(lastWindowSeen, Date.now());
  });
}

// In app mode: window closed and nothing is being generated -> quit. A running generation finishes first;
// opening the icon again during it shows the progress.
if (APP_MODE) {
  setInterval(() => {
    if (clients.size || isRunning()) {
      lastWindowSeen = Math.max(lastWindowSeen, Date.now());
      return;
    }
    if (Date.now() - lastWindowSeen > 15000) {
      console.log("Вікно програми закрите — завершую роботу.");
      process.exit(0);
    }
  }, 3000).unref();
}

async function handle(req, res) {
  const url = new URL(req.url, BASE_URL);
  const route = `${req.method} ${url.pathname}`;
  let part;
  // Other websites can't send this header without a CORS preflight, so they can't drive the app.
  if (req.method === "POST" && req.headers["x-studio"] !== "1") return sendJson(res, 403, { error: "Forbidden" });

  if (route === "GET /api/mcp/hello") {
    return sendJson(res, 200, { app: "studiia" });
  }
  // What Claude or ChatGPT has added or changed appears in the window at once.
  if (req.method === "POST" && req.headers["x-studio-from"] === "mcp") res.on("finish", () => broadcast({ type: "imported" }));
  if (route === "GET /api/remote") return sendJson(res, 200, await remote.status());
  if (req.method === "POST" && (part = /^\/api\/remote\/(enable|disable|password|check)$/.exec(url.pathname))) {
    let extra = {};
    if (part[1] === "enable") extra = await remote.enable();
    else if (part[1] === "disable") await remote.disable();
    else if (part[1] === "password") remote.newPassword();
    else remote.check();
    return sendJson(res, 200, { ...(await remote.status()), ...extra });
  }
  if (route === "GET /api/uninstall") return sendJson(res, 200, { data: DATA_DIR, works: workFolders(), can: Boolean(hooks.canRemove && hooks.canRemove()) });
  if (route === "POST /api/uninstall") {
    const { data, works } = await readBody(req);
    if (!hooks.canRemove || !hooks.canRemove()) throw new Error("Видалити програму звідси не вийде. Спробуйте «Параметри» Windows → «Програми» → «Студія».");
    if (isRunning()) throw new Error("Зараз іде робота. Дочекайтеся кінця або натисніть «Стоп».");
    sendJson(res, 200, { ok: true });
    setTimeout(() => hooks.remove({ data: data === true, works: works === true ? workFolders() : [] }), 700);
    return;
  }
  if (route === "GET /api/update") return sendJson(res, 200, await update.check());
  if (route === "POST /api/update/install") {
    if (isRunning()) throw new Error("Зараз іде робота. Дочекайтеся кінця або натисніть «Стоп», тоді оновлюйте.");
    await update.install((percent) => broadcast({ type: "update", percent }));
    sendJson(res, 200, { ok: true });
    setTimeout(() => hooks.quit(), 700); // the installer waits until the program is closed
    return;
  }
  if (route === "GET /") {
    // The theme is written into the page itself, so a light window does not flash dark while it loads.
    const page = (await fsp.readFile(PAGE_PATH, "utf8"))
      .replace('data-theme="system"', `data-theme="${readLook().theme}"`)
      .replace('data-section="home"', `data-section="${readLook().section}"`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(page);
  }
  if (req.method === "GET" && (part = /^\/ui\/([a-z-]+)\.(css|js)$/.exec(url.pathname))) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    return serveFile(res, path.join(PUBLIC_DIR, `${part[1]}.${part[2]}`), part[2] === "css" ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
  }
  if (route === "POST /api/look") return sendJson(res, 200, writeLook(await readBody(req)));
  if ((part = /^\/api\/batch\/(voice|images)\/([a-z]+)$/.exec(url.pathname))) return batchApi(req, res, part[1], part[2], url);
  if (req.method === "GET" && (part = /^\/batch\/(voice|images)\/([0-9a-f-]{36})\/([^/]+)$/.exec(url.pathname))) {
    const file = await batches[part[1]].fileOf(part[2], decodeURIComponent(part[3]));
    return serveFile(res, file, part[1] === "voice" ? "audio/mpeg" : /\.png$/i.test(file) ? "image/png" : "image/jpeg");
  }
  if (route === "POST /api/pick-folder") return sendJson(res, 200, { dir: await pickFolder((await readBody(req)).from) });
  if (route === "GET /api/favorites") return sendJson(res, 200, { favorites: readFavorites() });
  if (route === "POST /api/favorites") return sendJson(res, 200, { favorites: writeFavorites((await readBody(req)).favorites) });
  if (route === "POST /api/import/voice") return sendJson(res, 200, await importOldVoice(await readBody(req)));
  if (route === "GET /favicon.ico") return serveFile(res, ICON_PATH, "image/x-icon");
  if (route === "GET /api/events") return events(req, res);
  if (route === "GET /api/state") {
    return sendJson(res, 200, {
      keys: await keyStatus(false),
      projects: await Promise.all((await listProjects()).map(describeProject)),
      run: publicRun(),
      unseen: troubles.list().unseen,
      defaults: standard("video"),
      standards: standards(),
      styles: Object.fromEntries(Object.entries(claude.STYLES).map(([k, v]) => [k, v.label])),
      formats: Object.fromEntries(Object.entries(images.FORMATS).map(([k, v]) => [k, v.label]))
    });
  }
  if (route === "GET /api/keys/check") {
    if (startupCheck) await startupCheck;
    return sendJson(res, 200, await keyStatus(true));
  }
  if (route === "GET /api/llm/models") {
    const keys = await getKeys();
    const provider = PROVIDERS.includes(url.searchParams.get("provider")) ? url.searchParams.get("provider") : keys.provider;
    const key = provider === "inworld" ? keys.inworld : provider === "whitetools" ? keys.whitetools : "";
    if (!modelsCache[provider] && claude.GATEWAYS[provider] && (key || provider === "whitetools")) {
      try {
        modelsCache[provider] = await claude.listModels(provider, key);
      } catch {}
    }
    return sendJson(res, 200, { models: modelsCache[provider] || [] });
  }
  if (route === "POST /api/keys") return apiKeys(req, res);
  if (route === "GET /api/flow/status") return sendJson(res, 200, { flow: (await keyStatus(false)).flow });
  // Shows the Google Flow window (to sign in to Google or to look at the project).
  if (route === "POST /api/flow/open") {
    const body = await readBody(req);
    const keys = await getKeys();
    const url = flow.normalizeUrl(body.url) || keys.flowUrl;
    if (!url) return sendJson(res, 400, { error: "Спершу вставте посилання на проєкт Google Flow." });
    await flow.open(url);
    return sendJson(res, 200, { ok: true });
  }
  if (route === "GET /api/voices") {
    if (!voicesCache) voicesCache = await tts.listVoices();
    return sendJson(res, 200, { voices: voicesCache });
  }
  if (route === "POST /api/preview") {
    const body = await readBody(req);
    const s = cleanSettings({ voice: body.voice, rate: body.rate, volume: body.volume });
    const text = String(body.text || "").slice(0, 300) || "Hello! This is how this voice sounds.";
    const audio = await tts.synthesize(text, s);
    res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
    return res.end(audio);
  }
  if (route === "GET /api/project") return sendJson(res, 200, await loadProject(url.searchParams.get("name")));
  if (route === "POST /api/project/save") {
    const body = await readBody(req);
    const name = safeName(body.name);
    const dir = projectDir(name);
    // Only what is already there: changing a setting must not bring a deleted folder back.
    if (!fs.existsSync(path.join(dir, pipeline.FILES.project))) return sendJson(res, 200, { ok: false });
    const script = isStarted(dir) ? await scriptOf(dir) : String(body.script || "");
    const settings = fitVoice(cleanSettings(body.settings), script, dir);
    await saveProjectMeta(name, settings, isStarted(dir) ? undefined : script);
    return sendJson(res, 200, { ok: true, voice: settings.voice, language: languageInfo(script) });
  }
  if (route === "POST /api/project/add") return sendJson(res, 200, await addProject(await readBody(req)));
  if (route === "POST /api/project/move") {
    const body = await readBody(req);
    return sendJson(res, 200, { dir: await moveProject(body.name, body.folder) });
  }
  if (route === "POST /api/standard") {
    const { kind, settings } = await readBody(req);
    return sendJson(res, 200, { standards: keepStandard(kind, settings) });
  }
  if (route === "POST /api/project/estimate") return sendJson(res, 200, estimate(await readBody(req)));
  if (route === "GET /api/folder") return sendJson(res, 200, folderStatus());
  if (route === "POST /api/folder") return sendJson(res, 200, writeFolder((await readBody(req)).base));
  if (route === "POST /api/project/remove") {
    await removeProject((await readBody(req)).name);
    return sendJson(res, 200, { ok: true });
  }
  // Where the project would live, shown under the script before «Старт». Changes nothing.
  if (route === "POST /api/project/folder") {
    const body = await readBody(req);
    const name = safeName(body.name);
    return sendJson(res, 200, { dir: folderFor(name, { chosen: body.folder }) });
  }
  if (route === "POST /api/queue") {
    const body = await readBody(req);
    await addToQueue((body.names || []).map(String), body.first === true);
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/queue/remove") {
    dropFromQueue((await readBody(req)).name);
    return sendJson(res, 200, { ok: true });
  }
  // «Продовжити» after a halt or a restart, or the end of a pause right now.
  if (route === "POST /api/queue/continue") {
    if (run.running) {
      if (run.control.resume) run.control.resume();
    } else if (run.queue.length) runQueue();
    return sendJson(res, 200, { ok: true });
  }
  if (route === "GET /api/troubles") return sendJson(res, 200, troubles.list());
  if (route === "POST /api/troubles/seen") {
    troubles.seen();
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/troubles/clear") {
    troubles.clear();
    return sendJson(res, 200, troubles.list());
  }
  if (route === "POST /api/troubles/open") {
    await fsp.mkdir(troubles.dir, { recursive: true });
    spawn("explorer", [fs.existsSync(troubles.file) ? troubles.file : troubles.dir], { detached: true, stdio: "ignore" }).unref();
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/stop") {
    stopRun();
    if (!run.running) {
      saveQueue();
      broadcast({ type: "state", run: publicRun() });
    }
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/voice") {
    rememberVoice(String((await readBody(req)).voice || ""));
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/verify") {
    const body = await readBody(req);
    const p = await loadProject(body.name);
    if (!p.started) return sendJson(res, 200, { check: null });
    await pipeline.writeAtomic(path.join(p.dir, pipeline.FILES.report), pipeline.reportText(p.check, p.name));
    return sendJson(res, 200, { check: p.check });
  }
  if (route === "POST /api/open") {
    const body = await readBody(req);
    const dir = folderFor(body.name);
    await fsp.mkdir(dir, { recursive: true });
    spawn("explorer", [dir], { detached: true, stdio: "ignore" }).unref();
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/open-video") {
    const body = await readBody(req);
    const file = path.join(projectDir(body.name), montage.FINAL);
    if (!fs.existsSync(file)) return sendJson(res, 404, { error: "Відео ще немає." });
    spawn("explorer", [file], { detached: true, stdio: "ignore" }).unref();
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/open-montage") {
    for (const sub of ["music", "talking_logo", "fonts"]) await fsp.mkdir(path.join(MONTAGE_DIR, sub), { recursive: true });
    spawn("explorer", [MONTAGE_DIR], { detached: true, stdio: "ignore" }).unref();
    return sendJson(res, 200, { ok: true });
  }
  let m;
  if (req.method === "GET" && (m = /^\/file\/([^/]+)\/(media|audio)\/(\d{1,5})\.(jpg|mp3)$/.exec(url.pathname))) {
    const dir = projectDir(decodeURIComponent(m[1]));
    return serveFile(res, path.join(dir, m[2], `${m[3]}.${m[4]}`), m[4] === "jpg" ? "image/jpeg" : "audio/mpeg");
  }
  if (req.method === "GET" && (m = /^\/sheet\/([^/]+)\/([a-z0-9_]+\.[a-z0-9_]+)\.jpg$/.exec(url.pathname))) {
    return serveFile(res, pipeline.sheetFile(projectDir(decodeURIComponent(m[1])), m[2]), "image/jpeg");
  }
  sendJson(res, 404, { error: "Not found" });
}

// Edge (or Chrome) in "app" mode: a separate window with no address bar or tabs, like a normal program.
function findAppBrowser() {
  const bases = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = [];
  for (const base of bases) {
    candidates.push(path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
    candidates.push(path.join(base, "Google", "Chrome", "Application", "chrome.exe"));
  }
  return candidates.find((file) => fs.existsSync(file)) || "";
}

function openBrowser() {
  if (process.argv.includes("--no-open")) return;
  const browser = APP_MODE ? findAppBrowser() : "";
  if (browser) {
    spawn(browser, [`--app=${BASE_URL}`, "--window-size=1320,960"], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  spawn("cmd", ["/c", "start", "", BASE_URL], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    else res.end();
  });
});

// Used by the Electron app: starts on a free port and resolves with the page address.
async function start({ port = 0 } = {}) {
  try {
    await importOldKeys();
  } catch (error) {
    console.log(`Не вдалося підхопити старі ключі: ${error.message}`);
  }
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  for (const batch of Object.values(batches)) batch.load();
  await restoreQueue();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  const url = `http://${HOST}:${server.address().port}`;
  tellPort(server.address().port);
  remote.start();
  aiLink.refresh(DATA_DIR);
  console.log(`Студія працює: ${url}`);
  // One real test of the chosen model at start (a fraction of a cent), so the window can show «✓ відповідає» right away.
  startupCheck = keyStatus(true, true).catch(() => {});
  return url;
}

// The folders the program itself makes for finished work. A folder chosen for one job is the user's own: it stays.
const workFolders = () => ["Відео", "Озвучка", "Картинки"].map(homeOf).filter((d) => fs.existsSync(d));

// Before the program is removed: nothing of it may stay in Tailscale, Claude and ChatGPT.
async function letGo() {
  closeRun();
  aiLink.forget();
  await remote.disable().catch((error) => console.log(`Доступ з інтернету: ${error.message}`));
}

const hooks = { quit: () => {} }; // the window puts its own here

function isRunning() {
  return run.running || Object.values(batches).some((b) => b.running);
}

module.exports = { hooks, letGo, readLook, standardFolder, start, isRunning, stopRun: closeRun, PROJECTS_DIR, DATA_DIR };

// Started directly (ЗАПУСТИТИ.cmd or Студія.vbs): fixed port and a browser window.
if (require.main === module) {
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.log(`Програма вже запущена: ${BASE_URL}`);
      openBrowser();
      setTimeout(() => process.exit(0), 500);
      return;
    }
    throw error;
  });
  importOldKeys()
    .catch((error) => console.log(`Не вдалося підхопити старі ключі: ${error.message}`))
    .finally(async () => {
      fs.mkdirSync(PROJECTS_DIR, { recursive: true });
      for (const batch of Object.values(batches)) batch.load();
  await restoreQueue();
      server.listen(PORT, HOST, () => {
        tellPort(PORT);
        remote.start();
        console.log(`Студія працює: ${BASE_URL}`);
        if (!APP_MODE) console.log("Не закривайте це вікно, поки працюєте в програмі.");
        openBrowser();
      });
    });
  process.on("SIGINT", () => (closeRun(), process.exit(0)));
  process.on("SIGTERM", () => (closeRun(), process.exit(0)));
}
