"use strict";

// The section «Озвучка»: a text gives one mp3 per line. Took over from the separate program Озвучка.exe:
// the same way of cutting a text into lines, the same file names, favourite voices.

const { fingerprint, safeFile } = require("./batch");
const { splitScript, plainLines } = require("./split-script");
const tts = require("./tts");

const CHARS_PER_SECOND = 16; // how fast the voices read, for the estimate of the length

// helpers: cleanVoice(voice), voiceFor(language), detectLanguage(text), voiceLanguage(voice), languageName(code)
module.exports = function voiceSpec(helpers) {
  const num = (v, min, max, d) => (v !== "" && v !== null && Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : d);

  const clean = (input) => {
    const s = input || {};
    return {
      voice: helpers.cleanVoice(s.voice),
      voiceAuto: s.voiceAuto !== false,
      rate: num(s.rate, -50, 100, 0),
      volume: num(s.volume, -50, 50, 0),
      split: s.split === "auto" ? "auto" : "asis",
      max: num(s.max, 40, 600, 180),
      min: num(s.min, 0, 600, 150),
      prefix: s.prefix === true
    };
  };

  // Long paragraphs instead of lines: the text has not been cut yet.
  const looksUncut = (text, max) => {
    const lines = plainLines(text);
    return lines.filter((l) => l.length > max * 1.3).length >= Math.max(1, Math.floor(lines.length / 5));
  };

  const follow = (settings, text) => {
    const language = helpers.detectLanguage(text);
    if (!settings.voiceAuto || !language || helpers.voiceLanguage(settings.voice) === language) return settings;
    return { ...settings, voice: helpers.voiceFor(language) };
  };

  return {
    title: "Озвучка",
    what: "озвучка",
    folder: "озвучка",
    exts: [".mp3"],
    keepForeign: false, // an mp3 made from who knows what must not pass for this line
    keepOld: false,
    emptyText: "Вставте текст, який треба озвучити.",
    clashHint: " або ввімкніть «Назва у файлах»",
    clean,
    follow,
    fresh: (settings, text) => follow({ ...settings, split: looksUncut(text, settings.max) ? "auto" : settings.split }, text),
    rows(item) {
      const s = item.settings;
      const lines = s.split === "auto" ? splitScript(item.text, s.max, s.min) : plainLines(item.text);
      const prefix = s.prefix ? `${safeFile(item.name)}_` : "";
      return {
        problems: [],
        rows: lines.map((text, i) => ({ n: i + 1, stem: `${prefix}${i + 1}`, text, hash: fingerprint(text, s.voice, s.rate, s.volume) }))
      };
    },
    info(item, rows) {
      const chars = rows.reduce((n, r) => n + r.text.length, 0);
      const code = helpers.detectLanguage(item.text);
      return {
        chars,
        seconds: Math.round(chars / CHARS_PER_SECOND / (1 + item.settings.rate / 100)),
        long: rows.filter((r) => r.text.length > item.settings.max * 1.3).length,
        language: code ? { code, name: helpers.languageName(code) } : null,
        voice: item.settings.voice
      };
    },
    ready: async () => {},
    workers: () => 3,
    async make(row, item) {
      const { voice, rate, volume } = item.settings;
      try {
        return await tts.synthesize(row.text, { voice, rate, volume });
      } catch (error) {
        if (/NoAudioReceived/i.test(error.message)) {
          error.message = "Голос нічого не прочитав: у рядку немає слів або вони іншою мовою.";
          error.final = true;
        }
        throw error;
      }
    },
    extOf: () => ".mp3"
  };
};
