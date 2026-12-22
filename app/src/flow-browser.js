"use strict";

// Google Flow in a real browser (Chrome, or Edge if there is no Chrome) with its own profile
// Documents\Студія\flow-browser. Google does not let anyone sign in inside a program's built-in window,
// nor in a browser a program controls, so the user signs in to Google in this profile once (opened as a
// plain browser); the profile keeps the sign-in.
// The app talks to that browser over its local debugging port (Chrome DevTools Protocol) and does what a
// person would do: types the prompt, presses the arrow, waits for the new picture and saves it.
// Several tabs can work at the same time (FLOW_TABS): each tab makes one picture at a time.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const PAGE_TIMEOUT_MS = 60000;
// Picture models offered by Flow (seen 2026-12-13). "" = leave the one chosen in Flow.
const MODELS = ["Nano Banana 2 Lite", "Nano Banana 2.1", "Nano Banana 3"];
const JOB_TIMEOUT_MS = 2.5 * 60000; // a picture Flow accepted but never showed
const IMAGE_TIMEOUT_MS = 5 * 60000;
const MAX_TABS = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function profileDir() {
  const base = process.env.STUDIO_DATA_DIR || path.join(require("os").homedir(), "Documents", "Студія");
  return path.join(base, "flow-browser");
}

function findBrowser() {
  const bases = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const list = [];
  for (const b of bases) list.push(path.join(b, "Google", "Chrome", "Application", "chrome.exe"));
  for (const b of bases) list.push(path.join(b, "Microsoft", "Edge", "Application", "msedge.exe"));
  return list.find((f) => fs.existsSync(f)) || "";
}

// kind: see patience.js. Unless said otherwise only the user can help (no browser, no sign-in).
function fatal(message, kind = "access") {
  const error = new Error(message);
  error.fatal = true;
  error.kind = kind;
  return error;
}

function projectId(url) {
  const m = /\/project\/([0-9a-f-]{36})/i.exec(String(url || ""));
  return m ? m[1].toLowerCase() : "";
}

// ---------- the browser ----------

async function json(port, route, method = "GET") {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Port of a running Flow browser, or 0.
async function runningPort() {
  try {
    const port = Number(fs.readFileSync(path.join(profileDir(), "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]);
    if (!port) return 0;
    await json(port, "/json/version");
    return port;
  } catch {
    return 0;
  }
}

// Is the Flow profile open in a browser right now? (Chrome keeps "lockfile" locked while it runs.)
function profileInUse() {
  const lock = path.join(profileDir(), "lockfile");
  if (!fs.existsSync(lock)) return false;
  try {
    fs.unlinkSync(lock); // a leftover from a closed browser can be removed; a live one cannot
    return false;
  } catch {
    return true;
  }
}

function browserExe() {
  const exe = findBrowser();
  if (!exe) throw fatal("Для Google Flow потрібен Google Chrome або Microsoft Edge, а їх на комп'ютері не знайдено.");
  return exe;
}

async function launch(url) {
  const exe = browserExe();
  if (profileInUse()) {
    throw fatal("Закрийте вікно Chrome з Google Flow, у якому ви входили в акаунт, і натисніть «Старт» ще раз.");
  }
  const dir = profileDir();
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.unlinkSync(path.join(dir, "DevToolsActivePort"));
  } catch {}
  spawn(
    exe,
    [
      `--user-data-dir=${dir}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      // Keeps the Flow pages working while their window is behind others, minimized, or the tab is not shown.
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--window-size=1280,900",
      url
    ],
    { detached: true, stdio: "ignore" }
  ).unref();
  for (let i = 0; i < 40; i += 1) {
    await sleep(500);
    const port = await runningPort();
    if (port) return port;
  }
  throw new Error("Браузер для Google Flow не запустився.");
}

let launching = null;
let pickLock = Promise.resolve();
async function browserPort(url) {
  const port = await runningPort();
  if (port) return port;
  if (!launching) launching = launch(url).finally(() => (launching = null));
  return launching;
}

// ---------- one Flow tab ----------

class Tab {
  constructor(index) {
    this.index = index;
    this.ws = null;
    this.targetId = "";
    this.nextId = 0;
    this.pending = new Map();
    this.settingsApplied = ""; // aspect set in Flow's menu since the page was loaded
    this.requests = new Map(); // this tab's own requests to Flow: requestId -> { t, done }
    this.active = 0; // prompts in progress in this tab
    this.inputLock = Promise.resolve(); // one prompt is typed at a time
  }

  get label() {
    return `Google Flow (вкладка ${this.index + 1})`;
  }

  close() {
    if (!this.ws) return;
    try {
      this.ws.close();
    } catch {}
    for (const p of this.pending.values()) p.reject(new Error("зв'язок з браузером Google Flow обірвався"));
    this.pending.clear();
    this.ws = null;
    this.targetId = "";
  }

  send(method, params = {}) {
    if (!this.ws) return Promise.reject(new Error("немає зв'язку з браузером Google Flow"));
    const id = (this.nextId += 1);
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`браузер не відповів (${method})`));
      }, 60000);
    });
  }

  // Connects to this tab's page in the browser (opens the browser and the page if needed).
  async connect(url) {
    if (this.ws && this.ws.readyState === 1) {
      try {
        const { targetInfos } = await this.send("Target.getTargets");
        if (targetInfos.some((t) => t.targetId === this.targetId)) return;
      } catch {}
      this.close();
    }
    // Tabs pick their pages one after another, so two tabs never take the same page.
    const page = await (pickLock = pickLock.then(async () => {
      const port = await browserPort(url);
      const taken = new Set(tabs.filter((t) => t !== this && t.targetId).map((t) => t.targetId));
      const pages = (await json(port, "/json/list")).filter((t) => t.type === "page" && !taken.has(t.id));
      let found = pages.find((t) => /flow\.google\.com/.test(t.url)) || pages.find((t) => /accounts\.google\.com/.test(t.url));
      if (!found) found = await json(port, `/json/new?${encodeURIComponent(url)}`, "PUT");
      this.targetId = found.id;
      return found;
    }).catch((error) => {
      this.targetId = "";
      throw error;
    }));
    pickLock = pickLock.catch(() => {});
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("не вдалося з'єднатися з браузером Google Flow"));
    });
    this.ws = ws;
    this.targetId = page.id;
    this.settingsApplied = "";
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === "Page.frameNavigated" && msg.params && msg.params.frame && !msg.params.frame.parentId) this.settingsApplied = "";
      // Flow answers "make this picture" to the tab that asked, naming the new picture's id.
      if (msg.method === "Network.requestWillBeSent" && msg.params.request.method === "POST" && /\/batchexecute/.test(msg.params.request.url)) {
        this.requests.set(msg.params.requestId, { t: Date.now(), done: false });
        if (this.requests.size > 300) this.requests.delete(this.requests.keys().next().value);
      }
      if (msg.method === "Network.loadingFinished" && this.requests.has(msg.params.requestId)) {
        const req = this.requests.get(msg.params.requestId);
        req.done = true;
        req.tDone = Date.now();
      }
      if (!msg.id) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.close();
    };
    await this.send("Page.enable");
    await this.send("Network.enable", { maxPostDataSize: 0 });
    // A tab that is not in front still gets keyboard focus, so typing works in every tab.
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  }

  async inPage(code) {
    const r = await this.send("Runtime.evaluate", {
      expression: `(async () => { ${PAGE_LIB}\n${code} })()`,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error((d.exception && d.exception.description) || d.text || "помилка на сторінці Flow");
    }
    return r.result.value;
  }

  pageUrl() {
    return this.inPage("return location.href;").catch(() => "");
  }

  async mouseClick(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  // A real mouse click where the element is; a scripted one if something lies on top of it.
  async clickIn(finder, what) {
    const p = await this.inPage(`const e = ${finder}; return e ? point(e) : null;`);
    if (!p) throw new Error(`на сторінці Flow не знайдено: ${what}`);
    if (p.free) await this.mouseClick(p.x, p.y);
    else await this.inPage(`const e = ${finder}; if (e) press(e);`);
    await sleep(450);
  }

  // Puts text into a field in place of what is there. Never with Ctrl+A / Delete keys: outside a text field
  // Flow takes them as "select all pictures" and "move to trash".
  async fill(finder, text, what) {
    const focused = `const e = ${finder}; return Boolean(e && (document.activeElement === e || e.contains(document.activeElement)));`;
    for (let attempt = 1; ; attempt += 1) {
      await this.clickIn(finder, what);
      if (await this.inPage(focused)) break;
      await this.inPage(`const e = ${finder}; if (e) e.focus();`);
      if (await this.inPage(focused)) break;
      if (attempt === 3) throw new Error(`курсор не став у поле: ${what}`);
    }
    await this.inPage(`const e = ${finder}; if (e.select) e.select(); else document.execCommand("selectAll");`);
    await sleep(60);
    await this.send("Input.insertText", { text });
  }

  async key(name, ctrl = false) {
    const [k, code, vk] = KEYS[name];
    const base = { key: k, code, windowsVirtualKeyCode: vk, modifiers: ctrl ? 2 : 0 };
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
}

const KEYS = { Escape: ["Escape", "Escape", 27] };

// ---------- helpers that run inside the Flow page ----------

const PAGE_LIB = String.raw`
const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const editor = () => [...document.querySelectorAll('[contenteditable="true"]')]
  .find((e) => vis(e) && (e.classList.contains("ProseMirror") || e.getAttribute("role") === "textbox"));
const composer = () => { let n = editor(); while (n && !n.querySelector('button[type="submit"]')) n = n.parentElement; return n; };
// The settings chip ("🍌 Nano Banana 3 … x2") is also a submit-type button: the arrow is the last one without "x1…x4".
const isSettings = (b) => /\bx[1-4]\s*$/.test(b.innerText.trim());
const submitBtn = () => { const c = composer(); return c && [...c.querySelectorAll('button[type="submit"]')].filter((b) => !isSettings(b)).pop(); };
const settingsBtn = () => { const c = composer(); return c && [...c.querySelectorAll("button")].find(isSettings); };
const point = (e) => {
  e.scrollIntoView({ block: "center", inline: "center" });
  const r = e.getBoundingClientRect();
  const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
  const hit = document.elementFromPoint(x, y);
  return { x, y, free: Boolean(hit && (hit === e || e.contains(hit))) };
};
const press = (e) => {
  const o = { bubbles: true, cancelable: true, view: window, button: 0 };
  e.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerType: "mouse", isPrimary: true }));
  e.dispatchEvent(new MouseEvent("mousedown", o));
  e.dispatchEvent(new PointerEvent("pointerup", { ...o, pointerType: "mouse", isPrimary: true }));
  e.dispatchEvent(new MouseEvent("mouseup", o));
  e.click();
};
const base = (src) => String(src).replace(/=[^=/]*$/, "");
const pictures = () => [...document.querySelectorAll("img")].filter((i) => /\/asb\//.test(i.src));
const ERR = /не вдалося|не вдалось|помилк|порушу|ліміт|failed|went wrong|unable to|couldn.t|violat|limit/gi;
const errorTexts = () => (document.body.innerText.match(ERR) || []).length;
`;

// ---------- what one tab does for one prompt ----------

// The project page with its prompt box, signed in.
async function ensurePage(tab, url, signal) {
  await tab.connect(url);
  const onProject = (href) => {
    try {
      const u = new URL(href);
      return u.host === "flow.google.com" && projectId(u.pathname) === projectId(url) && !/\/project\/[^/]+\/./.test(u.pathname);
    } catch {
      return false;
    }
  };
  if (!onProject(await tab.pageUrl())) await tab.send("Page.navigate", { url }).catch(() => {});
  const started = Date.now();
  let reloaded = false;
  while (Date.now() - started < PAGE_TIMEOUT_MS) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    const href = await tab.pageUrl();
    if (/accounts\.google\.com|flow\.google\.com\/about\b/.test(href) && Date.now() - started > 3000) {
      throw fatal("Google Flow: немає входу в Google. У вкладці «Генератори картинок» натисніть «Увійти в Google Flow», увійдіть, закрийте те вікно Chrome і натисніть «Старт» ще раз.");
    }
    if (onProject(href)) {
      if (await tab.inPage("return Boolean(editor() && submitBtn());").catch(() => false)) return;
    } else if (!reloaded && Date.now() - started > 5000) {
      reloaded = true; // somewhere else in Flow (a picture opened, the home page): back to the project
      await tab.send("Page.navigate", { url }).catch(() => {});
    }
    await sleep(1000);
  }
  throw new Error("Google Flow не відкрився за хвилину. Перевірте посилання на проєкт і інтернет.");
}

// The cookie notice at the bottom covers the prompt box: it is hidden (not answered).
// "Агент Flow" (the chat assistant) is switched off: prompts go straight to the picture model.
async function preparePage(tab, log) {
  await tab
    .inPage(`
    for (const e of document.querySelectorAll("body *")) {
      const s = getComputedStyle(e);
      if ((s.position === "fixed" || s.position === "sticky") && /cookie/i.test(e.innerText) && e.innerText.length < 600 && e.querySelector("button")) e.style.display = "none";
    }
  `)
    .catch(() => {});
  // The assistant's side panel has its own prompt box: closed, so the main one is used.
  const panelClose = `[...document.querySelectorAll("button")].find((b) => vis(b) && b.innerText.trim() === "right_panel_close")`;
  if (await tab.inPage(`return Boolean(${panelClose});`)) {
    await tab.clickIn(panelClose, "закрити панель агента");
    await sleep(800);
  }
  const agentOn = `[...(composer() || document).querySelectorAll("button")].find((b) => vis(b) && /^spark$/.test(b.innerText.trim()) && b.getAttribute("aria-pressed") === "true")`;
  if (await tab.inPage(`return Boolean(${agentOn});`)) {
    await tab.clickIn(agentOn, "перемикач «Агент Flow»");
    await sleep(700);
    if (await tab.inPage(`return Boolean(${agentOn});`)) log(`${tab.label}: не вдалося вимкнути «Агент Flow».`);
    else log(`${tab.label}: вимкнув «Агент Flow», промти йдуть прямо в модель картинок.`);
  }
}

// Pictures (not video), one result per prompt, the project's aspect ratio. A failure here is not fatal:
// whatever is already chosen in Flow is used.
async function applySettings(tab, aspect, log, model) {
  await tab.clickIn("settingsBtn()", "кнопка налаштувань (x1…x4)");
  const radio = (test) => `[...document.querySelectorAll('[role="radio"]')].find((e) => vis(e) && ${test})`;
  const imageMode = radio(`/^image\\b/.test(e.innerText.trim())`);
  const one = radio(`e.innerText.trim() === "x1"`);
  const setRadio = async (finder, what) => {
    const state = await tab.inPage(`const e = ${finder}; return e ? e.getAttribute("aria-checked") : null;`);
    if (state === null) log(`${tab.label}: не знайшов перемикач ${what}.`);
    else if (state !== "true") await tab.clickIn(finder, what);
  };
  await setRadio(imageMode, "режим «Зображення»");

  // The picture model ("Nano Banana 2 Lite", "Nano Banana 2.1", "Nano Banana 3"); empty = whatever is chosen in Flow.
  if (model) {
    const clean = `((t) => t.replace(/^[^A-Za-z0-9]+/, "").replace(/\\s+/g, " ").trim())`;
    const modelBtn = `[...document.querySelectorAll("button")].find((b) => vis(b) && b !== settingsBtn() && /Nano Banana|Imagen/i.test(b.innerText) && !b.closest('[role="menu"]'))`;
    const currentModel = await tab.inPage(`const b = ${modelBtn}; return b ? ${clean}(b.innerText.split("\\n")[0]) : null;`);
    if (currentModel === null) log(`${tab.label}: не знайшов вибір моделі.`);
    else if (currentModel !== model) {
      await tab.clickIn(modelBtn, "вибір моделі");
      const item = `[...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"]')].find((e) => vis(e) && ${clean}(e.innerText) === ${JSON.stringify(model)})`;
      if (await tab.inPage(`return Boolean(${item});`)) await tab.clickIn(item, `модель ${model}`);
      else {
        log(`${tab.label}: у Flow немає моделі «${model}», лишаю «${currentModel}».`);
        await tab.key("Escape");
      }
      await sleep(500);
    }
  }

  await setRadio(one, "x1");
  const ratioBtn = `[...document.querySelectorAll("button")].find((b) => vis(b) && b !== settingsBtn() && /\\b\\d+:\\d+\\b/.test(b.innerText))`;
  const current = await tab.inPage(`const b = ${ratioBtn}; return b ? b.innerText.match(/\\b(\\d+:\\d+)\\b/)[1] : null;`);
  if (current === null) log(`${tab.label}: не знайшов вибір співвідношення сторін.`);
  else if (current !== aspect) {
    await tab.clickIn(ratioBtn, "співвідношення сторін");
    const option = `[...document.querySelectorAll('[role="menuitemradio"],[role="option"],[role="menuitem"]')].find((e) => vis(e) && new RegExp("^${aspect}(\\\\s|$)").test(e.innerText.trim()))`;
    await tab.clickIn(option, `співвідношення ${aspect}`);
  }
  await tab.key("Escape");
  await sleep(300);
  if (await tab.inPage("return Boolean(document.querySelector('[role=\"menu\"]') || (settingsBtn() && settingsBtn().getAttribute('aria-expanded') === 'true'));")) await tab.key("Escape");
  await sleep(300);
  const summary = await tab.inPage("const b = settingsBtn(); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : '';");
  log(`${tab.label}: налаштування «${summary}», формат ${aspect}.`);
  if (model && !summary.includes(model)) log(`${tab.label}: увага — модель у Flow не «${model}».`);
}

// Pictures already handed out (by any tab): a tab never takes a picture another tab has taken.
const claimed = new Set();

// A pause between two prompts sent to Flow (by any tab): FLOW_GAP_SEC, 7 s unless set otherwise.
let gapMs = 7000;
let nextSubmitAt = 0;
async function waitGap(signal) {
  const now = Date.now();
  const at = Math.max(now, nextSubmitAt);
  nextSubmitAt = at + gapMs;
  while (Date.now() < at) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    await sleep(Math.min(500, at - Date.now()));
  }
}

// Only Latin letters and digits: the same text looks the same in a prompt and inside Flow's request.
const plain = (text) => String(text).replace(/\\+u[0-9a-f]{4}/gi, "").replace(/[^A-Za-z0-9]+/g, "").toLowerCase();

// How many "limit used up" messages the page shows now.
function limitMessages(tab) {
  return tab
    .inPage("return (document.body.innerText.match(/вичерпали ліміт|usage limit|limit reached|reached your limit/gi) || []).length;")
    .catch(() => 0);
}

// The reason on the newest error card ("Помилка" plus the text under it).
function errorCard(tab) {
  return tab
    .inPage(`
    const errRe = new RegExp(ERR.source, "i"); // ERR is global: its .test() would skip every other match
    const first = [...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && vis(e) && errRe.test(e.innerText));
    if (!first) return "";
    let card = first;
    while (card.parentElement && card.parentElement.innerText.length < 400) card = card.parentElement;
    return card.innerText.replace(/\\s+/g, " ").trim().slice(0, 300);
  `)
    .catch(() => "");
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// ---------- character samples ("ingredients") ----------
// A sample is a picture made earlier in this Flow project (a character sheet), known by its media id.
// Flow's list of ingredients shows names and thumbnails but no ids, so each sample's own page is opened once
// to learn its name and its picture address; the address then points to exactly that picture in the list.

const samples = new Map(); // media id -> { title, base }

// Must run while this tab has no prompts in progress: it leaves the project page for a moment.
async function learnSamples(tab, url, ids, signal) {
  const found = [];
  for (const id of ids) {
    if (samples.has(id)) {
      found.push(id);
      continue;
    }
    if (signal && signal.aborted) throw new Error("Зупинено.");
    await tab.send("Page.navigate", { url: `${url}/edit/${id}` }).catch(() => {});
    const started = Date.now();
    while (Date.now() - started < 15000) {
      const r = await tab
        .inPage(`
        if (!location.pathname.toLowerCase().includes("/edit/${id}")) return null;
        const name = [...document.querySelectorAll('input[type="text"]')].find((i) => vis(i) && i.value.trim());
        // The picture with this very id, not its neighbours in the strip on top.
        const big = pictures().find((i) => (i.getAttribute("data-media-id") || "").toLowerCase() === "${id}" && i.complete);
        return name && big ? { title: name.value.trim(), base: base(big.src) } : null;
      `)
        .catch(() => null);
      if (r) {
        samples.set(id, r);
        found.push(id);
        break;
      }
      await sleep(300);
    }
  }
  await tab.send("Page.navigate", { url }).catch(() => {});
  return found;
}

const CHIPS = "(composer() ? composer().querySelectorAll('flow-ingredient-chip').length : 0)";
const SEARCH = "document.querySelector('.cdk-overlay-container input.search-input')";

async function until(test, ms, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await test();
    if (r) return r;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

// Puts exactly these samples into the prompt box (none: an empty box).
async function attachSamples(tab, ids) {
  if (await tab.inPage(`return ${CHIPS};`)) {
    await tab.clickIn('[...composer().querySelectorAll("button")].find((b) => vis(b) && b.innerText.trim() === "close")', "очистити запит");
    if (!(await until(() => tab.inPage(`return ${CHIPS} === 0;`), 4000))) throw new Error("старі зразки не прибрались із запиту");
  }
  let count = 0;
  for (const id of ids) {
    const sample = samples.get(id);
    if (!sample) throw new Error("невідомий зразок персонажа");
    if (!(await tab.inPage(`return Boolean(${SEARCH});`))) {
      await tab.clickIn('[...composer().querySelectorAll("button")].find((b) => vis(b) && b.innerText.trim() === "add")', "додати зразок");
      if (!(await until(() => tab.inPage(`return Boolean(${SEARCH});`), 5000))) throw new Error("список зразків не відкрився");
    }
    await tab.fill(SEARCH, sample.title, "пошук зразка");
    const option = `[...document.querySelectorAll('[role="listbox"] [role="option"]')].find((o) => { const i = o.querySelector('img'); return i && base(i.src) === ${JSON.stringify(sample.base)}; })`;
    if (!(await until(() => tab.inPage(`return Boolean(${option});`), 8000))) {
      await tab.key("Escape");
      throw new Error(`у списку Flow немає зразка «${sample.title}»`);
    }
    await tab.clickIn(option, "зразок персонажа");
    count += 1;
    const ready = `return ${CHIPS} === ${count} && !composer().querySelector('flow-ingredient-chip [aria-busy="true"]');`;
    if (!(await until(() => tab.inPage(ready), 10000))) throw new Error("зразок персонажа не додався до запиту");
  }
}

// Types the prompt and presses the arrow. Only one prompt at a time is typed in a tab (its input lock);
// the waiting for pictures runs side by side. Returns this prompt's own "make the picture" request(s).
async function submitPrompt(tab, prompt, { url, aspect, model, refs = [], signal, log, onSubmit }) {
  let release;
  const gate = new Promise((r) => (release = r));
  const before = tab.inputLock;
  tab.inputLock = before.then(() => gate);
  await before;
  try {
    await ensurePage(tab, url, signal);
    await preparePage(tab, log);
    const wanted = `${aspect}|${model || ""}`;
    if (tab.settingsApplied !== wanted) {
      try {
        await applySettings(tab, aspect, log, model);
      } catch (error) {
        log(`${tab.label}: не вдалося виставити налаштування (${error.message}). Беру ті, що вже вибрані у Flow.`);
        await tab.key("Escape").catch(() => {});
      }
      tab.settingsApplied = wanted;
    }
    if (signal && signal.aborted) throw new Error("Зупинено.");

    await attachSamples(tab, refs);
    await tab.fill("editor()", prompt, "поле для запиту");
    // Exactly this prompt, nothing left from before, and the right number of samples.
    const typed = await until(async () => {
      const r = await tab.inPage(`const e = editor(), b = submitBtn(); return { text: e ? e.innerText : "", ready: Boolean(b && !b.disabled), chips: ${CHIPS} };`);
      return r.ready && r.chips === refs.length && plain(r.text) === plain(prompt);
    }, 5000);
    if (!typed) throw new Error("Google Flow не прийняв текст промту.");
    await waitGap(signal);
    const limitsBefore = await limitMessages(tab);
    const clicked = Date.now();
    await tab.clickIn("submitBtn()", "кнопка «Почати створення»");
    if (onSubmit) onSubmit(tab.index + 1);

    // The "make pictures" request goes out right after the arrow and carries the prompt's text: that is how it
    // is recognised (Flow renames its requests from time to time). The next prompt in this tab is typed only
    // after it is seen, so each prompt knows its own request.
    const key = plain(prompt).slice(0, 60);
    for (let i = 0; i < 48; i += 1) {
      for (const [rid, req] of tab.requests) {
        if (req.t < clicked - 300 || req.owner || req.other) continue;
        const post = await tab.send("Network.getRequestPostData", { requestId: rid }).catch(() => null);
        if (!post) continue;
        let text = post.postData || "";
        try {
          text = decodeURIComponent(text.replace(/\+/g, " "));
        } catch {}
        if (!plain(text).includes(key)) {
          req.other = true;
          continue;
        }
        req.owner = true;
        // Ids already in the question (the project, the character samples) are not the answer.
        return { rid, asked: new Set((text.match(UUID_RE) || []).map((m) => m.toLowerCase())), limitsBefore };
      }
      await sleep(250);
    }
    throw new Error("Google Flow не почав генерацію (стрілка не спрацювала).");
  } finally {
    release();
  }
}

async function generateNow(tab, prompt, options) {
  const { signal } = options;
  const { rid, asked, limitsBefore } = await submitPrompt(tab, prompt, options);

  // The picture ids Flow names in its answer to this prompt's own request. The answer comes before the picture
  // is ready. Other prompts' and other tabs' pictures appear on the page too, so only these ids count.
  const started = Date.now();
  let ids = null;
  let answeredAt = 0;
  while (Date.now() - started < IMAGE_TIMEOUT_MS) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    await sleep(1200);
    if (!ids) {
      const req = tab.requests.get(rid);
      if (!req) throw new Error("зв'язок з браузером Google Flow обірвався");
      if (!req.done) continue;
      const body = await tab.send("Network.getResponseBody", { requestId: rid }).catch(() => null);
      const text = body && body.body ? (body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body) : "";
      ids = [...new Set((text.match(UUID_RE) || []).map((m) => m.toLowerCase()))].filter((id) => !asked.has(id));
      answeredAt = Date.now();
    }
    const r = await tab
      .inPage(`
      const ids = ${JSON.stringify(ids)};
      const found = [...document.querySelectorAll("img[data-media-id]")].filter((i) => ids.includes(i.getAttribute("data-media-id").toLowerCase())
        && /\\/asb\\//.test(i.src) && i.complete && i.naturalWidth >= 256);
      return { pics: found.map((i) => ({ id: i.getAttribute("data-media-id").toLowerCase(), url: base(i.src) })) };
    `)
      .catch(() => ({ lost: true }));
    if (r.lost) throw new Error("сторінка Google Flow перезавантажилась або браузер закрито під час генерації");
    const mine = r.pics.find((p) => !claimed.has(p.id));
    if (mine) {
      claimed.add(mine.id);
      return { id: mine.id, picture: await download(tab, `${mine.url}=s0`) };
    }
    // A new "limit used up" card: the daily limit of the Google AI plan, no use trying the other prompts now.
    const waited = Date.now() - answeredAt;
    if (waited > 4000 && (await limitMessages(tab)) > limitsBefore) {
      throw fatal(
        "Google Flow: вичерпано ліміт генерацій вашої підписки Google AI (Flow пише: спробуйте пізніше). За ці спроби плата не стягувалася. Програма сама пробуватиме раз на годину. Або виберіть іншу модель у вкладці «Генератори картинок»: у кожної свій ліміт.",
        "limit"
      );
    }
    // No picture named in the answer, or named but never shown: Flow refused this prompt.
    if (waited > (ids.length ? JOB_TIMEOUT_MS : 6000)) {
      const text = await errorCard(tab);
      throw new Error(`Google Flow не дав картинку${text ? `: ${text}` : " (можливо, промт не пройшов його правила)"}`);
    }
  }
  throw new Error("Google Flow не дав картинку за 5 хвилин.");
}

// The full-size picture, read by the page itself (it is already signed in). JPEG is kept as is;
// any other format is redrawn as JPEG, since the project keeps pictures as N.jpg.
async function download(tab, url) {
  const b64 = await tab.inPage(`
    const toB64 = (blob) => new Promise((ok, fail) => { const f = new FileReader(); f.onload = () => ok(String(f.result).split(",")[1]); f.onerror = fail; f.readAsDataURL(blob); });
    const res = await fetch(${JSON.stringify(url)}, { credentials: "include" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    let blob = await res.blob();
    if (!/jpe?g/.test(blob.type)) {
      const img = new Image();
      img.src = URL.createObjectURL(blob);
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.95));
    }
    return toB64(blob);
  `);
  return Buffer.from(String(b64 || ""), "base64");
}

// ---------- the tab pool ----------

const tabs = [];
const waiting = []; // jobs waiting for a free place
let tabCount = 4; // Flow tabs working at the same time
let perTab = 1; // prompts in progress at the same time in one tab
let busy = 0;

const clamp = (n) => Math.max(1, Math.min(MAX_TABS, Math.round(Number(n)) || 1));

function setTabs(n, prompts, gapSec) {
  tabCount = clamp(n);
  if (prompts !== undefined) perTab = clamp(prompts);
  if (gapSec !== undefined && Number.isFinite(Number(gapSec))) gapMs = Math.max(0, Math.min(120, Number(gapSec))) * 1000;
}

// The least busy tab with a free place (tabs past the wanted number stay idle); a new tab if all are full.
function freeTab() {
  const open = tabs.filter((t) => t.index < tabCount && t.active < perTab).sort((a, b) => a.active - b.active)[0];
  if (open && (open.active === 0 || tabs.length >= tabCount)) return open;
  if (tabs.length < tabCount) {
    const tab = new Tab(tabs.length);
    tabs.push(tab);
    return tab;
  }
  return open || null;
}

function takeTab() {
  const tab = freeTab();
  if (tab) {
    tab.active += 1;
    return Promise.resolve(tab);
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function giveBack(tab) {
  tab.active -= 1;
  while (waiting.length) {
    const next = freeTab();
    if (!next) break;
    next.active += 1;
    waiting.shift()(next);
  }
}

// Signing in: Google refuses sign-in in a browser that a program controls, so for this the Flow profile
// is opened as a plain browser that the app does not touch. The user signs in and closes the window;
// later runs use the saved sign-in.
async function openForSignIn(url) {
  const port = await runningPort();
  if (port) {
    if (busy) throw new Error("Зараз іде генерація через Google Flow. Дочекайтесь кінця або натисніть «Стоп».");
    const tab = tabs[0] || new Tab(0);
    await tab.connect(url).catch(() => {});
    await tab.send("Browser.close").catch(() => {});
    closeAll();
    for (let i = 0; i < 20 && profileInUse(); i += 1) await sleep(500);
  }
  const dir = profileDir();
  fs.mkdirSync(dir, { recursive: true });
  spawn(browserExe(), [`--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", url], {
    detached: true,
    stdio: "ignore"
  }).unref();
}

function closeAll() {
  for (const t of tabs) t.close();
  tabs.length = 0;
}

module.exports = {
  MAX_TABS,
  MODELS,
  setTabs,

  // Opens the Flow profile as a plain browser for signing in to Google.
  async open(url) {
    await openForSignIn(url);
    return { ok: true };
  },

  // Signed in to Google in the Flow browser? Only the names of Google's sign-in cookies are looked at.
  // Without a running Flow browser the answer is unknown (null): nothing is started just to check.
  async status() {
    const port = await runningPort();
    if (!port) return { available: true, open: false, signedIn: null };
    try {
      const page = (await json(port, "/json/list")).find((t) => t.type === "page");
      if (!page) return { available: true, open: true, signedIn: null };
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      const cookies = await new Promise((resolve) => {
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          if (m.id === 1) resolve((m.result && m.result.cookies) || []);
        };
        ws.send(JSON.stringify({ id: 1, method: "Network.getCookies", params: { urls: ["https://flow.google.com/"] } }));
        setTimeout(() => resolve(null), 4000);
      });
      ws.close();
      if (!cookies) return { available: true, open: true, signedIn: null };
      return { available: true, open: true, signedIn: cookies.some((c) => /^(__Secure-[13]P)?SID$/.test(c.name)) };
    } catch {
      return { available: true, open: true, signedIn: null };
    }
  },

  // One prompt in the first free tab. Resolves with { id, picture }: Flow's id of the picture and its JPEG.
  async generate(prompt, options) {
    busy += 1;
    const tab = await takeTab();
    try {
      return await generateNow(tab, prompt, options);
    } finally {
      busy -= 1;
      giveBack(tab);
    }
  },

  // Which of these pictures still exist in the project and can serve as samples. Call before sending prompts.
  async prepareSamples(url, ids, { signal, log }) {
    if (!ids.length) return [];
    if (busy) throw new Error("зразки готуються до початку генерації, а вона вже йде");
    busy += 1;
    const tab = await takeTab();
    try {
      await ensurePage(tab, url, signal);
      await preparePage(tab, log);
      return await learnSamples(tab, url, ids, signal);
    } finally {
      busy -= 1;
      giveBack(tab);
    }
  },

  // Lets go of the browser; the browser itself stays open for the user.
  close() {
    closeAll();
  }
};
