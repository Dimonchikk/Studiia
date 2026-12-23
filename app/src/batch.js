"use strict";

// The engine behind the sections «Озвучка» and «Картинки»: a list of texts, each gives numbered files in its folder.
// What the files are is told by `spec` (batch-voice.js, batch-images.js); everything else is the same for both:
// the list on disk, the queue, pauses, repeats, going on from the place where the work stopped.
//
// done[stem] remembers what a file was made from. Change one line, and «Старт» makes only that line again.

const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { Patience, needsPerson } = require("./patience");

const ROUNDS = 3; // the first pass and two more for what failed
const IN_ROW = 4; // so many failures one after another: something general, a pause may help

const fingerprint = (...parts) => crypto.createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
const safeFile = (name) =>
  String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .trim() || "Без назви";
// "Старий маяк стояв на самому краю світу, де…" -> "Старий маяк стояв на самому"
function nameFrom(text) {
  const first = String(text || "").split("\n").map((l) => l.replace(/^\s*\d{1,5}\s*[.):\]-]\s*/, "").trim()).find(Boolean) || "";
  let name = "";
  for (const word of first.split(/\s+/).slice(0, 5)) {
    if (name && name.length + word.length > 36) break;
    name += `${name ? " " : ""}${word}`;
    if (/[.!?…]["»”]?$/.test(word)) break;
  }
  name = name.replace(/[^\p{L}\p{N})]+$/u, "").replace(/^[^\p{L}\p{N}(]+/u, "").slice(0, 40);
  return name ? safeFile(name) : "";
}
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function writeAtomic(target, data) {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomUUID()}.tmp`);
  try {
    await fsp.writeFile(temp, data);
    await fsp.rename(temp, target);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

class Batch {
  // home: a function, tells the folder in which new texts get folders of their own.
  constructor({ kind, file, home, spec, broadcast, trouble, journal }) {
    Object.assign(this, { kind, file, home, spec, broadcast, trouble, journal });
    Object.assign(this, { items: [], queue: [], running: false, current: "", halted: "", pause: null, making: new Set(), closing: false });
    this.controller = null;
    this.patience = null;
    this.saveTimer = null;
  }

  // ---------- on disk ----------

  load() {
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch (error) {
      // A damaged list is put aside, never written over.
      if (error.code !== "ENOENT") {
        try {
          fs.renameSync(this.file, `${this.file}.пошкоджено-${Date.now()}`);
        } catch {}
      }
    }
    this.items = (Array.isArray(saved.items) ? saved.items : [])
      .filter((i) => i && i.id && i.outDir)
      .map((i) => ({ ...i, text: String(i.text || ""), settings: this.spec.clean(i.settings), done: i.done || {}, errors: i.errors || {} }));
    this.queue = (Array.isArray(saved.queue) ? saved.queue : []).filter((q) => q && this.find(q.id));
    this.rehome();
    if (this.queue.length) this.halted = "Програму було закрито, коли робота ще йшла.";
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const queue = [...(this.running && this.active ? [this.active] : []), ...this.queue];
    const temp = `${this.file}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ items: this.items, queue }, null, 1), "utf8");
      fs.renameSync(temp, this.file);
    } catch (error) {
      this.journal(`Не вдалося зберегти список (${this.spec.title}): ${error.message}`);
    }
  }

  saveSoon() {
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.save(), 1000);
  }

  // ---------- items ----------

  find(id) {
    return this.items.find((i) => i.id === id);
  }

  need(id) {
    const item = this.find(id);
    if (!item) throw new Error("Цього запису вже немає в списку.");
    return item;
  }

  // Files of the item's folder: "12" -> "12.mp3".
  async filesOf(item) {
    const files = new Map();
    let names = [];
    try {
      names = await fsp.readdir(item.outDir);
    } catch {}
    for (const name of names) {
      const ext = path.extname(name).toLowerCase();
      if (this.spec.exts.includes(ext)) files.set(name.slice(0, -ext.length).toLowerCase(), name);
    }
    return files;
  }

  statusOf(item, row, files) {
    if (this.current === item.id && this.making.has(row.stem)) return "making";
    if (!files.has(row.stem.toLowerCase())) return item.errors[row.stem] ? "error" : "todo";
    const made = item.done[row.stem];
    if (!made) return "foreign"; // somebody else's file with this number
    return made === row.hash ? "ready" : "changed";
  }

  async view(item, withRows) {
    const { rows, problems } = this.spec.rows(item);
    const files = await this.filesOf(item);
    const list = rows.map((r) => ({ ...r, status: this.statusOf(item, r, files), error: item.errors[r.stem] || "" }));
    const count = (...kinds) => list.filter((r) => kinds.includes(r.status)).length;
    const left = count("todo", "error", "changed", "making") + (this.spec.keepForeign ? 0 : count("foreign"));
    const out = {
      id: item.id,
      name: item.name,
      created: item.created || "",
      total: list.length,
      ready: list.length - left,
      left,
      errors: count("error"),
      changed: count("changed"),
      foreign: count("foreign"),
      problems,
      ...this.spec.info(item, list, left)
    };
    if (withRows) {
      Object.assign(out, { text: item.text, settings: item.settings, outDir: item.outDir, rows: list.map(({ hash, ...r }) => r) });
    }
    return out;
  }

  async list() {
    return { items: await Promise.all(this.items.map((i) => this.view(i, false))), run: this.publicRun() };
  }

  publicRun() {
    return { running: this.running, id: this.current, queue: this.queue.map((q) => q.id), halted: this.halted, pause: this.pause };
  }

  tell() {
    this.broadcast({ type: "batch", kind: this.kind, run: this.publicRun() });
  }

  // A folder nobody uses yet.
  freeFolder(name, itself) {
    const base = path.join(this.home(), safeFile(name));
    for (let i = 1; ; i += 1) {
      const dir = i === 1 ? base : `${base} ${i}`;
      const taken = this.items.some((other) => other !== itself && samePath(other.outDir, dir));
      let empty = true;
      try {
        empty = !fs.readdirSync(dir).length;
      } catch {}
      if ((!taken && empty) || i > 500) return dir;
    }
  }

  // The common folder was changed: texts with nothing made yet move there, all the others stay where their files are.
  rehome() {
    for (const item of this.items) {
      if (!item.autoDir || Object.keys(item.done).length || this.current === item.id) continue;
      let empty = true;
      try {
        empty = !fs.readdirSync(item.outDir).length;
      } catch {}
      if (empty && !samePath(path.dirname(item.outDir), this.home())) item.outDir = this.freeFolder(item.name, item);
    }
    this.saveSoon();
  }

  freeName(name) {
    const base = safeFile(name);
    const taken = new Set(this.items.map((i) => i.name.toLowerCase()));
    for (let i = 1; ; i += 1) {
      const title = i === 1 ? base : `${base} ${i}`;
      if (!taken.has(title.toLowerCase())) return title;
    }
  }

  // auto: the name is not the user's own yet, it follows the first words of the text.
  add({ name, text = "", sourcePath = "", settings, outDir, auto = false }) {
    const body = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const title = this.freeName((auto && nameFrom(body)) || String(name || "Без назви").replace(/\.txt$/i, ""));
    const item = {
      id: crypto.randomUUID(),
      name: title,
      text: body,
      sourcePath: String(sourcePath || ""),
      settings: this.spec.fresh(this.spec.clean(settings), body),
      outDir: "",
      autoDir: !outDir,
      autoName: auto === true,
      done: {},
      errors: {},
      created: new Date().toISOString()
    };
    item.outDir = outDir && path.isAbsolute(outDir) ? path.resolve(outDir) : this.freeFolder(title, item);
    this.items.unshift(item);
    this.save();
    return item;
  }

  update(id, { name, text, settings, outDir }) {
    const item = this.need(id);
    if (this.running && this.current === id) throw new Error("Зараз саме це робиться. Щоб змінити, натисніть «Стоп».");
    if (typeof text === "string") item.text = text.replace(/\r\n?/g, "\n");
    if (settings) item.settings = this.spec.clean({ ...item.settings, ...settings });
    item.settings = this.spec.follow(item.settings, item.text);
    const untouched = !Object.keys(item.done).length;
    if (typeof name === "string" && name.trim() && safeFile(name) !== item.name) item.autoName = false;
    else if (item.autoName && untouched) name = nameFrom(item.text) || name;
    if (typeof name === "string" && name.trim() && safeFile(name) !== item.name) {
      const old = item.name;
      item.name = "";
      item.name = this.freeName(name) || old;
      if (item.autoDir && untouched) item.outDir = this.freeFolder(item.name, item);
    }
    if (typeof outDir === "string" && outDir.trim() && outDir.trim() !== item.outDir) {
      if (!path.isAbsolute(outDir.trim())) throw new Error("Вкажіть повний шлях до папки, наприклад D:\\Озвучка\\Серія 1.");
      item.outDir = path.resolve(outDir.trim());
      item.autoDir = false;
    }
    this.saveSoon();
    return item;
  }

  // Only the list forgets it: the files stay where they are.
  remove(id) {
    this.need(id);
    if (this.running && this.current === id) throw new Error("Зараз саме це робиться. Спершу натисніть «Стоп».");
    this.items = this.items.filter((i) => i.id !== id);
    this.queue = this.queue.filter((q) => q.id !== id);
    if (!this.queue.length) this.halted = "";
    this.save();
    this.tell();
  }

  // The file of one row, for the window. The name comes from the folder itself, so no path can be smuggled in.
  async fileOf(id, stem) {
    const item = this.need(id);
    const name = (await this.filesOf(item)).get(String(stem).toLowerCase());
    return name ? path.join(item.outDir, name) : "";
  }

  // ---------- the queue ----------

  // Two texts with the same numbers in one folder would write over each other.
  clash(item, rows) {
    const mine = new Set(rows.map((r) => r.stem.toLowerCase()));
    return this.items.find((o) => o !== item && samePath(o.outDir, item.outDir) && this.spec.rows(o).rows.some((r) => mine.has(r.stem.toLowerCase())));
  }

  // only: the stems to make again; without it everything that is not ready.
  async start(ids, { overwrite = false, only = null } = {}) {
    const ready = [];
    let foreign = 0;
    for (const id of ids) {
      const item = this.need(id);
      const { rows, problems } = this.spec.rows(item);
      const fail = (text) => new Error(ids.length > 1 ? `«${item.name}»: ${text}` : text);
      if (problems.length) throw fail(problems[0]);
      if (!rows.length) throw fail(this.spec.emptyText);
      const other = this.clash(item, rows);
      if (other) throw fail(`у цю саму папку пише «${other.name}», і номери файлів збігаються. Виберіть іншу папку${this.spec.clashHint || ""}.`);
      if (!only && !this.spec.keepForeign) foreign += (await this.view(item, false)).foreign;
      if (this.queue.some((q) => q.id === id) || (this.running && this.current === id)) continue;
      ready.push({ id, ...(only ? { only } : {}) });
    }
    await this.spec.ready();
    if (foreign && !overwrite) return { foreign };
    if (this.running) this.queue.push(...ready);
    else this.queue.unshift(...ready);
    this.save();
    if (this.running) this.tell();
    else if (this.queue.length) this.work().catch((error) => this.journal(`${this.spec.title}: ${error.message}`));
    return { ok: true };
  }

  dequeue(id) {
    this.queue = this.queue.filter((q) => q.id !== id);
    if (!this.queue.length) this.halted = "";
    this.save();
    this.tell();
  }

  resume() {
    if (this.running) {
      if (this.patience) this.patience.resume();
    } else if (this.queue.length) this.work().catch((error) => this.journal(`${this.spec.title}: ${error.message}`));
  }

  stop() {
    this.queue = [];
    this.halted = "";
    if (this.controller) this.controller.abort();
    if (!this.running) {
      this.save();
      this.tell();
    }
  }

  // The program is being closed: the queue stays on disk with the current text in it.
  close() {
    if (this.running) this.closing = true;
    if (this.controller) this.controller.abort();
    this.save();
  }

  async work() {
    if (this.running) return;
    Object.assign(this, { running: true, halted: "" });
    while (this.queue.length && !this.closing) {
      const entry = this.queue.shift();
      const item = this.find(entry.id);
      if (!item) continue;
      const controller = new AbortController();
      Object.assign(this, { active: entry, current: item.id, controller, pause: null });
      this.making.clear();
      this.save();
      this.tell();
      this.journal(`${this.spec.title}: старт «${item.name}».`);
      try {
        await this.spec.ready(); // the keys may have been changed while the queue stood still
        const left = await this.make(item, entry.only, controller.signal);
        if (controller.signal.aborted) this.journal(`${this.spec.title}: зупинено «${item.name}».`);
        else if (left) this.trouble("error", item.name, this.spec.what, `Не вийшло файлів: ${left}. Натисніть «Старт» ще раз — зробляться тільки вони.`);
        else this.trouble("done", item.name, this.spec.what, "усе готово");
      } catch (error) {
        const halt = !controller.signal.aborted && (needsPerson(error) || error.kind === "limit" || error.kind === "wait");
        if (halt) {
          this.queue.unshift(entry);
          this.halted = error.message;
          this.trouble("stop", item.name, this.spec.what, error.message);
        } else if (!controller.signal.aborted) this.trouble("error", item.name, this.spec.what, error.message);
      }
      this.making.clear();
      this.pause = null;
      if (this.halted) break;
    }
    if (this.closing) return;
    Object.assign(this, { running: false, current: "", active: null, controller: null, patience: null });
    this.save();
    this.tell();
  }

  // Resolves with the number of files that did not come out.
  async make(item, only, signal) {
    const { rows } = this.spec.rows(item);
    const files = await this.filesOf(item);
    const wanted = only ? new Set(only) : null;
    let todo = rows.filter((r) => {
      if (wanted) return wanted.has(r.stem);
      const status = this.statusOf(item, r, files);
      return status !== "ready" && !(status === "foreign" && this.spec.keepForeign);
    });
    await fsp.mkdir(item.outDir, { recursive: true });
    const patience = new Patience({
      signal,
      log: (text) => this.journal(`${this.spec.title}: ${text}`),
      onPause: (pause) => {
        this.pause = pause;
        if (pause) this.trouble("pause", item.name, this.spec.what, pause.reason);
        this.tell();
      }
    });
    this.patience = patience;
    const report = (row, status, error = "") => this.broadcast({ type: "batchRow", kind: this.kind, id: item.id, stem: row.stem, status, error });
    const stopped = new Promise((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true }));

    const refused = [];
    for (let round = 1; round <= ROUNDS && todo.length && !signal.aborted; round += 1) {
      const failed = [];
      let next = 0;
      let inRow = 0;
      let fatal = null;
      const worker = async () => {
        while (next < todo.length && !signal.aborted && !fatal) {
          const row = todo[next];
          next += 1;
          this.making.add(row.stem);
          report(row, "making");
          try {
            const data = await Promise.race([patience.run(() => this.spec.make(row, item, signal)), stopped]);
            if (!data) return; // stopped
            const old = await this.fileOf(item.id, row.stem);
            if (old && this.spec.keepOld) await this.putAside(item, old);
            await writeAtomic(path.join(item.outDir, `${row.stem}${this.spec.extOf(data)}`), data);
            item.done[row.stem] = row.hash;
            delete item.errors[row.stem];
            inRow = 0;
            this.making.delete(row.stem);
            this.saveSoon();
            report(row, "ready");
          } catch (error) {
            this.making.delete(row.stem);
            if (signal.aborted) return;
            if (needsPerson(error) || error.kind === "limit" || error.kind === "wait" || ["ENOSPC", "EACCES", "EPERM", "EROFS"].includes(error.code)) {
              if (["ENOSPC", "EACCES", "EPERM", "EROFS"].includes(error.code)) {
                error.message = error.code === "ENOSPC" ? "На диску закінчилось місце." : `Не вдається писати в папку ${item.outDir}. Можливо, файл відкритий або папка захищена.`;
                error.kind = "access";
              }
              fatal = error;
              return;
            }
            item.errors[row.stem] = String(error.message || error).slice(0, 300);
            this.saveSoon();
            report(row, "error", item.errors[row.stem]);
            const hopeless = error.final || error.kind === "content"; // this very line is refused, repeating is no use
            (hopeless ? refused : failed).push(row);
            if (hopeless) continue;
            inRow += 1;
            if (inRow === IN_ROW && next < todo.length) patience.hold(error);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(this.spec.workers(item), todo.length) }, worker));
      if (fatal) throw fatal;
      if (signal.aborted) return 0;
      todo = failed;
      if (todo.length && round < ROUNDS) await patience.sleep(3000 * round);
    }
    todo = [...refused, ...todo];
    for (const row of todo) this.trouble("error", item.name, `${this.spec.what} ${row.stem}`, item.errors[row.stem] || "");
    return todo.length;
  }

  async putAside(item, file) {
    const dir = path.join(item.outDir, "попередні");
    await fsp.mkdir(dir, { recursive: true });
    const ext = path.extname(file);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
    await fsp.rename(file, path.join(dir, `${path.basename(file, ext)} ${stamp}${ext}`));
  }
}

module.exports = { Batch, fingerprint, safeFile, nameFrom };
