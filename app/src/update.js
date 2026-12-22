"use strict";

// «Оновлення»: asks GitHub for the last published release, downloads its installer, checks the file and opens it.
// The installer replaces the program; keys and projects are in Documents and stay.

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { version } = require("../package.json");

const LATEST = "https://api.github.com/repos/Dimonchikk/Studiia/releases/latest";
const SETUP = "Studiia-setup.exe";
const headers = { "User-Agent": `Studiia/${version}` };

const parts = (v) => String(v).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

async function latest() {
  let res;
  try {
    res = await fetch(LATEST, { headers: { ...headers, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error("Немає зв'язку з GitHub. Перевірте інтернет.");
  }
  if (res.status === 404) return null; // nothing is published yet
  if (res.status === 403 || res.status === 429) throw new Error("GitHub просить зачекати. Спробуйте за годину.");
  if (!res.ok) throw new Error(`GitHub не відповів (HTTP ${res.status}). Спробуйте пізніше.`);
  const r = await res.json();
  const file = (name) => (r.assets || []).find((a) => a.name === name);
  return { version: String(r.tag_name || "").replace(/^v/, ""), page: r.html_url, setup: file(SETUP), sum: file(`${SETUP}.sha256`) };
}

async function check() {
  const r = await latest();
  const has = Boolean(r && r.setup && r.sum && newer(r.version, version));
  return { current: version, available: has, version: has ? r.version : version, size: has ? r.setup.size : 0, page: has ? r.page : "" };
}

let busy = false;
async function install(progress) {
  if (busy) throw new Error("Оновлення вже завантажується.");
  if (process.platform !== "win32") throw new Error("Оновлення працює тільки у Windows.");
  busy = true;
  try {
    const r = await latest();
    if (!r || !r.setup || !r.sum || !newer(r.version, version)) throw new Error("Нової версії немає.");
    const file = await download(r, progress);
    await new Promise((resolve, reject) => {
      const child = spawn(file, [], { detached: true, stdio: "ignore" });
      child.once("error", (error) => reject(new Error(`Не вдалося відкрити інсталятор: ${error.message}`)));
      child.once("spawn", resolve);
      child.unref();
    });
  } finally {
    busy = false;
  }
}

async function download(r, progress) {
  const dir = path.join(os.tmpdir(), "Studiia-update");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, SETUP);
  const sum = await fetch(r.sum.browser_download_url, { headers, signal: AbortSignal.timeout(30000) });
  const wanted = sum.ok ? (/^[0-9a-f]{64}/i.exec((await sum.text()).trim()) || [""])[0].toLowerCase() : "";
  if (!wanted) throw new Error("Не вдалося завантажити оновлення. Спробуйте ще раз.");
  const res = await fetch(r.setup.browser_download_url, { headers });
  if (!res.ok || !res.body) throw new Error(`Не вдалося завантажити оновлення (HTTP ${res.status}).`);
  const hash = crypto.createHash("sha256");
  const out = await fs.promises.open(file, "w");
  let got = 0, shown = -1;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      await out.write(chunk);
      got += chunk.length;
      const percent = Math.min(100, Math.floor((got / r.setup.size) * 100));
      if (percent !== shown) progress((shown = percent));
    }
  } catch {
    throw new Error("Завантаження обірвалося. Спробуйте ще раз.");
  } finally {
    await out.close();
  }
  if (hash.digest("hex") !== wanted) {
    fs.rmSync(file, { force: true });
    throw new Error("Файл оновлення пошкоджений. Спробуйте ще раз.");
  }
  return file;
}

module.exports = { check, install, download, newer };
