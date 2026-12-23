"use strict";

// The MCP server of Студія: Claude or ChatGPT starts this file (through Studio.exe working as plain Node) and talks to it over
// stdin/stdout, one JSON per line. It does nothing itself: every tool is a request to the running program.
// remote.js uses the same tools for those who come from the internet.
// Never print anything else to stdout. Keys are never told, nothing can be deleted or written over from here.

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");

const DATA_DIR = process.env.STUDIO_DATA_DIR || path.resolve(__dirname, "..");
const LINK = path.join(DATA_DIR, "mcp.json"); // the address of the running program, written by server.js
const { version } = require("../package.json");
const KINDS = { voice: "voice", pictures: "images" };

// ---------- talking to the program ----------

function address() {
  try {
    const { port } = JSON.parse(fs.readFileSync(LINK, "utf8"));
    return Number.isInteger(port) ? `http://127.0.0.1:${port}` : "";
  } catch {
    return "";
  }
}

let client = "";
async function alive() {
  const base = address();
  if (!base) return "";
  try {
    const res = await fetch(`${base}/api/mcp/hello?client=${encodeURIComponent(client)}`, { signal: AbortSignal.timeout(3000) });
    return res.ok && (await res.json()).app === "studiia" ? base : "";
  } catch {
    return "";
  }
}

// Closed: opened through Explorer, so it is an ordinary program and not a part of the AI app.
let opening = null;
async function studio() {
  const base = await alive();
  if (base) return base;
  if (process.platform === "win32" && /studio\.exe$/i.test(process.execPath)) {
    if (!opening) {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      spawn("explorer.exe", [process.execPath], { env, detached: true, stdio: "ignore" }).on("error", () => {}).unref();
      opening = (async () => {
        for (let i = 0; i < 40; i += 1) {
          await new Promise((r) => setTimeout(r, 750));
          const found = await alive();
          if (found) return found;
        }
        return "";
      })().finally(() => (opening = null));
    }
    const found = await opening;
    if (found) return found;
  }
  throw new Error("Студія закрита. Попросіть людину відкрити її і повторіть.");
}

async function ask(route, body) {
  const base = await studio();
  const headers = { "x-studio": "1", "x-studio-from": "mcp" };
  const res = await fetch(base + route, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- the tools ----------

const text = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });
const START = { type: "boolean", description: "Start right away. Default false: only add it to the list." };

const brief = (i) => ({ id: i.id, name: i.name, files_total: i.total, files_ready: i.ready, failed: i.errors, problems: i.problems });
async function full(kind, id) {
  const i = await ask(`/api/batch/${kind}/item?id=${encodeURIComponent(id)}`);
  return {
    ...brief(i),
    folder: i.outDir,
    settings: i.settings,
    ...(kind === "images" ? { cost_usd_left: Number(i.cost.toFixed(4)) } : { seconds_of_sound: i.seconds }),
    rows: i.rows.slice(0, 300).map((r) => ({ number: r.stem, text: r.text.slice(0, 160), status: r.status, ...(r.error ? { error: r.error } : {}) })),
    ...(i.rows.length > 300 ? { note: `Showing 300 of ${i.rows.length} rows.` } : {})
  };
}
async function startBatch(kind, id) {
  const r = await ask(`/api/batch/${kind}/start`, { id });
  if (r.foreign) throw new Error(`The folder already has ${r.foreign} other files with these numbers. Nothing was started. The person can press «Старт» in Студія and decide, or choose another folder there.`);
}
// The text is in the list already, so a refused start is told as a part of the answer: otherwise it would be added twice.
async function begin(start, work) {
  if (!start) return { started: false };
  try {
    await work();
    return { started: true };
  } catch (error) {
    return { started: false, added_but_not_started_because: error.message };
  }
}
async function add(kind, body, start) {
  const { id } = await ask(`/api/batch/${kind}/add`, body);
  return { ...(await begin(start, () => startBatch(kind, id))), ...(await full(kind, id)) };
}
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const kindOf = (section) => {
  if (!KINDS[section]) throw new Error('section must be "voice" or "pictures".');
  return KINDS[section];
};

const TOOLS = [
  {
    name: "studio_status",
    description: "What is in Студія now: lists of all three sections (video, voice, pictures) with ids, what is being made, which keys are filled in, available picture styles and formats.",
    readOnly: true,
    schema: {},
    async run() {
      const [s, voice, pictures] = await Promise.all([ask("/api/state"), ask("/api/batch/voice/list"), ask("/api/batch/images/list")]);
      return {
        keys: { text_for_video: Boolean((s.keys[s.keys.provider] || {}).set), cloudflare: s.keys.cloudflare.set },
        video: { running: s.run.running ? s.run.project : null, queue: s.run.queue, waiting_because: s.run.halted || undefined, projects: s.projects.map((p) => ({ name: p.name, status: p.status.text })) },
        voice: { running: voice.run.running ? voice.run.id : null, queue: voice.run.queue, waiting_because: voice.run.halted || undefined, items: voice.items.map(brief) },
        pictures: { running: pictures.run.running ? pictures.run.id : null, queue: pictures.run.queue, waiting_because: pictures.run.halted || undefined, items: pictures.items.map(brief) },
        video_styles: s.styles,
        formats: s.formats
      };
    }
  },
  {
    name: "list_voices",
    description: "Voices for the voice section and for videos (Microsoft Edge voices).",
    readOnly: true,
    schema: { language: text('Beginning of the locale, e.g. "uk", "en", "en-GB". Leave out only if all languages are needed.') },
    async run({ language = "" }) {
      const { voices } = await ask("/api/voices");
      return voices.filter((v) => v.locale.toLowerCase().startsWith(String(language).toLowerCase())).map((v) => ({ voice: v.name, gender: v.gender }));
    }
  },
  {
    name: "create_voiceover",
    description: "Section «Озвучка»: a text becomes mp3 files, one per line (1.mp3, 2.mp3…). Free, no keys. Without `voice` it is chosen by the language of the text.",
    schema: {
      name: text("Name in the list, also the name of the folder"),
      text: text("The text. With split \"lines\" every line becomes one mp3"),
      voice: text('Voice from list_voices, e.g. "uk-UA-OstapNeural"'),
      rate: int("Speed in percent, -50..100, 0 is normal"),
      volume: int("Volume in percent, -50..50, 0 is normal"),
      split: { type: "string", enum: ["lines", "sentences"], description: "lines: one line = one mp3. sentences: whole sentences are gathered into lines of about 150-180 characters. Leave out to let the program decide" },
      start: START
    },
    required: ["name", "text"],
    async run(a) {
      const settings = defined({ voice: a.voice, voiceAuto: a.voice ? false : undefined, rate: a.rate, volume: a.volume, split: a.split === "sentences" ? "auto" : a.split ? "asis" : undefined });
      const { id } = await ask("/api/batch/voice/add", { name: a.name, text: a.text, settings });
      if (a.split) await ask("/api/batch/voice/save", { id, settings: { split: settings.split } });
      if (a.voice) {
        const made = await ask(`/api/batch/voice/item?id=${id}`);
        if (made.settings.voice !== a.voice) return { warning: `There is no voice "${a.voice}"; not started.`, ...(await full("voice", id)) };
      }
      return { ...(await begin(a.start, () => startBatch("voice", id))), ...(await full("voice", id)) };
    }
  },
  {
    name: "create_pictures",
    description: "Section «Картинки»: every prompt becomes one picture (Cloudflare FLUX, uses the person's daily limit; the estimate is in the answer). Prompts work best in English.",
    schema: {
      name: text("Name in the list, also the name of the folder"),
      prompts: { type: "array", items: { type: "string" }, minItems: 1, description: "One prompt per picture, without numbers" },
      format: { type: "string", enum: ["horizontal", "vertical", "square"], description: "16:9, 9:16 or 1:1. Leave out for the person's standard one (usually 16:9)" },
      numbers_from_one: { type: "boolean", description: "true: files 1, 2, 3, the same numbers as the mp3 files have; false: 000, 001, 002. Leave out for the person's standard" },
      start: START
    },
    required: ["name", "prompts"],
    run(a) {
      const prompts = a.prompts.map((p) => String(p).replace(/\s+/g, " ").trim()).filter(Boolean);
      return add("images", { name: a.name, text: prompts.map((p, i) => `${i + 1}. ${p}`).join("\n"), settings: defined({ format: a.format, numbers: a.numbers_from_one === undefined ? undefined : a.numbers_from_one ? "one" : "zero" }) }, a.start);
    }
  },
  {
    name: "create_video",
    description: "Section «Відео»: a script becomes a project; when started, the program writes the world bible and prompts, voices, draws and edits the video. Starting SPENDS MONEY on the person's text API key and their picture limit: start only when they asked for it.",
    schema: {
      name: text("Name of the project"),
      script: text("The whole script, in the language it must be read in"),
      voice: text("Voice from list_voices; without it the program chooses by the language"),
      style: text("Id of a picture style from studio_status.video_styles"),
      format: { type: "string", enum: ["horizontal", "vertical", "square"], description: "Shape of the pictures and of the video: 1920x1080, 1080x1920 (Shorts, Reels, TikTok) or 1080x1080" },
      one_line_one_frame: { type: "boolean", description: "The script is already cut: every line is one frame" },
      subtitles: { type: "boolean", description: "Burn subtitles into the video. Good for vertical videos" },
      start: START
    },
    required: ["name", "script"],
    async run(a) {
      const { defaults } = await ask("/api/state");
      const settings = { ...defaults, ...defined({ voice: a.voice, style: a.style, format: a.format, subtitles: a.subtitles }), voiceAuto: !a.voice, split: { ...defaults.split, mode: a.one_line_one_frame ? "asis" : "auto" } };
      const made = await ask("/api/project/add", { fileName: a.name, script: a.script, settings });
      const started = await begin(a.start, () => ask("/api/queue", { names: [made.name], first: true }));
      const p = await ask(`/api/project?name=${encodeURIComponent(made.name)}`);
      return { name: p.name, folder: p.dir, ...started, already_existed: made.existed, settings: p.settings };
    }
  },
  {
    name: "get_item",
    description: "One voiceover or set of pictures: folder, settings, the state of every file and why some failed.",
    readOnly: true,
    schema: { section: { type: "string", enum: ["voice", "pictures"] }, id: text("Id from studio_status") },
    required: ["section", "id"],
    run: (a) => full(kindOf(a.section), a.id)
  },
  {
    name: "change_item",
    description: "Changes the text (for pictures: the prompts, one per line) or settings of a voiceover or set of pictures. On the next start only changed files are made again.",
    schema: {
      section: { type: "string", enum: ["voice", "pictures"] },
      id: text("Id from studio_status"),
      text: text("The whole new text"),
      voice: text("Only for voice"),
      rate: int("Only for voice"),
      volume: int("Only for voice"),
      format: { type: "string", enum: ["horizontal", "vertical", "square"], description: "Only for pictures" }
    },
    required: ["section", "id"],
    async run(a) {
      const kind = kindOf(a.section);
      const settings = kind === "voice" ? defined({ voice: a.voice, voiceAuto: a.voice ? false : undefined, rate: a.rate, volume: a.volume }) : defined({ format: a.format });
      await ask(`/api/batch/${kind}/save`, defined({ id: a.id, text: a.text, settings }));
      return full(kind, a.id);
    }
  },
  {
    name: "start",
    description: "Starts what is not finished: a voiceover, a set of pictures (by id) or a video project (by name). If something is already being made in that section, it joins the queue. Starting a video spends money on the person's text API key.",
    schema: { section: { type: "string", enum: ["video", "voice", "pictures"] }, id: text("Id, or the project's name for video") },
    required: ["section", "id"],
    async run(a) {
      if (a.section === "video") await ask("/api/queue", { names: [a.id] });
      else await startBatch(kindOf(a.section), a.id);
      return { started: true, hint: "It takes a while; ask studio_status or get_item for progress." };
    }
  },
  {
    name: "stop",
    description: "Stops the work of one section and empties its queue. Finished files stay.",
    schema: { section: { type: "string", enum: ["video", "voice", "pictures"] } },
    required: ["section"],
    async run(a) {
      await ask(a.section === "video" ? "/api/stop" : `/api/batch/${kindOf(a.section)}/stop`, {});
      return { stopped: true };
    }
  },
  {
    name: "see_picture",
    description: "Shows one finished picture of a set, to look at the result.",
    readOnly: true,
    schema: { id: text("Id of the set of pictures"), number: text('Number of the picture as in get_item, e.g. "000"') },
    required: ["id", "number"],
    async run(a) {
      const res = await fetch(`${await studio()}/batch/images/${encodeURIComponent(a.id)}/${encodeURIComponent(a.number)}`);
      if (!res.ok) throw new Error("There is no such picture yet.");
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > 3 * 1024 * 1024) throw new Error("The picture is too large to send here; it is in the folder of the set.");
      return { image: data.toString("base64"), mimeType: res.headers.get("content-type") };
    }
  },
  {
    name: "redo_picture",
    description: "Draws one picture of a set again. The previous one is kept in the subfolder «попередні».",
    schema: { id: text("Id of the set of pictures"), number: text("Number of the picture") },
    required: ["id", "number"],
    async run(a) {
      await ask("/api/batch/images/redo", { id: a.id, stem: a.number });
      return { started: true };
    }
  },
  {
    name: "recent_errors",
    description: "The latest records of what went wrong in Студія.",
    readOnly: true,
    schema: {},
    async run() {
      const { entries } = await ask("/api/troubles");
      return entries.slice(-40).map(({ at, kind, project, what, text: t }) => ({ at, kind, project, what, text: t }));
    }
  }
];

// ---------- the protocol ----------

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function call({ name, arguments: args }) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  try {
    for (const key of tool.required || []) if (args === undefined || args[key] === undefined || args[key] === "") throw new Error(`"${key}" is required.`);
    const result = await tool.run(args || {});
    if (result.image) return { content: [{ type: "image", data: result.image, mimeType: result.mimeType }] };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 1) }] };
  } catch (error) {
    return { content: [{ type: "text", text: error.message || String(error) }], isError: true };
  }
}

// Resolves with the answer to one message, or null when none is due.
async function answer(message, onClient = () => {}) {
  const { id, method, params = {} } = message;
  if (id === undefined || !method) return null; // a notification
  try {
    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "studiia", title: "Студія", version },
        instructions: "Студія is a desktop program on the person's computer: voiceovers, pictures by prompts, videos from scripts. Begin with studio_status. Files are saved in folders on that computer; tell the person the folder."
      };
      onClient(String((params.clientInfo && params.clientInfo.name) || "").slice(0, 60));
    } else if (method === "ping") result = {};
    else if (method === "tools/list") {
      result = {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: "object", properties: t.schema, required: t.required || [] },
          annotations: { readOnlyHint: Boolean(t.readOnly), destructiveHint: false }
        }))
      };
    } else if (method === "tools/call") result = await call(params);
    else throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    return { jsonrpc: "2.0", id, error: { code: Number.isInteger(error.code) ? error.code : -32603, message: error.message } };
  }
}

function serve() {
  let busy = 0;
  let ended = false;
  const leave = () => ended && !busy && process.exit(0);
  readline
    .createInterface({ input: process.stdin })
    .on("line", (line) => {
      if (!line.trim()) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      }
      busy += 1;
      const seen = (name) => {
        client = name;
        busy += 1;
        alive().finally(() => ((busy -= 1), leave())); // the program shows who is here
      };
      answer(message, seen)
        .then((reply) => reply && send(reply))
        .finally(() => {
          busy -= 1;
          leave();
        });
    })
    .on("close", () => {
      ended = true;
      leave();
    });
}

module.exports = { answer };
if (require.main === module) serve();
