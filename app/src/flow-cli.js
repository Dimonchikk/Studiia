"use strict";

// Google Flow on its own, without the rest of Студія:
//   node src\flow-cli.js <промти.txt> [папка] [--format horizontal|vertical|square] [--url <посилання на проєкт Flow>]
// Each line of the file is one picture. "27 a castle at dawn" gives 27.jpg; a line without a number gets the
// next number after the previous line. Pictures that are already in the folder are skipped, so running it
// again only makes what is missing. Uses the same browser profile as Студія (sign in there once).

const fs = require("fs");
const path = require("path");
const os = require("os");

if (!process.env.STUDIO_DATA_DIR) process.env.STUDIO_DATA_DIR = path.join(os.homedir(), "Documents", "Студія");
const flow = require("./flow");
const flowBrowser = require("./flow-browser");

function readEnvValue(name) {
  try {
    const text = fs.readFileSync(path.join(process.env.STUDIO_DATA_DIR, ".env"), "utf8");
    const m = new RegExp(`^\\s*${name}\\s*=(.*)$`, "m").exec(text);
    return m ? m[1].trim().replace(/^(['"])(.*)\1$/, "$2") : "";
  } catch {
    return "";
  }
}

function parseArgs(argv) {
  const out = {
    file: "",
    dir: "",
    format: "horizontal",
    url: "",
    tabs: Number(readEnvValue("FLOW_TABS")) || 4,
    perTab: Number(readEnvValue("FLOW_PER_TAB")) || 1,
    model: readEnvValue("FLOW_MODEL"),
    gap: readEnvValue("FLOW_GAP_SEC") !== "" && Number.isFinite(Number(readEnvValue("FLOW_GAP_SEC"))) ? Number(readEnvValue("FLOW_GAP_SEC")) : 7
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--format") out.format = argv[(i += 1)];
    else if (argv[i] === "--tabs") out.tabs = Number(argv[(i += 1)]) || 1;
    else if (argv[i] === "--per-tab") out.perTab = Number(argv[(i += 1)]) || 1;
    else if (argv[i] === "--gap") out.gap = Math.max(0, Number(argv[(i += 1)]) || 0);
    else if (argv[i] === "--model") out.model = argv[(i += 1)];
    else if (argv[i] === "--url") out.url = argv[(i += 1)];
    else rest.push(argv[i]);
  }
  [out.file, out.dir] = rest;
  return out;
}

function parsePrompts(text) {
  const items = [];
  let n = 0;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d{1,5})[.)\s:-]+\s*(.+)$/.exec(line);
    if (m) {
      n = Number(m[1]);
      items.push({ n, prompt: m[2].trim() });
    } else {
      n += 1;
      items.push({ n, prompt: line });
    }
  }
  const seen = new Set();
  for (const it of items) {
    if (seen.has(it.n)) throw new Error(`Номер ${it.n} повторюється у файлі промтів.`);
    seen.add(it.n);
  }
  return items;
}

const isPicture = (file) => {
  try {
    const b = fs.readFileSync(file);
    return b.length > 1000 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50));
  } catch {
    return false;
  }
};

const log = (line) => console.log(`${new Date().toLocaleTimeString("uk-UA")}  ${line}`);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.log("Перетягніть на «Flow — картинки з промтів.cmd» файл .txt з промтами (один промт у рядку).");
    process.exitCode = 1;
    return;
  }
  const file = path.resolve(args.file);
  const dir = path.resolve(args.dir || path.join(path.dirname(file), `${path.basename(file, path.extname(file))} — картинки`));
  const url = flow.normalizeUrl(args.url || readEnvValue("FLOW_PROJECT_URL"));
  if (!url) throw new Error("Немає посилання на проєкт Google Flow. Впишіть його в Студії (вкладка «Генератори картинок») або додайте --url <посилання>.");
  if (!flow.FORMAT_ASPECT[args.format]) throw new Error("Формат має бути horizontal, vertical або square.");

  const items = parsePrompts(fs.readFileSync(file, "utf8"));
  fs.mkdirSync(dir, { recursive: true });
  const todo = items.filter((it) => !isPicture(path.join(dir, `${it.n}.jpg`)));
  const tabCount = Math.max(1, Math.min(4, Math.round(args.tabs)));
  const perTab = Math.max(1, Math.min(4, Math.round(args.perTab)));
  const tabs = tabCount * perTab; // prompts in progress at the same time
  flow.setTabs(tabCount, perTab, args.gap);
  log(
    `Промтів: ${items.length}. Уже є: ${items.length - todo.length}. Робити: ${todo.length}. Формат: ${flow.FORMAT_ASPECT[args.format]}. Вкладок: ${tabCount}, промтів на вкладку: ${perTab}, пауза між промтами: ${args.gap} с. Модель: ${flow.cleanModel(args.model) || "як вибрано у Flow"}.`
  );
  log(`Папка: ${dir}`);
  if (todo.length) log(`Орієнтовно ${Math.ceil((todo.length * Math.max(args.gap, 25 / tabs)) / 60)} хв.`);

  let done = 0;
  let stop = false;
  const failed = [];
  const queue = [...todo];
  const worker = async () => {
    while (queue.length && !stop) {
      const it = queue.shift();
      const t = Date.now();
      try {
        const buf = await flow.generateImage(it.prompt, {
          url,
          format: args.format,
          model: args.model,
          log,
          onSubmit: (tabNo) => log(`→ ${it.n}: промт надіслано (вкладка ${tabNo})`)
        });
        if (!isPictureBuf(buf)) throw new Error("отримано пошкоджену картинку");
        const target = path.join(dir, `${it.n}.jpg`);
        fs.writeFileSync(`${target}.tmp`, buf);
        fs.renameSync(`${target}.tmp`, target);
        done += 1;
        log(`✓ ${it.n}.jpg (${Math.round((Date.now() - t) / 1000)} с) — ${done}/${todo.length}`);
      } catch (error) {
        failed.push(it.n);
        log(`✗ ${it.n}: ${error.message}`);
        if (error.fatal) stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(tabs, todo.length) }, worker));
  log(`Готово: ${done} з ${todo.length}.${failed.length ? ` Не вийшло: ${failed.join(", ")} — запустіть ще раз, щоб догенерувати.` : ""}`);
}

const isPictureBuf = (b) => Buffer.isBuffer(b) && b.length > 1000 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50));

main()
  .catch((error) => {
    log(`Помилка: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    flowBrowser.close();
    setTimeout(() => process.exit(), 200);
  });
