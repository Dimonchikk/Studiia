"use strict";

// Before 2.4 Студія could be written into the list of MCP servers of an AI app on this computer. New links go by
// address (remote.js); here the old ones are kept working after an update and taken out when the program is removed.
// claude: claude_desktop_config.json (JSON). gpt: ~/.codex/config.toml, one file for ChatGPT, Codex CLI and editors.
// Everything else in those files stays as it was; the file before the change is kept next to it.

const fs = require("fs");
const os = require("os");
const path = require("path");

const NAME = "studiia";
const FILE = "claude_desktop_config.json";

// The app from the store (and the newer installer) keeps its files in a private folder; the older one in %APPDATA%.
function configFiles() {
  const dirs = [];
  const packages = path.join(process.env.LOCALAPPDATA || "", "Packages");
  if (process.env.LOCALAPPDATA) {
    let names = [];
    try {
      names = fs.readdirSync(packages);
    } catch {}
    for (const n of names) if (/^Claude_/i.test(n)) dirs.push(path.join(packages, n, "LocalCache", "Roaming", "Claude"));
  }
  if (process.env.APPDATA && fs.existsSync(path.join(process.env.APPDATA, "Claude"))) dirs.push(path.join(process.env.APPDATA, "Claude"));
  return dirs.map((d) => path.join(d, FILE));
}

function read(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  if (!text.trim()) return {};
  let config;
  try {
    config = JSON.parse(text);
  } catch {}
  if (!config || typeof config !== "object" || Array.isArray(config) || (config.mcpServers && (typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers)))) {
    throw new Error(`Файл налаштувань Claude пошкоджений, я його не чіпав: ${file}`);
  }
  return config;
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.до-Студії`);
  const temp = `${file}.studiia.tmp`;
  fs.writeFileSync(temp, text, "utf8");
  fs.renameSync(temp, file);
}
const write = (file, config) => writeText(file, `${JSON.stringify(config, null, 2)}\n`);

const entry = (dataDir) => ({ command: process.execPath, args: [path.join(__dirname, "mcp.js")], env: { ELECTRON_RUN_AS_NODE: "1", STUDIO_DATA_DIR: dataDir } });

// ---------- Claude ----------

const claude = {
  status(dataDir) {
    const files = configFiles();
    const e = entry(dataDir);
    const has = (file) => {
      try {
        return JSON.stringify((read(file).mcpServers || {})[NAME]) === JSON.stringify(e);
      } catch {
        return false;
      }
    };
    return {
      found: files.length > 0,
      connected: files.length > 0 && files.every(has),
      command: `claude mcp add ${NAME} --scope user ${flags(e)}`,
      config: JSON.stringify({ mcpServers: { [NAME]: e } }, null, 2)
    };
  },
  connect(dataDir) {
    const files = configFiles();
    if (!files.length) throw new Error("Не знайшов застосунок Claude на цьому комп'ютері. Встановіть його з claude.com/download, відкрийте один раз і спробуйте ще.");
    const configs = files.map((f) => [f, read(f)]); // all are read before the first one is written
    for (const [file, config] of configs) write(file, { ...config, mcpServers: { ...config.mcpServers, [NAME]: entry(dataDir) } });
  },
  disconnect() {
    for (const file of configFiles()) {
      const config = read(file);
      if (!config.mcpServers || !config.mcpServers[NAME]) continue;
      const { [NAME]: gone, ...rest } = config.mcpServers;
      write(file, { ...config, mcpServers: rest });
    }
  }
};
const flags = (e) => `${Object.entries(e.env).map(([k, v]) => `--env "${k}=${v}"`).join(" ")} -- "${e.command}" "${e.args[0]}"`;

// ---------- ChatGPT and Codex ----------

const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const codexFile = () => path.join(codexDir(), "config.toml");
// Backslashes of Windows paths are kept as they are only between single quotes.
const tomlText = (v) => (/['\u0000-\u001f]/.test(v) ? JSON.stringify(v) : `'${v}'`);
const tomlOf = (e) =>
  [
    `[mcp_servers.${NAME}]`,
    `command = ${tomlText(e.command)}`,
    `args = [${e.args.map(tomlText).join(", ")}]`,
    `env = { ${Object.entries(e.env).map(([k, v]) => `${k} = ${tomlText(v)}`).join(", ")} }`,
    "startup_timeout_sec = 30"
  ].join("\n");

function readToml() {
  try {
    return fs.readFileSync(codexFile(), "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}
// The file without our table and its sub-tables; all other lines are left untouched.
function withoutUs(text) {
  const ours = new RegExp(`^\\s*\\[\\s*(mcp_servers|"mcp_servers")\\s*\\.\\s*("?)${NAME}\\2\\s*(\\.[^\\]]*)?\\]\\s*(#.*)?$`);
  const kept = [];
  let skipping = false;
  for (const line of text.split(/(?<=\n)/)) {
    if (/^\s*\[/.test(line)) skipping = ours.test(line.replace(/\r?\n$/, ""));
    if (!skipping) kept.push(line);
  }
  return kept.join("");
}

const gpt = {
  status(dataDir) {
    const e = entry(dataDir);
    let text = "";
    try {
      text = readToml().replace(/\r\n/g, "\n");
    } catch {}
    return {
      found: fs.existsSync(codexDir()),
      connected: text.includes(tomlOf(e)),
      command: `codex mcp add ${NAME} ${flags(e)}`,
      config: tomlOf(e)
    };
  },
  connect(dataDir) {
    if (!fs.existsSync(codexDir())) throw new Error("Не знайшов ChatGPT для Windows на цьому комп'ютері. Встановіть його з chatgpt.com/download, відкрийте один раз, увійдіть і спробуйте ще.");
    const old = readToml();
    if (/^\s*mcp_servers\s*=/m.test(old)) throw new Error(`У файлі ${codexFile()} список MCP записаний незвично, я його не чіпав. Додайте Студію вручну: налаштування ChatGPT → MCP.`);
    const eol = /\r\n/.test(old) ? "\r\n" : "\n";
    const rest = withoutUs(old).trimEnd();
    writeText(codexFile(), `${rest ? `${rest}${eol}${eol}` : ""}${tomlOf(entry(dataDir)).replace(/\n/g, eol)}${eol}`);
  },
  disconnect() {
    const old = readToml();
    const rest = withoutUs(old);
    if (rest !== old) writeText(codexFile(), rest.trim() ? rest.replace(/\s*$/, /\r\n/.test(old) ? "\r\n" : "\n") : "");
  }
};

// The program may have moved to another folder: an existing entry gets the new path. Nothing new is added.
function refresh(dataDir) {
  try {
    if (configFiles().some((f) => (read(f).mcpServers || {})[NAME]) && !claude.status(dataDir).connected) claude.connect(dataDir);
    const text = readToml();
    if (withoutUs(text) !== text && !gpt.status(dataDir).connected) gpt.connect(dataDir);
  } catch (error) {
    console.log(`Список MCP: ${error.message}`);
  }
}

// For the removal of the program: our entries and our own copies of those files.
function forget() {
  for (const app of [claude, gpt]) {
    try {
      app.disconnect();
    } catch (error) {
      console.log(`Не прибрав Студію зі списку MCP: ${error.message}`);
    }
  }
  for (const file of [...configFiles(), codexFile()]) fs.rmSync(`${file}.до-Студії`, { force: true });
}

module.exports = { refresh, forget };
