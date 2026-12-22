"use strict";

// Voiceover through the edge-tts library (Microsoft Edge voices, the same ones Озвучка.exe used).
// Node starts src/edge_tts_worker.py from the local Python environment in Студія\python_env.

const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { withKind } = require("./patience");

const ROOT = path.resolve(__dirname, "..");
const WORKER = path.join(__dirname, "edge_tts_worker.py");
// The app ships its own small Python with edge-tts (folder "python"); python_env is the older setup.
const PYTHON_CANDIDATES = [
  process.env.STUDIO_PYTHON,
  path.join(ROOT, "python", "python.exe"),
  path.join(ROOT, "python_env", "Scripts", "python.exe")
].filter(Boolean);

function pythonPath() {
  const found = PYTHON_CANDIDATES.find((file) => fs.existsSync(file));
  if (found) return found;
  throw new Error("Озвучка не встановлена: не знайдено вбудований Python у папці програми.");
}

function runWorker(args, input, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    // -I: the worker ignores the user's own Python settings and packages outside python_env.
    const child = spawn(pythonPath(), ["-I", WORKER, ...args], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" }
    });
    const out = [];
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Озвучка: Microsoft не відповів вчасно"));
    }, timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`Озвучка: ${err.trim().split(/\r?\n/).pop() || `код ${code}`}`));
    });
    child.stdin.on("error", () => {}); // it may have closed already: its exit code tells the rest
    child.stdin.end(input === undefined ? "" : input, "utf8");
  });
}

async function listVoices() {
  const voices = JSON.parse(await runWorker(["voices"]));
  return voices.map((v) => ({
    name: v.name,
    locale: v.locale,
    gender: v.gender,
    label: `${v.name} (${v.gender === "Female" ? "жін." : "чол."})`
  }));
}

// One Python process reads all the lines (starting it anew for every line took longer than the reading itself).
// It appears with the first line and leaves after a minute without work.
const JOB_TIMEOUT = 120000, IDLE = 60000;
let reader = null;

function startReader() {
  const child = spawn(pythonPath(), ["-I", WORKER, "serve"], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  const r = { child, jobs: new Map(), next: 1, idle: null, err: "" };
  const fail = (text) => {
    if (reader === r) reader = null;
    clearTimeout(r.idle);
    for (const job of r.jobs.values()) job.reject(new Error(`Озвучка: ${text}`));
    r.jobs.clear();
  };
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    const rows = buffer.split("\n");
    buffer = rows.pop();
    for (const row of rows) {
      let answer;
      try {
        answer = JSON.parse(row);
      } catch {
        continue;
      }
      const job = r.jobs.get(answer.id);
      if (!job) continue;
      if (answer.ok) job.resolve();
      else job.reject(new Error(`Озвучка: ${answer.error}`));
    }
  });
  child.stderr.on("data", (d) => (r.err = (r.err + d).slice(-2000)));
  child.stdin.on("error", () => {});
  child.on("error", (error) => fail(error.message));
  child.on("close", (code) => fail(r.err.trim().split(/\r?\n/).pop() || `код ${code}`));
  child.unref();
  return r;
}

function speak(job) {
  if (!reader) reader = startReader();
  const r = reader;
  clearTimeout(r.idle);
  const id = r.next;
  r.next += 1;
  return new Promise((resolve, reject) => {
    const finish = (done) => (value) => {
      clearTimeout(timer);
      r.jobs.delete(id);
      if (!r.jobs.size && reader === r) {
        r.idle = setTimeout(() => {
          reader = null;
          r.child.stdin.end();
        }, IDLE);
        r.idle.unref();
      }
      done(value);
    };
    const timer = setTimeout(() => {
      r.child.stdin.write(`${JSON.stringify({ cancel: id })}\n`);
      const job = r.jobs.get(id);
      if (job) job.reject(new Error("Озвучка: Microsoft не відповів вчасно"));
    }, JOB_TIMEOUT);
    r.jobs.set(id, { resolve: finish(resolve), reject: finish(reject) });
    r.child.stdin.write(`${JSON.stringify({ id, ...job })}\n`);
  });
}

async function synthesizeOnce(text, { voice, rate = 0, volume = 0 }) {
  const temp = path.join(os.tmpdir(), `studio-tts-${crypto.randomUUID()}.mp3`);
  try {
    await speak({ text, voice, rate: Math.round(rate), volume: Math.round(volume), out: temp });
    return await fsp.readFile(temp);
  } finally {
    fsp.rm(temp, { force: true }).catch(() => {});
  }
}

// Returns a Buffer with mp3 audio; temporary errors are retried.
async function synthesize(text, options) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("Порожній текст для озвучки");
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const audio = await synthesizeOnce(clean, options);
      if (looksLikeMp3(audio)) return audio;
      lastError = new Error("Озвучка: отримано не mp3");
    } catch (error) {
      lastError = error;
      if (/не встановлена/.test(error.message)) break;
      if (/NoAudioReceived/.test(error.message) && attempt > 1) break; // nothing to read in this line
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  // The voice service or the internet is down: worth waiting for.
  const down = /connect|getaddrinfo|time[d ]*out|не відповів|\b(429|50\d)\b|reset by/i.test(lastError.message);
  throw withKind(lastError, /не встановлена/.test(lastError.message) ? "access" : down ? "wait" : "");
}

// Is this buffer really an mp3? (ID3 tag or MPEG frame sync)
function looksLikeMp3(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 1000) return false;
  if (buf.subarray(0, 3).toString("ascii") === "ID3") return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

module.exports = { listVoices, synthesize, looksLikeMp3, pythonPath };
