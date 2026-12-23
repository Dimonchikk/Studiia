"use strict";

// One project = one folder:
//   сценарій.txt               original text
//   рядки — нумеровано.txt     "N text", N = 1..total
//   біблія.txt / bible.json    world bible
//   промти.txt / prompts.json  "N prompt"
//   audio/N.mp3   media/N.jpg  same N as the line
//   звіт.txt                   result of the check

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const { splitIntoLines, linesToText, parseNumbered, checkLines } = require("./lines");
const claude = require("./claude");
const images = require("./images");
const flow = require("./flow");
const tts = require("./tts");
const montage = require("./montage");
const pictures = require("./pictures");
const sounds = require("./sounds");
const { Patience, needsPerson, withKind, times, net } = require("./patience");

const FILES = {
  project: "project.json",
  script: "сценарій.txt",
  lines: "рядки — нумеровано.txt",
  bibleJson: "bible.json",
  bibleText: "біблія.txt",
  promptsJson: "prompts.json",
  promptsText: "промти.txt",
  report: "звіт.txt",
  audioDir: "audio",
  imageDir: "media",
  sheetDir: "персонажі",
  sheetList: "листи.json",
  checkedList: "перевірені картинки.json",
  brokenDir: "пошкоджені картинки",
  checkedSounds: "перевірена озвучка.json",
  brokenSounds: "пошкоджена озвучка"
};

async function writeAtomic(target, data) {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomUUID()}.tmp`);
  await fsp.writeFile(temp, data);
  // Windows refuses to replace a file while somebody reads it (the program's own window, the antivirus).
  // That lasts for moments, so it is tried again for about three seconds.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fsp.rename(temp, target);
      return;
    } catch (error) {
      if (attempt >= 12 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) {
        await fsp.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      await new Promise((r) => setTimeout(r, Math.min(400, 20 * 2 ** attempt)));
    }
  }
}

async function readText(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readJson(file) {
  const text = await readText(file);
  return text === null ? null : JSON.parse(text);
}

async function runPool(items, limit, worker, signal) {
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      if (signal && signal.aborted) return;
      const item = items[cursor];
      cursor += 1;
      await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
}

function fileOk(file, validator) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 1000) return false;
    const fd = fs.openSync(file, "r");
    const head = Buffer.alloc(Math.min(stat.size, 4096));
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    return validator(head);
  } catch {
    return false;
  }
}

const audioOk = (dir, n) => fileOk(path.join(dir, FILES.audioDir, `${n}.mp3`), tts.looksLikeMp3);
const imageFile = (dir, n) => path.join(dir, FILES.imageDir, `${n}.jpg`);
const imageOk = (dir, n) => pictures.looksWhole(imageFile(dir, n));

// ---------- the check ----------

async function verifyProject(dir, { withAudio = true } = {}) {
  const problems = [];
  const lines = parseNumbered((await readText(path.join(dir, FILES.lines))) || "");
  problems.push(...checkLines(lines));

  const bible = await readJson(path.join(dir, FILES.bibleJson));
  if (!bible) problems.push("Немає біблії світу.");
  else problems.push(...claude.checkBible(bible).map((p) => `Біблія: ${p}`));

  const prompts = (await readJson(path.join(dir, FILES.promptsJson))) || {};
  const templates = bible ? claude.templateMap(bible) : new Map();

  const rows = [];
  for (const line of lines) {
    const p = prompts[line.n];
    let promptOk = Boolean(p && p.prompt && p.prompt.startsWith(`${claude.styleOf(bible).prefix}. `) && !/[{}]/.test(p.prompt));
    if (promptOk && bible) {
      // Character templates must be exactly what the bible says.
      if (!claude.promptMatches(p, templates, claude.styleOf(bible))) promptOk = false;
    }
    const row = {
      n: line.n,
      text: line.text,
      prompt: promptOk,
      audio: withAudio ? audioOk(dir, line.n) : null,
      image: imageOk(dir, line.n)
    };
    rows.push(row);
  }

  const missing = { prompt: [], audio: [], image: [] };
  for (const r of rows) {
    if (!r.prompt) missing.prompt.push(r.n);
    if (withAudio && !r.audio) missing.audio.push(r.n);
    if (!r.image) missing.image.push(r.n);
  }
  if (missing.prompt.length) problems.push(`Бракує промтів: ${missing.prompt.join(", ")}`);
  if (missing.audio.length) problems.push(`Бракує озвучки: ${missing.audio.join(", ")}`);
  if (missing.image.length) problems.push(`Бракує картинок: ${missing.image.join(", ")}`);

  // Extra files: numbers that are not in the script (e.g. left from an older version).
  const lineSet = new Set(lines.map((l) => l.n));
  for (const [sub, ext] of [[FILES.audioDir, "mp3"], [FILES.imageDir, "jpg"]]) {
    let names = [];
    try {
      names = await fsp.readdir(path.join(dir, sub));
    } catch {}
    const extra = names
      .map((name) => new RegExp(`^(\\d+)\\.${ext}$`, "i").exec(name))
      .filter((m) => m && !lineSet.has(Number(m[1])))
      .map((m) => m[0]);
    if (extra.length) problems.push(`Зайві файли в ${sub}: ${extra.join(", ")}`);
  }

  // Which models really wrote the bible and the prompts (from the answers, not from the settings).
  const promptModels = [...new Set(Object.values(prompts).map((p) => p && p.model).filter(Boolean))];
  const models = { bible: (bible && bible.written_by) || "", prompts: promptModels };
  return { ok: problems.length === 0, total: lines.length, rows, missing, problems, models };
}

function reportText(result, name) {
  const out = [];
  out.push(`Звіт перевірки: ${name}`);
  out.push(`Час: ${new Date().toLocaleString("uk-UA")}`);
  out.push(`Рядків: ${result.total}`);
  if (result.models && result.models.bible) out.push(`Біблію написала модель: ${result.models.bible}`);
  if (result.models && result.models.prompts.length) out.push(`Промти написала модель: ${result.models.prompts.join(", ")}`);
  out.push(result.ok ? "РЕЗУЛЬТАТ: ВСЕ СХОДИТЬСЯ ✓" : "РЕЗУЛЬТАТ: Є ПРОБЛЕМИ ✗");
  out.push("");
  for (const p of result.problems) out.push(`✗ ${p}`);
  if (result.problems.length) out.push("");
  out.push("№   промт  mp3  jpg  текст");
  for (const r of result.rows) {
    const mark = (v) => (v === null ? " - " : v ? " ✓ " : " ✗ ");
    out.push(`${String(r.n).padEnd(4)}${mark(r.prompt)}   ${mark(r.audio)} ${mark(r.image)} ${r.text}`);
  }
  return `${out.join("\n")}\n`;
}

// ---------- the run ----------

async function prepareLines(dir, settings, scriptText, log) {
  const linesFile = path.join(dir, FILES.lines);
  const existing = await readText(linesFile);
  const savedScript = await readText(path.join(dir, FILES.script));
  if (existing && savedScript !== null && savedScript === scriptText) {
    const lines = parseNumbered(existing);
    if (!checkLines(lines).length) {
      log(`Рядки: беру готові (${lines.length}).`);
      return lines;
    }
  }
  if (existing && savedScript !== null && savedScript !== scriptText) {
    throw new Error("Текст сценарію змінився після першого запуску. Створіть новий проєкт для нового тексту.");
  }
  const lines = splitIntoLines(scriptText, settings.split);
  const problems = checkLines(lines);
  if (problems.length) throw new Error(problems.join(" "));
  await writeAtomic(path.join(dir, FILES.script), scriptText);
  await writeAtomic(linesFile, linesToText(lines));
  log(`Рядки: текст розбито на ${lines.length} рядків, пронумеровано 1–${lines.length}.`);
  return lines;
}

// One project is drawn in one style: once it has a picture, the style of its bible stays. Returns its id or "".
async function fixedStyle(dir) {
  const names = await fsp.readdir(path.join(dir, FILES.imageDir)).catch(() => []);
  if (!names.some((f) => /^\d+\.jpg$/i.test(f))) return "";
  const bible = await readJson(path.join(dir, FILES.bibleJson)).catch(() => null);
  return bible ? claude.styleId(bible.style_id) : "";
}

async function prepareBible(dir, keys, style, scriptText, signal, log, patience) {
  const file = path.join(dir, FILES.bibleJson);
  const existing = await readJson(file);
  style = (await fixedStyle(dir)) || style;
  const other = Boolean(existing) && claude.styleId(existing.style_id) !== style;
  if (existing && !other && !claude.checkBible(existing).length) {
    log(`Біблія світу: беру готову. Стиль картинок: ${claude.styleOf(existing).label}.`);
    return existing;
  }
  log(`Стиль картинок: ${claude.STYLES[style].label}.${other ? " Він змінився, тому біблію і промти пишу заново." : ""}`);
  const bible = await claude.makeBible({ llm: keys.llm, scriptText, style, signal, log, patience });
  // Scenes written for the other look do not fit. Removed first: a crash in between must not leave them with the new bible.
  if (other) await fsp.rm(path.join(dir, FILES.promptsJson), { force: true });
  await writeAtomic(file, `${JSON.stringify(bible, null, 2)}\n`);
  await writeAtomic(path.join(dir, FILES.bibleText), claude.bibleToText(bible));
  const states = bible.characters.reduce((sum, c) => sum + c.states.length, 0);
  log(`Біблія світу готова: ${bible.characters.length} персонажів, ${states} шаблонів.`);
  return bible;
}

async function preparePrompts(dir, keys, bible, lines, signal, log, patience) {
  const file = path.join(dir, FILES.promptsJson);
  const saved = (await readJson(file)) || {};
  const templates = claude.templateMap(bible);
  const existing = new Map();
  for (const line of lines) {
    const p = saved[line.n];
    if (!p) continue;
    const rebuilt = claude.buildPrompt(p.scene, templates, { style: claude.styleOf(bible) });
    if (!rebuilt.problems.length) existing.set(line.n, { scene: p.scene, prompt: rebuilt.prompt, model: p.model });
  }
  let result = existing;
  if (existing.size < lines.length) {
    log(`Промти: готових ${existing.size}, потрібно ще ${lines.length - existing.size}.`);
    const save = async (map) => {
      const obj = {};
      for (const line of lines) if (map.has(line.n)) obj[line.n] = map.get(line.n);
      await writeAtomic(file, `${JSON.stringify(obj, null, 2)}\n`);
      await writeAtomic(
        path.join(dir, FILES.promptsText),
        `${lines.filter((l) => map.has(l.n)).map((l) => `${l.n} ${map.get(l.n).prompt}`).join("\n")}\n`
      );
    };
    // Saved after every batch, so a stop or an error never loses prompts that were already paid for.
    result = await claude.makePrompts({ llm: keys.llm, bible, lines, existing, signal, log, patience, onBatch: save });
    await save(result);
  } else {
    log(`Промти: беру готові (${existing.size}).`);
  }
  return result;
}

// Works through the items. make(item) makes one; a failure that is about the item alone goes to failed(item, error).
// A used up limit, a silent server or several failures in a row mean a pause, then the same item again.
// Resolves with the error that only a person can help with, or null.
async function workThrough(items, workers, { make, failed, patience, signal, inRow }) {
  let streak = 0;
  let blocker = null;
  await runPool(
    items,
    workers,
    async (item) => {
      for (;;) {
        if (blocker) return;
        await patience.pass();
        if (blocker || (signal && signal.aborted)) return;
        try {
          await make(item);
          streak = 0;
          patience.ok();
          return;
        } catch (caught) {
          let error = caught;
          if (signal && signal.aborted) return;
          if (needsPerson(error)) {
            blocker = blocker || error;
            return;
          }
          if (error.kind === "content") {
            failed(item, error);
            return;
          }
          streak += 1;
          // Nobody says why it fails time after time: maybe the internet is gone.
          if (!error.kind && streak >= 3 && !(await net.online())) error = withKind(new Error("Немає інтернету."), "wait");
          const all = error.kind === "limit" || error.status === 429 || streak >= (error.kind === "wait" ? Math.min(inRow, workers) : inRow);
          // Failures without a known reason get two short pauses at most: the items may simply be bad ones.
          if (all && (error.kind || patience.step < 2) && patience.hold(error)) continue;
          if (error.kind === "limit") {
            blocker = blocker || error; // a whole day of waiting did not help
            return;
          }
          failed(item, error);
          return;
        }
      }
    },
    signal
  );
  return blocker;
}

async function makeAudio(dir, settings, lines, { signal, log, progress, note, patience }) {
  const audioDir = path.join(dir, FILES.audioDir);
  await fsp.mkdir(audioDir, { recursive: true });
  const todo = lines.filter((l) => !audioOk(dir, l.n));
  progress("audio", lines.length - todo.length, lines.length);
  if (!todo.length) return log("Озвучка: всі mp3 вже є.");
  log(`Озвучка: потрібно ${todo.length} mp3, голос ${settings.voice}.`);
  let done = lines.length - todo.length;
  let failed = 0;
  const blocker = await workThrough(todo, 3, {
    patience,
    signal,
    inRow: 4,
    make: async (line) => {
      const audio = await tts.synthesize(line.text, { voice: settings.voice, rate: settings.rate, volume: settings.volume });
      if (!tts.looksLikeMp3(audio)) throw new Error("отримано не mp3");
      await writeAtomic(path.join(audioDir, `${line.n}.mp3`), audio);
      done += 1;
      progress("audio", done, lines.length, { n: line.n });
    },
    failed: (line, error) => {
      failed += 1;
      log(`Озвучка ${line.n}: ${error.message}`);
      note("error", `озвучка ${line.n}`, error.message);
    }
  });
  log(`Озвучка: готово ${done} з ${lines.length}${failed ? `, помилок ${failed}` : ""}.`);
  if (blocker) throw blocker;
}

const hash = (text) => crypto.createHash("sha1").update(text).digest("hex").slice(0, 16);
const sheetFile = (dir, key) => path.join(dir, FILES.sheetDir, `${key}.jpg`);

// Character sheets: each character who appears in two or more frames is drawn once from all sides, and that
// picture goes as a sample with every frame they are in. Returns Map "arthur.main" -> { id, state }.
// Kept in <project>\персонажі; delete a picture there to have it drawn anew.
async function prepareSheets(dir, keys, settings, bible, lines, todo, prompts, signal, log) {
  const style = claude.styleOf(bible);
  // Sheets of the realistic look keep the mark they always had, so the ones already drawn still count.
  const lookOf = (k) => hash((style === claude.STYLES.realistic ? "" : `${style.prefix} `) + states.get(k).template);
  const states = new Map();
  for (const c of bible.characters) for (const s of c.states) states.set(`${c.id}.${s.id}`, { ...s, char: c.id, name: c.name });
  const inFrames = new Map(); // character -> number of frames
  for (const l of lines) {
    if (!prompts.has(l.n)) continue;
    for (const id of new Set(claude.sceneCharacters(prompts.get(l.n).scene).map((k) => k.split(".")[0]))) inFrames.set(id, (inFrames.get(id) || 0) + 1);
  }
  const wanted = new Set();
  for (const l of todo) for (const k of claude.sceneCharacters(prompts.get(l.n).scene)) if (states.has(k) && inFrames.get(states.get(k).char) >= 2) wanted.add(k);
  if (!wanted.size) return new Map();

  await fsp.mkdir(path.join(dir, FILES.sheetDir), { recursive: true });
  const listFile = path.join(dir, FILES.sheetDir, FILES.sheetList);
  const saved = (await readJson(listFile).catch(() => null)) || {};
  const ok = (k) => saved[k] && saved[k].look === lookOf(k) && saved[k].url === keys.flowUrl && fileOk(sheetFile(dir, k), images.isJpegOrPng);
  const options = { url: keys.flowUrl, signal, log };
  const known = new Set(await flow.prepareSamples(keys.flowUrl, [...states.keys()].filter(ok).map((k) => saved[k].id), options));
  const ready = new Map();
  for (const k of states.keys()) if (ok(k) && known.has(saved[k].id)) ready.set(k, saved[k].id);

  const draw = async (k, base) => {
    try {
      const made = await flow.generateImage(claude.sheetPrompt(states.get(k).template, { sameFace: Boolean(base), style }), {
        ...options,
        format: "horizontal",
        model: keys.flowModel,
        refs: base ? [base] : [],
        withId: true
      });
      if (!images.isJpegOrPng(made.picture)) throw new Error("отримано пошкоджену картинку");
      await writeAtomic(sheetFile(dir, k), made.picture);
      saved[k] = { id: made.id, look: lookOf(k), url: keys.flowUrl, name: states.get(k).name, label: states.get(k).label };
      await writeAtomic(listFile, `${JSON.stringify(saved, null, 2)}\n`);
      ready.set(k, made.id);
    } catch (error) {
      if (error.fatal || (signal && signal.aborted)) throw error;
      log(`Лист персонажа «${states.get(k).name}» не вийшов (${error.message}) — у кадрах буде лише його опис.`);
    }
  };
  const missing = [...wanted].filter((k) => !ready.has(k));
  if (missing.length) {
    log(`Листи персонажів: малюю ${missing.length} (${missing.map((k) => `${states.get(k).name}, ${states.get(k).label}`).join("; ")}).`);
    // One look of each character first; the other looks (age, clothes) then take the face from it.
    const faceOf = (k) => [...ready.keys()].find((r) => states.get(r).char === states.get(k).char);
    const first = [], later = [];
    for (const k of missing) (faceOf(k) || first.some((f) => states.get(f).char === states.get(k).char) ? later : first).push(k);
    const together = keys.flowTabs * keys.flowPerTab;
    await runPool(first, together, (k) => draw(k), signal);
    if (later.length) {
      await flow.prepareSamples(keys.flowUrl, [...new Set(later.map(faceOf).filter(Boolean).map((k) => ready.get(k)))], options);
      await runPool(later, together, (k) => draw(k, faceOf(k) && ready.get(faceOf(k))), signal);
    }
  }
  const usable = new Set(await flow.prepareSamples(keys.flowUrl, [...wanted].filter((k) => ready.has(k)).map((k) => ready.get(k)), options));
  const result = new Map();
  for (const k of wanted) if (usable.has(ready.get(k))) result.set(k, { id: ready.get(k), state: states.get(k) });
  log(`Листи персонажів: готово ${result.size} з ${wanted.size} — вони йдуть зразком у кожен кадр. Папка «${FILES.sheetDir}».`);
  return result;
}

// What the project's window shows: the sheets that are on disk.
async function listSheets(dir) {
  const saved = (await readJson(path.join(dir, FILES.sheetDir, FILES.sheetList)).catch(() => null)) || {};
  return Object.entries(saved)
    .filter(([k]) => fs.existsSync(sheetFile(dir, k)))
    .map(([key, s]) => ({ key, name: s.name, label: s.label }));
}

async function makeImages(dir, keys, settings, bible, lines, prompts, { signal, log, progress, note, patience }) {
  const imageDir = path.join(dir, FILES.imageDir);
  await fsp.mkdir(imageDir, { recursive: true });
  const todo = lines.filter((l) => prompts.has(l.n) && !imageOk(dir, l.n));
  const have = lines.filter((l) => imageOk(dir, l.n)).length;
  progress("image", have, lines.length);
  if (!todo.length) return log("Картинки: всі вже є.");
  const useFlow = keys.imageProvider === "flow";
  if (useFlow && !keys.flowUrl) throw withKind(new Error("Не вписане посилання на проєкт Google Flow (вкладка «Генератори картинок»)."), "access");
  if (!useFlow && (!keys.cfAccount || !keys.cfToken)) throw withKind(new Error("Не вписані ключі Cloudflare (вкладка «Генератори картинок»)."), "access");
  if (useFlow) flow.setTabs(keys.flowTabs, keys.flowPerTab, keys.flowGap);
  log(
    `Картинки${useFlow ? ` (Google Flow, модель: ${keys.flowModel || "як вибрано у Flow"}, вкладок: ${keys.flowTabs}, промтів на вкладку: ${keys.flowPerTab}, пауза між промтами: ${keys.flowGap} с)` : ""}: потрібно ${todo.length}, формат ${images.FORMATS[settings.format].label}.`
  );
  let sheets = new Map();
  if (useFlow && keys.flowSheets) {
    try {
      sheets = await patience.run(() => prepareSheets(dir, keys, settings, bible, lines, todo, prompts, signal, log));
    } catch (error) {
      if (error.fatal || (signal && signal.aborted)) throw error;
      log(`Листи персонажів: не вдалося підготувати (${error.message}) — кадри будуть лише за описом.`);
    }
  }
  const drawInFlow = async (line) => {
    const { prompt, scene } = prompts.get(line.n);
    const options = { url: keys.flowUrl, format: settings.format, model: keys.flowModel, signal, log };
    const samples = claude.sceneCharacters(scene).map((k) => sheets.get(k)).filter(Boolean).slice(0, 5);
    if (!samples.length) return flow.generateImage(prompt, options);
    try {
      return await flow.generateImage(prompt + claude.samplesNote(samples.map((s) => s.state)), { ...options, refs: samples.map((s) => s.id) });
    } catch (error) {
      // Only a sample that could not be attached: the frame is still made, from the description.
      if (error.fatal || (signal && signal.aborted) || !/зраз/i.test(error.message)) throw error;
      log(`Картинка ${line.n}: ${error.message} — роблю за описом, перевірте цей кадр.`);
      return flow.generateImage(prompt, options);
    }
  };
  let done = have;
  let failed = 0;
  // Google Flow: every tab has its own number of prompts in progress.
  const workers = useFlow ? keys.flowTabs * keys.flowPerTab : settings.concurrency;
  const blocker = await workThrough(todo, workers, {
    patience,
    signal,
    inRow: 6,
    make: async (line) => {
      const prompt = prompts.get(line.n).prompt;
      const buf = useFlow
        ? await drawInFlow(line)
        : await images.generateImage(prompt, { accountId: keys.cfAccount, apiToken: keys.cfToken, format: settings.format, signal });
      if (!images.isJpegOrPng(buf)) throw new Error("отримано пошкоджену картинку");
      await writeAtomic(imageFile(dir, line.n), buf);
      done += 1;
      progress("image", done, lines.length, { n: line.n });
    },
    failed: (line, error) => {
      failed += 1;
      log(`Картинка ${line.n}: ${error.message}`);
      note("error", `картинка ${line.n}`, error.message);
    }
  });
  log(`Картинки: готово ${done} з ${lines.length}${failed ? `, помилок ${failed}` : ""}.`);
  if (blocker) throw blocker;
}

// Decodes every picture that was not checked yet. A damaged or empty one is moved out of media\, so it is drawn anew.
// A picture that comes out empty twice is kept: maybe the scene really is a black screen.
async function checkPictures(dir, lines, { signal, log, progress, note }, emptyBefore) {
  const listFile = path.join(dir, FILES.checkedList);
  const known = (await readJson(listFile).catch(() => null)) || {};
  const mark = (n) => {
    const s = fs.statSync(imageFile(dir, n));
    return `${s.size} ${Math.round(s.mtimeMs)}`;
  };
  const have = lines.filter((l) => fs.existsSync(imageFile(dir, l.n)));
  const todo = have.filter((l) => known[l.n] !== mark(l.n));
  if (!todo.length) return [];
  const tools = montage.findFfmpeg();
  log(`Перевірка картинок: дивлюсь, чи цілі (${todo.length}).`);
  const bad = [];
  let done = 0;
  progress("check", 0, todo.length);
  await runPool(
    todo,
    4,
    async (line) => {
      const { n } = line;
      const seen = mark(n);
      const result = await pictures.inspect(tools && tools.ffmpeg, imageFile(dir, n));
      if (result === "broken" || (result === "blank" && !emptyBefore.has(n))) {
        if (result === "blank") emptyBefore.add(n);
        await fsp.mkdir(path.join(dir, FILES.brokenDir), { recursive: true });
        await fsp.rename(imageFile(dir, n), path.join(dir, FILES.brokenDir, `${n} — ${Date.now()}.jpg`));
        delete known[n];
        bad.push(n);
        note("error", `картинка ${n}`, result === "broken" ? "файл пошкоджений — перемалюю" : "порожня картинка одного кольору — перемалюю");
      } else known[n] = seen;
      done += 1;
      if (done % 10 === 0 || done === todo.length) progress("check", done, todo.length);
    },
    signal
  );
  await writeAtomic(listFile, `${JSON.stringify(known)}\n`);
  bad.sort((a, b) => a - b);
  log(bad.length ? `Перевірка картинок: пошкоджені або порожні — ${bad.join(", ")}. Перемалюю.` : "Перевірка картинок: усі цілі.");
  return bad;
}

// Listens to every mp3 that was not checked yet, up to its end. A damaged, silent or cut one is moved out of audio\,
// so the line is voiced anew. One that comes out the same twice is kept (maybe the voice really ends so), and the
// user is asked to listen to it; only a file that does not decode is never kept.
const SOUND_TROUBLE = { broken: "файл пошкоджений", silent: "у файлі тиша", cut: "голос обривається на слові", fast: "схоже, бракує частини тексту" };
async function checkSounds(dir, lines, rate, { signal, log, progress, note }, doubted) {
  const tools = montage.findFfmpeg();
  if (!tools) return [];
  const fileOf = (n) => path.join(dir, FILES.audioDir, `${n}.mp3`);
  const listFile = path.join(dir, FILES.checkedSounds);
  const known = (await readJson(listFile).catch(() => null)) || {};
  const mark = (n) => {
    const s = fs.statSync(fileOf(n));
    return `${s.size} ${Math.round(s.mtimeMs)}`;
  };
  const have = lines.filter((l) => fs.existsSync(fileOf(l.n)));
  const todo = have.filter((l) => !known[l.n] || known[l.n].mark !== mark(l.n));
  if (!todo.length) return [];
  log(`Перевірка озвучки: слухаю кожен mp3 до кінця (${todo.length}).`);
  const found = new Map(); // line -> what is wrong
  let done = 0;
  progress("check", 0, todo.length);
  await runPool(
    todo,
    4,
    async ({ n }) => {
      const seen = mark(n);
      const { problem, speech } = await sounds.inspect(tools.ffmpeg, fileOf(n));
      known[n] = { mark: seen, speech, rate };
      if (problem) found.set(n, problem);
      done += 1;
      if (done % 10 === 0 || done === todo.length) progress("check", done, todo.length);
    },
    signal
  );
  if (signal && signal.aborted) return [];
  const fresh = new Set(todo.map((l) => l.n));
  const whole = have.filter((l) => known[l.n] && !found.has(l.n)).map((l) => ({ n: l.n, chars: l.text.length, ...known[l.n] }));
  for (const n of sounds.tooFast(whole)) if (fresh.has(n)) found.set(n, "fast");

  const bad = [];
  for (const [n, problem] of [...found].sort((a, b) => a[0] - b[0])) {
    if (problem !== "broken" && doubted.has(n)) {
      log(`Озвучка ${n}: ${SOUND_TROUBLE[problem]} і після повтору — лишаю, послухайте цей рядок.`);
      note("error", `озвучка ${n}`, `${SOUND_TROUBLE[problem]} і після повтору — послухайте цей рядок`);
      continue;
    }
    doubted.add(n);
    await fsp.mkdir(path.join(dir, FILES.brokenSounds), { recursive: true });
    await fsp.rename(fileOf(n), path.join(dir, FILES.brokenSounds, `${n} — ${Date.now()}.mp3`));
    delete known[n];
    bad.push(n);
    note("error", `озвучка ${n}`, `${SOUND_TROUBLE[problem]} — переозвучу`);
  }
  await writeAtomic(listFile, `${JSON.stringify(known)}\n`);
  log(bad.length ? `Перевірка озвучки: ${bad.map((n) => `${n} (${SOUND_TROUBLE[found.get(n)]})`).join(", ")}. Переозвучу.` : "Перевірка озвучки: усі файли дочитані до кінця.");
  return bad;
}

const PROMPT_PAUSE = [0.5, 2]; // minutes before the missing prompts are asked for again
const ROUNDS = 5; // how many times the missing things are made again at most
const ROUND_PAUSE = [0, 0.5, 2, 5]; // minutes before a round

// note(kind, what, text) writes to the lasting record, onPause(stage, pause | null) tells the window about a pause,
// control.resume() ends a pause at once.
async function runProject({ dir, name, scriptText, settings, keys, montageAssets, signal, log, progress, note = () => {}, onPause = () => {}, control = {} }) {
  await fsp.mkdir(dir, { recursive: true });
  const started = Date.now();
  // Voice and pictures wait each on their own: a limit on pictures does not hold up the voice.
  const patient = (stage) =>
    new Patience({
      signal,
      log,
      onPause: (pause) => {
        if (pause) note("pause", stage, pause.reason);
        onPause(stage, pause);
      }
    });
  const waits = { text: patient("текст"), image: patient("картинки"), audio: patient("озвучка") };
  control.resume = () => Object.values(waits).forEach((p) => p.resume());

  const lines = await prepareLines(dir, settings, scriptText, log);
  progress("lines", lines.length, lines.length);

  const bible = await prepareBible(dir, keys, claude.styleId(settings.style), scriptText, signal, log, waits.text);
  progress("bible", 1, 1);

  // The gate: pictures and voice do not begin until every line has its prompt.
  let prompts;
  for (let attempt = 0; ; attempt += 1) {
    prompts = await preparePrompts(dir, keys, bible, lines, signal, log, waits.text);
    progress("prompts", prompts.size, lines.length);
    const missing = lines.filter((l) => !prompts.has(l.n)).map((l) => l.n);
    if (!missing.length) break;
    if (attempt >= PROMPT_PAUSE.length) {
      throw new Error(`Немає промтів для рядків ${missing.join(", ")}, тому картинки й озвучку не починаю. Натисніть «Старт» ще раз — допишу тільки їх.`);
    }
    log(`Бракує промтів для рядків ${missing.join(", ")}. Картинки не починаю, питаю ще раз.`);
    await waits.text.sleep(PROMPT_PAUSE[attempt] * times.minute);
    if (signal && signal.aborted) throw new Error("Зупинено.");
  }

  const gaps = () => ({
    image: lines.filter((l) => !imageOk(dir, l.n)).map((l) => l.n),
    audio: settings.withAudio ? lines.filter((l) => !audioOk(dir, l.n)).map((l) => l.n) : []
  });
  const size = (g) => g.image.length + g.audio.length;
  const emptyBefore = new Set();
  const doubted = new Set();
  const wanted = { image: new Set(), audio: new Set() }; // what the first pass did not make, for the summary
  let last = Infinity;
  let idle = 0;

  for (let round = 0; ; round += 1) {
    // Voice and pictures are independent: run them at the same time.
    const tools = { signal, log, progress, note };
    const jobs = [makeImages(dir, keys, settings, bible, lines, prompts, { ...tools, patience: waits.image })];
    if (settings.withAudio) jobs.push(makeAudio(dir, settings, lines, { ...tools, patience: waits.audio }));
    const results = await Promise.allSettled(jobs);
    if (signal && signal.aborted) throw new Error("Зупинено.");
    const errors = results.filter((r) => r.status === "rejected").map((r) => r.reason);
    const blocker = errors.find((e) => needsPerson(e) || (e && e.kind === "limit"));
    if (blocker) throw blocker;
    for (const e of errors) {
      log(`Помилка: ${e && e.message}`);
      note("error", "картинки й озвучка", e && e.message);
    }

    // The automatic check after the last picture: whatever is missing, damaged or empty is made again.
    await checkPictures(dir, lines, tools, emptyBefore);
    if (settings.withAudio) await checkSounds(dir, lines, settings.rate, tools, doubted);
    if (signal && signal.aborted) throw new Error("Зупинено.");
    const missing = gaps();
    for (const k of ["image", "audio"]) for (const n of missing[k]) wanted[k].add(n);
    if (!size(missing)) break;
    idle = size(missing) < last ? 0 : idle + 1;
    last = size(missing);
    if (round >= ROUNDS || idle >= 2) {
      log("Автоперевірка: решту домалювати не вдалося.");
      break;
    }
    const parts = [["картинок", missing.image], ["озвучок", missing.audio]].filter(([, l]) => l.length);
    log(`Автоперевірка ${round + 1}: бракує ${parts.map(([label, l]) => `${label} — ${l.length} (${l.slice(0, 30).join(", ")}${l.length > 30 ? "…" : ""})`).join("; ")}. Домальовую.`);
    await waits.image.sleep(ROUND_PAUSE[Math.min(round, ROUND_PAUSE.length - 1)] * times.minute);
    if (signal && signal.aborted) throw new Error("Зупинено.");
  }
  const left = gaps();
  for (const [k, label] of [["image", "картинки"], ["audio", "озвучка"]]) {
    const fixed = [...wanted[k]].filter((n) => !left[k].includes(n)).sort((a, b) => a - b);
    if (fixed.length) note("fixed", label, `дороблено автоматично: ${fixed.join(", ")}`);
    if (left[k].length) note("error", label, `не вдалося зробити: ${left[k].join(", ")}`);
  }

  log("Перевірка: звіряю рядки, промти, mp3 і картинки...");
  const result = await verifyProject(dir, { withAudio: settings.withAudio });
  await writeAtomic(path.join(dir, FILES.report), reportText(result, name));
  const seconds = Math.round((Date.now() - started) / 1000);
  log(
    result.ok
      ? `ПЕРЕВІРКА ПРОЙДЕНА ✓ Усі ${result.total} рядків мають промт${settings.withAudio ? ", mp3" : ""} і картинку з тим самим номером. (${seconds} с)`
      : `ПЕРЕВІРКА: є проблеми ✗ ${result.problems.join(" | ")}`
  );

  // Montage: only when every line has its mp3 and picture — the montage pairs files by position.
  if (settings.withVideo) {
    if (!settings.withAudio) log("Відео: пропускаю — для монтажу потрібна озвучка (галочка «Робити озвучку»).");
    else if (!result.ok) log("Відео: пропускаю — спершу мають зійтися всі рядки, mp3 і картинки. Натисніть «Старт» ще раз, щоб догенерувати.");
    else {
      await montage.makeVideo(dir, lines, {
        python: tts.pythonPath(),
        assetsDir: montageAssets,
        subtitles: settings.subtitles,
        layout: settings.layout,
        format: settings.format,
        signal,
        log,
        progress
      });
      result.video = true;
    }
  }
  return result;
}

module.exports = { fixedStyle, listSheets, sheetFile, FILES, runProject, verifyProject, reportText, readText, readJson, writeAtomic };
