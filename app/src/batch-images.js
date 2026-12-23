"use strict";

// The section «Картинки»: one prompt per line gives one picture. Took over from FLUX_генератор:
// the same numbering (000.jpg, 001.jpg…), formats, cost estimate; pictures that already exist are not made again.

const { fingerprint } = require("./batch");
const images = require("./images");
const { plainLines } = require("./split-script");
const { withKind } = require("./patience");

// Prices of Cloudflare Workers AI as the old program counted them, dollars per picture.
const TILE = 0.0000528, STEP = 0.0001056, TILE_FLUX2 = 0.000287;
const FREE_A_DAY = 0.11; // 10 000 neurons at $0.011 per 1000

function priceOf(format) {
  const f = images.FORMATS[format];
  return /flux-2/.test(f.model) ? Math.ceil(f.width / 512) * Math.ceil(f.height / 512) * TILE_FLUX2 : TILE + 4 * STEP;
}

// "1. text", "1) text", "1 text", "1 - text" carry their own number; a line without one is numbered by its place.
// "001" and "0" are taken as they are, "1" is the first picture.
function parsePrompt(line, place) {
  const m = /^(\d{1,8})(?:\s*[.)\]:]\s*|\s*-\s+|\s+)(.+)$/.exec(line);
  if (!m || !m[2].trim()) return { index: place, prompt: line };
  const n = Number(m[1]);
  return { index: m[1].startsWith("0") ? n : n - 1, prompt: m[2].trim() };
}

// getKeys: resolves with { cfAccount, cfToken }.
module.exports = function imageSpec(getKeys) {
  let keys = null;
  return {
    title: "Картинки",
    what: "картинка",
    folder: "картинки",
    exts: [".jpg", ".jpeg", ".png"],
    keepForeign: true,
    keepOld: true, // a picture costs money and may be liked: the old one goes to «попередні»
    emptyText: "Впишіть промти: один рядок — одна картинка.",
    clean(input) {
      const s = input || {};
      const n = Number(s.concurrency);
      return {
        format: images.FORMATS[s.format] ? s.format : "horizontal",
        concurrency: Number.isFinite(n) && n >= 1 ? Math.min(20, Math.round(n)) : 4,
        numbers: s.numbers === "one" ? "one" : "zero"
      };
    },
    fresh: (settings) => settings,
    follow: (settings) => settings,
    rows(item) {
      const { format, numbers } = item.settings;
      const seen = new Set();
      const twice = new Set();
      const rows = plainLines(item.text).map((line, i) => {
        const { index, prompt } = parsePrompt(line, i);
        const stem = numbers === "one" ? String(index + 1) : String(index).padStart(3, "0");
        if (seen.has(stem)) twice.add(stem);
        seen.add(stem);
        return { n: i + 1, stem, text: prompt, hash: fingerprint(prompt, format) };
      });
      return { rows, problems: twice.size ? [`Повторюються номери промтів: ${[...twice].slice(0, 10).join(", ")}. Виправте нумерацію рядків.`] : [] };
    },
    info(item, rows, left) {
      const price = priceOf(item.settings.format);
      return { cost: left * price, free: Math.floor(FREE_A_DAY / price), format: item.settings.format, trimmed: rows.filter((r) => Array.from(r.text).length > 2048).length };
    },
    async ready() {
      keys = await getKeys();
      if (!keys.cfAccount || !keys.cfToken) throw withKind(new Error("Не вписані ключі Cloudflare. Відкрийте «Налаштування» → «Генератори картинок»."), "access");
    },
    workers: (item) => item.settings.concurrency,
    async make(row, item, signal) {
      return images.generateImage(row.text, { accountId: keys.cfAccount, apiToken: keys.cfToken, format: item.settings.format, signal });
    },
    extOf: (data) => (data[0] === 0x89 ? ".png" : ".jpg")
  };
};
module.exports.parsePrompt = parsePrompt;
module.exports.priceOf = priceOf;
module.exports.freeADay = (format) => Math.floor(FREE_A_DAY / priceOf(format));
