"use strict";

// The lasting record of what went wrong (and how it ended): Документи\Студія\журнал\помилки.txt.
// One line = one event, plain text, so the file can be read or sent to somebody as it is:
//   2026-12-18 03:12:44 | ПОМИЛКА | Назва проєкту | картинка 45 | текст
// Nothing is erased when the program restarts. Keys never get into it.

const fs = require("fs");
const path = require("path");

const KINDS = { error: "ПОМИЛКА", pause: "ПАУЗА", fixed: "ВИПРАВЛЕНО", stop: "СТОП", done: "ГОТОВО" };
const CODES = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v, k]));
const MAX_BYTES = 4 * 1024 * 1024;

const pad = (n) => String(n).padStart(2, "0");
const day = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = (d = new Date()) => `${day(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function open(dir) {
  const file = path.join(dir, "помилки.txt");
  const seenFile = path.join(dir, "переглянуто.txt");
  let secrets = [];

  const clean = (text) => {
    let t = String(text === undefined || text === null ? "" : text);
    for (const s of secrets) t = t.split(s).join("***");
    return t
      .replace(/\b(sk-ant-|sk-|wt_)[A-Za-z0-9_-]{6,}/g, "$1***")
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._-]{8,}/gi, "$1 ***")
      .replace(/\s*\|\s*/g, " / ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 600);
  };

  // The record must never be the reason why the work stops.
  const quietly = (work) => {
    try {
      return work();
    } catch {
      return undefined;
    }
  };

  function add(kind, project, what, text) {
    const at = stamp();
    const entry = { at, kind, project: clean(project), what: clean(what), text: clean(text) };
    quietly(() => {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
        const all = fs.readFileSync(file, "utf8");
        fs.writeFileSync(file, all.slice(all.indexOf("\n", all.length >> 1) + 1), "utf8"); // the newer half stays
      }
      fs.appendFileSync(file, `${[at, KINDS[kind] || KINDS.error, entry.project || "—", entry.what || "—", entry.text].join(" | ")}\n`, "utf8");
    });
    return entry;
  }

  // Everything the journal in the window shows, day by day.
  function journal(line) {
    quietly(() => {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `журнал ${day()}.txt`), `${clean(line)}\n`, "utf8");
    });
  }

  function list(limit = 1000) {
    const text = quietly(() => fs.readFileSync(file, "utf8")) || "";
    const seen = quietly(() => fs.readFileSync(seenFile, "utf8").trim()) || "";
    const entries = text
      .split("\n")
      .slice(-limit - 1)
      .map((line) => line.split(" | "))
      .filter((p) => p.length >= 5 && CODES[p[1]])
      .map(([at, kind, project, what, ...rest]) => ({ at, kind: CODES[kind], project, what, text: rest.join(" | "), fresh: at > seen }));
    return { entries, unseen: entries.filter((e) => e.fresh && (e.kind === "error" || e.kind === "stop")).length };
  }

  return {
    file,
    dir,
    add,
    journal,
    list,
    seen: () => quietly(() => (fs.mkdirSync(dir, { recursive: true }), fs.writeFileSync(seenFile, stamp(), "utf8"))),
    // Kept next to the new one under another name, never thrown away.
    clear: () => quietly(() => fs.existsSync(file) && fs.renameSync(file, path.join(dir, `помилки до ${stamp().replace(/:/g, "-")}.txt`))),
    hide: (values) => (secrets = values.filter((v) => String(v || "").length >= 8).map(String))
  };
}

module.exports = { open };
