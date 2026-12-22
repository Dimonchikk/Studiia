"use strict";

// Video montage: src/montage.py (the user's Video_Montage_Music_Avatar script) on a project folder.
// It pairs files by position after sorting: 1st mp3 <-> 1st picture <-> 1st subtitle line,
// so the app only starts it when every line has both N.mp3 and N.jpg (nothing can drift).
// Result: <project>\final_video.mp4. Segments are kept in output_segments\ (000.mp4 = line 1)
// so a rerun only rebuilds what changed.

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "montage.py");
const FINAL = "final_video.mp4";
const SEGMENTS = "output_segments";

// The app carries its own ffmpeg (folder "ffmpeg"), so the montage works on any computer.
const APP_ROOT = path.resolve(__dirname, "..");
const FFMPEG_CANDIDATES = [
  [process.env.STUDIO_FFMPEG, process.env.STUDIO_FFPROBE],
  [path.join(APP_ROOT, "ffmpeg", "ffmpeg.exe"), path.join(APP_ROOT, "ffmpeg", "ffprobe.exe")],
  ["C:\\bin\\ffmpeg.exe", "C:\\bin\\ffprobe.exe"]
];

function findFfmpeg() {
  for (const [ffmpeg, ffprobe] of FFMPEG_CANDIDATES) {
    if (ffmpeg && ffprobe && fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) return { ffmpeg, ffprobe };
  }
  return null;
}

// NVENC is listed by every ffmpeg build; only a real test encode says whether this computer has an NVIDIA card for it.
let nvencCache = null;
function hasNvenc(ffmpeg) {
  if (nvencCache !== null) return nvencCache;
  const r = spawnSync(
    ffmpeg,
    ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.2", "-c:v", "h264_nvenc", "-f", "null", "-"],
    { windowsHide: true, timeout: 30000 }
  );
  nvencCache = r.status === 0;
  return nvencCache;
}

const mtime = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

// A segment made from an older picture or mp3 is thrown away, so the rerun rebuilds it.
function dropStaleSegments(dir, numbers) {
  const segDir = path.join(dir, SEGMENTS);
  let dropped = 0;
  numbers.forEach((n, i) => {
    const seg = path.join(segDir, `${String(i).padStart(3, "0")}.mp4`);
    const made = mtime(seg);
    if (!made) return;
    const src = Math.max(mtime(path.join(dir, "media", `${n}.jpg`)), mtime(path.join(dir, "audio", `${n}.mp3`)));
    if (src > made) {
      fs.rmSync(seg, { force: true });
      dropped += 1;
    }
  });
  return dropped;
}

// Is final_video.mp4 newer than every picture, mp3 and the shared music / logo?
function isUpToDate(dir, numbers, assetsDir) {
  const made = mtime(path.join(dir, FINAL));
  if (!made) return false;
  let newest = 0;
  for (const n of numbers) {
    newest = Math.max(newest, mtime(path.join(dir, "media", `${n}.jpg`)), mtime(path.join(dir, "audio", `${n}.mp3`)));
  }
  for (const sub of ["music", "talking_logo", "fonts"]) {
    for (const base of [dir, assetsDir]) {
      try {
        for (const name of fs.readdirSync(path.join(base, sub))) newest = Math.max(newest, mtime(path.join(base, sub, name)));
      } catch {}
    }
  }
  newest = Math.max(newest, mtime(path.join(dir, "lines.txt")), mtime(SCRIPT));
  return made > newest;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  // ffmpeg runs as the script's children: stop the whole tree.
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
}

/**
 * lines: [{n, text}] in order. Resolves with the final video path.
 * options: { python, assetsDir, subtitles, signal, log, progress }
 */
const LAYOUTS = { panels: "дві картинки + розмитий фон", full: "картинки по черзі на весь екран 16:9" };
const LAYOUT_FILE = "монтаж — вигляд.txt";

async function makeVideo(dir, lines, { python, assetsDir, subtitles, layout, signal, log, progress }) {
  layout = LAYOUTS[layout] ? layout : "panels";
  const tools = findFfmpeg();
  if (!tools) throw new Error("Монтаж: не знайдено ffmpeg.exe і ffprobe.exe (папка ffmpeg у програмі).");
  const gpu = process.env.STUDIO_MONTAGE_GPU ? process.env.STUDIO_MONTAGE_GPU !== "0" : hasNvenc(tools.ffmpeg);
  const numbers = lines.map((l) => l.n);
  const total = numbers.length;

  for (const sub of ["music", "talking_logo", "fonts"]) await fsp.mkdir(path.join(assetsDir, sub), { recursive: true });

  // Subtitles: the script reads lines.txt (one line = one segment). Without the file it makes no subtitles.
  const linesFile = path.join(dir, "lines.txt");
  if (subtitles) {
    const text = `${lines.map((l) => l.text.replace(/\s+/g, " ").trim()).join("\n")}\n`;
    let old = null;
    try {
      old = await fsp.readFile(linesFile, "utf8");
    } catch {}
    if (old !== text) {
      await fsp.writeFile(linesFile, text, "utf8");
      fs.rmSync(path.join(dir, SEGMENTS), { recursive: true, force: true }); // subtitles are burnt into segments
    }
  } else if (fs.existsSync(linesFile)) {
    await fsp.rm(linesFile, { force: true });
    fs.rmSync(path.join(dir, SEGMENTS), { recursive: true, force: true });
  }

  // Another look: every piece is made again. The file is newer than the old video, so that is redone too.
  const layoutFile = path.join(dir, LAYOUT_FILE);
  let oldLayout = "panels";
  try {
    oldLayout = (await fsp.readFile(layoutFile, "utf8")).trim() || "panels";
  } catch {}
  if (oldLayout !== layout || !fs.existsSync(layoutFile)) {
    if (oldLayout !== layout) fs.rmSync(path.join(dir, SEGMENTS), { recursive: true, force: true });
    await fsp.writeFile(layoutFile, `${layout}\n`, "utf8");
    if (oldLayout !== layout) await fsp.rm(path.join(dir, FINAL), { force: true });
  }

  if (isUpToDate(dir, numbers, assetsDir)) {
    progress("video", total, total);
    log(`Відео: вже змонтоване — ${path.join(dir, FINAL)}`);
    return path.join(dir, FINAL);
  }

  const dropped = dropStaleSegments(dir, numbers);
  if (dropped) log(`Відео: ${dropped} шматків зроблено зі старих картинок чи mp3 — перемонтую їх.`);
  log(`Відео: монтую ${total} кадрів — ${LAYOUTS[layout]}${subtitles ? ", із субтитрами" : ""} (${gpu ? "відеокарта NVIDIA" : "процесор — відеокарти NVIDIA немає, буде повільніше"})...`);
  progress("video", 0, total);

  const started = Date.now();
  let tail = [];
  await new Promise((resolve, reject) => {
    const child = spawn(python, ["-I", "-X", "utf8", "-u", SCRIPT], {
      cwd: dir,
      windowsHide: true,
      env: {
        ...process.env,
        STUDIO_MONTAGE_PROJECT: dir,
        STUDIO_MONTAGE_ASSETS: assetsDir,
        STUDIO_FFMPEG: tools.ffmpeg,
        STUDIO_FFPROBE: tools.ffprobe,
        STUDIO_MONTAGE_GPU: gpu ? "1" : "0",
        STUDIO_MONTAGE_LAYOUT: layout
      }
    });
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    let buf = "";
    const onLine = (line) => {
      line = line.trim();
      if (!line) return;
      tail.push(line);
      if (tail.length > 40) tail = tail.slice(-40);
      if (/^\[ERROR (\d+)\]/.test(line) || /^\[SKIP\] /.test(line) || /^\[SYNC\] ВНИМАНИЕ/.test(line)) log(`Відео: ${line}`);
      if (/^\[(MUSIC|LOGO)\] (Фоновая|Говорящий|ВНИМАНИЕ)/.test(line)) log(`Відео: ${line}`);
      if (/^\[GPU\] /.test(line)) log(`Відео: ${line.slice(6)}`);
      if (/^Preparing final assembly/.test(line)) log("Відео: усі шматки готові, склеюю в одне відео...");
      if (/^Final check:/.test(line)) log(`Відео: ${line}`);
    };
    const onData = (d) => {
      buf += d.toString("utf8");
      const parts = buf.split(/\r?\n/);
      buf = parts.pop();
      parts.forEach(onLine);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (d) => {
      const text = d.toString("utf8");
      tail.push(...text.split(/\r?\n/).filter(Boolean).slice(-5));
      if (tail.length > 40) tail = tail.slice(-40);
    });

    // Finished pieces are counted from the files themselves.
    const timer = setInterval(() => {
      try {
        const n = fs.readdirSync(path.join(dir, SEGMENTS)).filter((f) => /^\d+\.mp4$/.test(f)).length;
        progress("video", Math.min(n, total), total);
      } catch {}
    }, 2000);

    child.on("error", (error) => {
      clearInterval(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearInterval(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (buf) onLine(buf);
      if (signal && signal.aborted) return reject(new Error("Зупинено."));
      if (code === 0 && fs.existsSync(path.join(dir, FINAL))) return resolve();
      const last = tail.filter((l) => !/^RUN:/.test(l)).slice(-3).join(" | ");
      reject(new Error(`Монтаж не вдався (код ${code}). ${last}`));
    });
  });

  progress("video", total, total);
  const seconds = Math.round((Date.now() - started) / 1000);
  log(`Відео готове: ${path.join(dir, FINAL)} (${seconds} с)`);
  return path.join(dir, FINAL);
}

module.exports = { makeVideo, FINAL, findFfmpeg, LAYOUTS };
