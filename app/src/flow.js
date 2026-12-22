"use strict";

// Google Flow (flow.google.com) as a second picture maker.
// Flow has no API: the app opens the user's Flow project in a real browser with its own profile (the user
// signs in to Google there once), types each prompt into it and takes the finished picture.
// The browser part lives in flow-browser.js.

const FORMAT_ASPECT = { square: "1:1", vertical: "9:16", horizontal: "16:9" };

let driver = require("./flow-browser");

function setDriver(d) {
  driver = d;
}

function available() {
  return Boolean(driver);
}

// Accepts a pasted link to a Flow project and keeps only what matters: the project id.
// The account part (/u/2/) is dropped: inside the app's window the signed-in account is usually /u/0/.
function normalizeUrl(input) {
  const text = String(input || "").trim();
  const m = /\/project\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text);
  if (!m || !/^https:\/\/(flow\.google\.com|labs\.google)\//i.test(text)) return "";
  return `https://flow.google.com/project/${m[1].toLowerCase()}`;
}

function requireDriver() {
  if (!driver) throw new Error("Google Flow недоступний.");
  return driver;
}

async function open(url) {
  return requireDriver().open(url);
}

async function status() {
  return driver ? driver.status() : { available: false };
}

// One picture for one prompt. A failed try is repeated once (Flow sometimes drops a request).
// Picture models offered by Flow; "" = the one chosen in Flow itself.
const MODELS = (driver && driver.MODELS) || [];
const cleanModel = (m) => (MODELS.includes(m) ? m : "");

// refs: media ids of character sheets made in the same Flow project (see prepareSamples).
// withId: resolve with { id, picture } instead of the picture alone.
async function generateImage(prompt, { url, format, model, refs, withId, signal, log, onSubmit }) {
  model = cleanModel(model);
  const d = requireDriver();
  const aspect = FORMAT_ASPECT[format] || FORMAT_ASPECT.horizontal;
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    try {
      const made = await d.generate(prompt, { url, aspect, model, refs, signal, log, onSubmit });
      return withId ? made : made.picture;
    } catch (error) {
      lastError = error;
      if ((signal && signal.aborted) || error.fatal) break;
    }
  }
  throw lastError;
}

// How many Flow tabs work at the same time (1–4), how many prompts each tab has in progress (1–4),
// and the pause in seconds between two prompts sent.
function setTabs(n, perTab, gapSec) {
  if (driver && driver.setTabs) driver.setTabs(n, perTab, gapSec);
}

async function prepareSamples(url, ids, options) {
  return requireDriver().prepareSamples(url, ids, options);
}

module.exports = { prepareSamples, FORMAT_ASPECT, MODELS, cleanModel, setTabs, setDriver, available, normalizeUrl, open, status, generateImage };
