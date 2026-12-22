"use strict";

// Is a picture whole? A download that broke off still has a right beginning, so the beginning proves nothing:
// ffmpeg used to hang on such files. Two checks: a quick look at both ends of the file, and a real decoding.

const fs = require("fs");
const { execFile } = require("child_process");

// Both ends: JPEG ends with FF D9, PNG with the IEND block. Fast enough for hundreds of files on every opening.
function looksWhole(file) {
  let fd;
  try {
    const { size } = fs.statSync(file);
    if (size < 1000) return false;
    fd = fs.openSync(file, "r");
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    const tail = Buffer.alloc(Math.min(size, 4096));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    if (head[0] === 0xff && head[1] === 0xd8) return tail.includes(Buffer.from([0xff, 0xd9]));
    if (head.subarray(1, 4).toString("latin1") === "PNG") return tail.includes("IEND");
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// A JPEG with a piece that was never written (zeros) may still decode without a word. Real JPEG data has no such
// runs; PNG is left out: it has checksums of its own, and good ones do carry empty padding.
const HOLE = Buffer.alloc(4096);
function hasHole(file) {
  try {
    const data = fs.readFileSync(file);
    return data[0] === 0xff && data.includes(HOLE);
  } catch {
    return true;
  }
}

// Decodes the whole picture. Resolves with "" (fine), "broken" or "blank" (one flat colour: what some services
// send instead of a picture).
function inspect(ffmpeg, file) {
  if (!looksWhole(file)) return Promise.resolve("broken");
  if (!ffmpeg) return Promise.resolve("");
  const args = ["-v", "error", "-i", file, "-frames:v", "1", "-vf", "scale=32:32:flags=area", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"];
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { encoding: "buffer", windowsHide: true, timeout: 30000 }, (error, out, err) => {
      if (error && error.code === "ENOENT") return resolve(""); // no ffmpeg: nothing is known, so nothing is blamed
      if (error || out.length !== 1024 || String(err).trim()) return resolve("broken");
      let min = 255, max = 0;
      for (const v of out) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
      resolve(max - min < 5 ? "blank" : hasHole(file) ? "broken" : "");
    });
  });
}

module.exports = { looksWhole, inspect };
