"use strict";

// Cloudflare Workers AI FLUX, taken from FLUX_генератор/src/cli.js.
// Difference: the file name is the line number itself (line 27 -> 27.jpg), never zero-based.

const crypto = require("crypto");
const { withKind } = require("./patience");

const FORMATS = {
  square: { model: "@cf/black-forest-labs/flux-1-schnell", width: 1024, height: 1024, label: "Квадрат 1:1" },
  vertical: { model: "@cf/black-forest-labs/flux-2-klein-4b", width: 768, height: 1344, label: "Вертикальний 9:16" },
  horizontal: { model: "@cf/black-forest-labs/flux-2-klein-4b", width: 1344, height: 768, label: "Горизонтальний 16:9" }
};
const MAX_PROMPT_LENGTH = 2048;
const TIMEOUT_MS = 180000;

class ApiError extends Error {
  constructor(message, { status = 0, retryable = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

function isRetryableStatus(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function isContentPolicyError(message) {
  return /nsfw|safety|policy|unsafe|moderation|content/i.test(String(message || ""));
}

function isDailyLimitError(message) {
  const text = String(message || "");
  if (/rate.?limit|too many requests|per (second|minute|hour)/i.test(text)) return false; // passes by itself in a moment
  return /neuron|daily|quota|limit.*exceed|exceed.*limit|allocation/i.test(text);
}

function cleanMessage(message) {
  return String(message || "").replace(/^(AiError:\s*)+/i, "").trim();
}

function apiMessage(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return cleanMessage(payload);
  if (typeof payload.error === "string") return cleanMessage(payload.error);
  if (typeof payload.message === "string") return cleanMessage(payload.message);
  if (Array.isArray(payload.errors) && payload.errors.length) {
    return cleanMessage(payload.errors.map((e) => e.message || String(e)).join("; "));
  }
  return "";
}

function parseRetryAfter(value) {
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value || "");
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function isJpegOrPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 1000) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8) return true;
  return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

function trimPrompt(prompt) {
  const chars = Array.from(String(prompt).replace(/\s+/g, " ").trim());
  return chars.length <= MAX_PROMPT_LENGTH ? chars.join("") : chars.slice(0, MAX_PROMPT_LENGTH).join("").trim();
}

async function generateOnce(prompt, { accountId, apiToken, format, signal }) {
  const fmt = FORMATS[format] || FORMATS.square;
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${fmt.model}`;
  const headers = { Authorization: `Bearer ${apiToken}` };
  let body;
  if (/flux-2/.test(fmt.model)) {
    body = new FormData();
    body.append("prompt", trimPrompt(prompt));
    body.append("width", String(fmt.width));
    body.append("height", String(fmt.height));
  } else {
    body = JSON.stringify({ prompt: trimPrompt(prompt), steps: 4 });
    headers["Content-Type"] = "application/json";
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener("abort", onAbort);
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
  } catch (error) {
    if (signal && signal.aborted) throw new ApiError("Зупинено.");
    throw new ApiError(controller.signal.aborted ? "Cloudflare не відповів вчасно" : error.message || "Помилка мережі", { retryable: true });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }

  const type = response.headers.get("content-type") || "";
  if (!response.ok) {
    let message = "";
    try {
      message = type.includes("json") ? apiMessage(await response.json()) : (await response.text()).slice(0, 500);
    } catch {}
    message = message || `Cloudflare HTTP ${response.status}`;
    throw new ApiError(message, {
      status: response.status,
      retryable: isRetryableStatus(response.status) && !isContentPolicyError(message) && !isDailyLimitError(message),
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after"))
    });
  }

  if (!type.includes("json")) return Buffer.from(await response.arrayBuffer());
  const payload = await response.json();
  if (payload.success === false) {
    const message = apiMessage(payload) || "Cloudflare повернув помилку";
    throw new ApiError(message, { retryable: !isContentPolicyError(message) && !isDailyLimitError(message) });
  }
  const result = payload.result || payload;
  let image = result.image || result.data || result.b64_json;
  if (Array.isArray(image)) image = image[0] && (image[0].image || image[0].b64_json || image[0]);
  if (typeof image !== "string" || !image.trim()) throw new ApiError("У відповіді Cloudflare немає картинки", { retryable: true });
  const dataUri = /^data:[^;,]*;base64,([\s\S]*)$/.exec(image);
  return Buffer.from(dataUri ? dataUri[1] : image, "base64");
}

// The free daily allowance starts anew at 00:00 UTC.
function nextUtcMidnight(now = new Date()) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 3);
}

// Returns an image Buffer, retrying temporary errors.
async function generateImage(prompt, options) {
  let lastError;
  // Cloudflare's NSFW check is random on harmless prompts: the same prompt passes on another try.
  let policyTries = 0;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const buf = await generateOnce(prompt, options);
      if (!isJpegOrPng(buf)) throw new ApiError("Cloudflare повернув пошкоджену картинку", { retryable: true });
      return buf;
    } catch (error) {
      lastError = error;
      if (options.signal && options.signal.aborted) break;
      if (!error.retryable && isContentPolicyError(error.message) && !isDailyLimitError(error.message) && policyTries < 6) {
        policyTries += 1;
        await new Promise((r) => setTimeout(r, 500 + crypto.randomInt(0, 500)));
        continue;
      }
      if (!error.retryable || attempt >= 5 + policyTries) break;
      const wait = error.retryAfterMs || Math.min(30000, 1000 * 2 ** (attempt - 1)) + crypto.randomInt(0, 750);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  if (isDailyLimitError(lastError && lastError.message)) {
    lastError.message = `Закінчився безкоштовний денний ліміт Cloudflare, він оновиться вночі. (${lastError.message})`;
    withKind(lastError, "limit", { until: nextUtcMidnight() });
  } else if (lastError && (lastError.status === 401 || lastError.status === 403)) {
    lastError.message = "Cloudflare не прийняв ключі. Перевірте Account ID і токен в «Налаштуваннях».";
    withKind(lastError, "access");
  } else if (isContentPolicyError(lastError && lastError.message)) {
    lastError.message = `Cloudflare не пропустив промт (фільтр вмісту): ${lastError.message}`;
    withKind(lastError, "content");
  } else if (lastError && lastError.status === 402) {
    withKind(lastError, "money");
  } else if (lastError && lastError.retryable) {
    if (/fetch failed/i.test(lastError.message)) lastError.message = "Немає зв'язку з Cloudflare. Перевірте інтернет.";
    withKind(lastError, "wait");
  }
  throw lastError;
}

// A token can belong to the user or to the account ("Create Workers AI API Token" makes an account token),
// and each kind is verified at its own address.
async function verifyCloudflare(accountId, apiToken) {
  const headers = { Authorization: `Bearer ${apiToken}` };
  const urls = [
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/tokens/verify`,
    "https://api.cloudflare.com/client/v4/user/tokens/verify"
  ];
  let lastStatus = 0;
  for (const url of urls) {
    const response = await fetch(url, { headers });
    if (response.ok) return { ok: true };
    lastStatus = response.status;
  }
  if (lastStatus === 401 || lastStatus === 403 || lastStatus === 400) {
    return { ok: false, message: "Cloudflare не прийняв токен або Account ID" };
  }
  return { ok: false, message: `Cloudflare HTTP ${lastStatus}` };
}

module.exports = { FORMATS, generateImage, isJpegOrPng, verifyCloudflare };
