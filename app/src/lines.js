"use strict";

// Text -> numbered lines. 1 line = 1 mp3 = 1 picture.

const ABBREVIATIONS = /\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|Lt|Col|Gen|Capt|Prof|vs|etc|No|Sra|Srta|Dra|Uds?|Mme|Mlle|т\.е|т\.к|и т\.д|г|гг|ул|им|см|др)\.$/i;

function normalize(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/^﻿/, "");
}

// Drop a leading "12 " / "12. " / "12) " number if the text was already numbered.
function stripNumber(line) {
  return line.replace(/^\s*\d{1,5}\s*[.):\]-]?\s+/, "");
}

function splitSentences(paragraph) {
  const parts = [];
  const re = /[^.!?…]+(?:[.!?…]+["'»”’)\]]*|$)/g;
  let buffer = "";
  for (const match of paragraph.match(re) || []) {
    const piece = match.trim();
    if (!piece) continue;
    buffer = buffer ? `${buffer} ${piece}` : piece;
    if (ABBREVIATIONS.test(buffer)) continue; // "Mr." is not the end of a sentence
    parts.push(buffer);
    buffer = "";
  }
  if (buffer) parts.push(buffer);
  return parts;
}

// Split a too-long sentence at commas / semicolons / dashes, then at spaces.
function splitLong(sentence, max) {
  if (sentence.length <= max) return [sentence];
  const pieces = sentence.split(/(?<=[,;:—–])\s+/);
  const out = [];
  let current = "";
  for (const piece of pieces) {
    if (!current) current = piece;
    else if (current.length + 1 + piece.length <= max) current += ` ${piece}`;
    else {
      out.push(current);
      current = piece;
    }
  }
  if (current) out.push(current);
  const result = [];
  for (const part of out) {
    if (part.length <= max) {
      result.push(part);
      continue;
    }
    let rest = part;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(" ", max);
      if (cut < max / 2) cut = max;
      result.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) result.push(rest);
  }
  return result;
}

// mode "asis": every non-empty line of the text is one frame.
// mode "auto": sentences, short ones glued to the next (min), long ones split (max).
function splitIntoLines(text, { mode = "auto", min = 40, max = 150 } = {}) {
  const raw = normalize(text)
    .split("\n")
    .map((l) => stripNumber(l.trim()))
    .filter(Boolean);
  if (mode === "asis") return raw.map((t, i) => ({ n: i + 1, text: t.replace(/\s+/g, " ") }));

  const sentences = [];
  for (const paragraph of raw) {
    for (const s of splitSentences(paragraph)) sentences.push(...splitLong(s.replace(/\s+/g, " "), max));
  }
  const lines = [];
  let current = "";
  for (const s of sentences) {
    if (!current) current = s;
    else if (current.length < min && current.length + 1 + s.length <= max) current += ` ${s}`;
    else {
      lines.push(current);
      current = s;
    }
  }
  if (current) {
    if (lines.length && current.length < min && lines[lines.length - 1].length + 1 + current.length <= max) {
      lines[lines.length - 1] += ` ${current}`;
    } else lines.push(current);
  }
  return lines.map((t, i) => ({ n: i + 1, text: t }));
}

function linesToText(lines) {
  return `${lines.map((l) => `${l.n} ${l.text}`).join("\n")}\n`;
}

// Read back a numbered file: "12 text".
function parseNumbered(text) {
  const lines = [];
  for (const row of normalize(text).split("\n")) {
    const m = /^\s*(\d{1,5})\s+(.+?)\s*$/.exec(row);
    if (m) lines.push({ n: Number(m[1]), text: m[2] });
  }
  return lines;
}

// Problems with numbering: gaps, duplicates, empty lines.
function checkLines(lines) {
  const problems = [];
  if (!lines.length) problems.push("Немає жодного рядка тексту.");
  lines.forEach((l, i) => {
    if (l.n !== i + 1) problems.push(`Порушена нумерація біля рядка ${i + 1} (стоїть ${l.n}).`);
    if (!String(l.text || "").trim()) problems.push(`Рядок ${l.n} порожній.`);
  });
  return problems;
}

module.exports = { splitIntoLines, linesToText, parseNumbered, checkLines };
