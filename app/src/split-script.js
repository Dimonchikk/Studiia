"use strict";

// Cutting a script into lines the way Озвучка.exe did it: whole sentences are put together into a line of
// at least `min` and at most `max` characters. A sentence is never torn; one longer than `max` stays whole.

const ABBREVIATIONS = new Set(
  ("mr mrs ms dr st mt jr sr prof rev capt col gen lt sgt gov sen rep hon messrs mme mlle vs etc e.g i.e no vol fig approx dept inc ltd co " +
    "г гг ул им т д др пр см стр тыс млн млрд руб").split(" ")
);
const STARTERS = "\"“«'([—–-";
const isUpper = (c) => c !== c.toLowerCase() && c === c.toUpperCase();

function sentencesOf(paragraph) {
  const out = [];
  let start = 0;
  for (const match of paragraph.matchAll(/[.!?…]+["”’»)\]]*\s+/g)) {
    const end = match.index + match[0].length;
    const next = paragraph.charAt(end);
    if (!next) break;
    if (!isUpper(next) && !/\p{Nd}/u.test(next) && !STARTERS.includes(next)) continue;
    if (paragraph[match.index] === ".") {
      const word = /(\S+)$/.exec(paragraph.slice(start, match.index));
      if (word) {
        let w = word[1];
        while (w && STARTERS.includes(w[0])) w = w.slice(1);
        if (ABBREVIATIONS.has(w.toLowerCase())) continue; // "Mr." is not the end
        if (w.length === 1 && isUpper(w) && w !== "I") continue; // an initial: "J. Smith"
      }
    }
    out.push(paragraph.slice(start, end).trim());
    start = end;
  }
  const tail = paragraph.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function splitScript(text, max = 180, min = 150) {
  const least = Math.min(min, max);
  const units = [];
  for (const raw of String(text || "").split(/\r\n|\r|\n/)) {
    const paragraph = raw.replace(/\s+/g, " ").trim();
    if (!paragraph) continue;
    const sentences = sentencesOf(paragraph);
    sentences.forEach((s, i) => units.push([s, i === sentences.length - 1]));
  }
  const blocks = [];
  let current = "";
  for (const [sentence, endsParagraph] of units) {
    if (current && current.length + 1 + sentence.length > max) {
      blocks.push(current);
      current = sentence;
    } else current = current ? `${current} ${sentence}` : sentence;
    if (endsParagraph && current.length >= least) {
      blocks.push(current);
      current = "";
    }
  }
  if (current) {
    const last = blocks.length - 1;
    // A short tail joins the line before it.
    if (last >= 0 && current.length < 60 && blocks[last].length + 1 + current.length <= max * 1.4) blocks[last] += ` ${current}`;
    else blocks.push(current);
  }
  return blocks;
}

const plainLines = (text) =>
  String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean);

module.exports = { splitScript, plainLines };
