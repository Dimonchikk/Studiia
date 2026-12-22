"use strict";

// Is a voice file whole? One that broke off still plays, only its end is missing, so it is listened to up to the end.
// The Edge voices always finish with silence (measured: 0.33 s and more, about 0.9 s as a rule, half of that at double
// speed); a file that broke off stops in the middle of a word.

const { execFile } = require("child_process");

const RATE = 8000; // samples a second: enough to tell speech from silence
const STEP = 80; // 10 ms
const TAIL_MS = 80; // less silence than this at the end: the file broke off
const FASTER = 1.5; // so many times faster than the other lines: words are missing

// Resolves with { problem, speech }: problem is "" (fine), "broken" (does not decode), "silent" or "cut";
// speech is the length in seconds without the silence at the end.
function inspect(ffmpeg, file) {
  if (!ffmpeg) return Promise.resolve({ problem: "", speech: 0 });
  const args = ["-v", "error", "-i", file, "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"];
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { encoding: "buffer", windowsHide: true, timeout: 60000, maxBuffer: 1 << 28 }, (error, out, err) => {
      if (error && error.code === "ENOENT") return resolve({ problem: "", speech: 0 }); // no ffmpeg: nothing is known
      if (error || String(err).trim()) return resolve({ problem: "broken", speech: 0 });
      const loud = [];
      for (let at = 0; at + STEP * 2 <= out.length; at += STEP * 2) {
        let sum = 0;
        for (let i = 0; i < STEP; i += 1) sum += out.readInt16LE(at + i * 2) ** 2;
        loud.push(Math.sqrt(sum / STEP));
      }
      const peak = loud.reduce((a, b) => Math.max(a, b), 0);
      if (peak < 50) return resolve({ problem: "silent", speech: 0 });
      let end = loud.length;
      while (end > 0 && loud[end - 1] < peak * 0.02) end -= 1;
      resolve({ problem: (loud.length - end) * 10 < TAIL_MS ? "cut" : "", speech: end / 100 });
    });
  });
}

// A file that broke off in a pause between words ends with silence too, but its text is read too fast.
// items: [{ n, chars, speech, rate }], rate is the speed set for the voice in percent. Returns the numbers of such lines.
function tooFast(items) {
  const paced = items.filter((x) => x.chars >= 30 && x.speech > 0).map((x) => ({ n: x.n, pace: x.chars / x.speech / (1 + (x.rate || 0) / 100) }));
  if (paced.length < 5) return [];
  const middle = paced.map((x) => x.pace).sort((a, b) => a - b)[Math.floor(paced.length / 2)];
  return paced.filter((x) => x.pace > middle * FASTER).map((x) => x.n);
}

module.exports = { inspect, tooFast };
