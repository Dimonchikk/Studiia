"use strict";
// Тест на Windows: вертикальне відео із субтитрами в папці, де є апостроф. Запускається самою Studio.exe як Node.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const [app, work] = process.argv.slice(2);
const montage = require(path.join(app, "src", "montage.js"));
const { ffmpeg, ffprobe } = montage.findFfmpeg();
const dir = path.join(work, "Сім'я, 50% [1]");
for (const sub of ["media", "audio"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
const sounds = [1, 2].map((n) => path.join(dir, "audio", `${n}.mp3`));
for (const n of [1, 2]) {
  execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=768x1344", "-frames:v", "1", path.join(dir, "media", `${n}.jpg`)]);
  execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=300:d=2:r=24000", "-b:a", "48k", sounds[n - 1]]);
}
const size = (file) => execFileSync(ffprobe, ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]).toString().trim();

(async () => {
  const lines = [{ n: 1, text: "Їжак і ґава об'їхали ліс." }, { n: 2, text: "Далі буде." }];
  const log = [];
  const options = { python: path.join(app, "python", "python.exe"), assetsDir: path.join(work, "монтаж"), subtitles: true, layout: "full", format: "vertical", log: (t) => log.push(t), progress() {} };
  const video = await montage.makeVideo(dir, lines, options).catch((error) => {
    console.log(log.join("\n"));
    throw error;
  });
  assert.equal(size(video), "1080,1920");
  const joined = await montage.joinSounds(sounds, path.join(dir, "усе.mp3"));
  assert.ok(fs.statSync(joined).size > 20000);

  // Субтитри мають узяти шрифт програми, а не якийсь із Windows.
  const ass = path.join(work, "т.ass");
  fs.writeFileSync(ass, "[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Montserrat ExtraBold,40\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.00,0:00:02.00,Default,Їжак\n");
  const quoted = (p) => p.replace(/\\/g, "/").replace(/:/g, "\\:");
  const r = spawnSync(ffmpeg, ["-y", "-f", "lavfi", "-i", "color=s=640x360:d=0.2", "-vf", `subtitles=filename='${quoted(ass)}':fontsdir='${quoted(path.join(app, "src", "fonts"))}'`, "-f", "null", "-"]);
  assert.match(r.stderr.toString(), /fontselect:.*-> .*Montserrat/i, r.stderr.toString().slice(-1500));
  console.log("montage ok");
})().catch((error) => {
  console.log(error);
  process.exit(1);
});
