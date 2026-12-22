"use strict";

// The way into Студія from the phone and the browser: Claude and ChatGPT come to an address like
// https://my-pc.my-net.ts.net/mcp, given by Tailscale Funnel, and sign in with a password (OAuth 2.1 with PKCE).
// This is a separate small server on its own port: only it is visible from the internet, never the program's page.
// It answers nothing about Студія without a token. Passwords and tokens are kept only as hashes.

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { execFile, spawn } = require("child_process");
const mcp = require("./mcp");

const FIRST_PORT = 37990;
const PUBLIC_PORTS = [443, 8443, 10000]; // the only ones Funnel may use
const HOUR = 3600 * 1000;
const ACCESS = HOUR, REFRESH = 90 * 24 * HOUR, CODE = 5 * 60 * 1000, GRACE = 2 * 60 * 1000;
const TRIES = 10, TRIES_WINDOW = 10 * 60 * 1000;
// Only these sites may receive a sign-in: a stranger's page cannot ask for the password on their own behalf.
const APPS = { "claude.ai": "Claude", "claude.com": "Claude", "chatgpt.com": "ChatGPT", "chat.openai.com": "ChatGPT", "platform.openai.com": "ChatGPT" };

const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const secret = () => crypto.randomBytes(32).toString("base64url");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
function appOf(redirect) {
  try {
    const u = new URL(redirect);
    return u.protocol === "https:" && !u.port && !u.username && Object.hasOwn(APPS, u.hostname) ? APPS[u.hostname] : "";
  } catch {
    return "";
  }
}
function makePassword() {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join("")).join("-");
}
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 32).toString("hex");

// ---------- Tailscale ----------

function tailscalePath() {
  if (process.env.STUDIO_TAILSCALE) return process.env.STUDIO_TAILSCALE;
  const places = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, "Tailscale", "tailscale.exe"));
  return places.find((f) => fs.existsSync(f)) || "";
}
const tailscaleJson = (args) =>
  new Promise((resolve, reject) => {
    const exe = tailscalePath();
    if (!exe) return reject(new Error("Tailscale не встановлено."));
    execFile(exe, args, { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (error, out) => {
      try {
        resolve(JSON.parse(out || "{}") || {});
      } catch {
        reject(error || new Error("Tailscale відповів незрозуміло."));
      }
    });
  });

// Without the right for Funnel the command prints a link to turn it on and waits.
function funnel(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(tailscalePath(), ["funnel", ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const finish = (work) => {
      clearTimeout(timer);
      child.removeAllListeners("close");
      child.kill();
      work();
    };
    const read = (d) => {
      out += d;
      const link = /https:\/\/login\.tailscale\.com\/[^\s"']+/.exec(out);
      if (link) setTimeout(() => finish(() => resolve({ approve: link[0] })), 300);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    const timer = setTimeout(() => finish(() => reject(new Error("Tailscale не відповів вчасно. Перевірте, чи він увімкнений."))), 60000);
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({});
      else reject(new Error(`Tailscale: ${out.trim().split(/\r?\n/).pop() || `код ${code}`}`));
    });
  });
}

// ---------- the sign-in page ----------

const page = (title, body) => `<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f4f4f7,#0b0b0d);--card:light-dark(#fff,#151518);--ink:light-dark(#1b1b21,#ededf0);--dim:light-dark(#5c5c68,#a3a3ab);--line:light-dark(#dadae2,#2a2a30);--mark:light-dark(#5b48dd,#9a8cff);--on:light-dark(#fff,#0b0b0d);--bad:light-dark(#bf2525,#f98080)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Segoe UI",sans-serif}
main{width:min(400px,100%);background:var(--card);border:1px solid var(--line);border-radius:18px;padding:28px}h1{margin:0 0 8px;font-size:21px}p{margin:0 0 16px;color:var(--dim)}p b{color:var(--ink)}.bad{color:var(--bad)}
label{display:grid;gap:6px;color:var(--dim);font-size:14px}input{font:inherit;padding:12px 14px;border-radius:11px;border:1px solid var(--line);background:var(--bg);color:var(--ink);width:100%}
button{font:inherit;font-weight:600;margin-top:14px;width:100%;padding:12px;border:0;border-radius:11px;background:var(--mark);color:var(--on);cursor:pointer}</style><main>${body}</main></html>`;

class Remote {
  constructor({ dir, tell, journal }) {
    Object.assign(this, { file: path.join(dir, "доступ з інтернету.json"), tell, journal, server: null, reach: "", password: "" });
    this.codes = new Map();
    this.wrong = [];
    this.data = { enabled: false, port: FIRST_PORT, url: "", publicPort: 0, salt: "", hash: "", clients: {}, tokens: {} };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, "utf8")));
    } catch {}
  }

  save() {
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.data, null, 1)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  // ---------- for the window ----------

  async status() {
    const t = { installed: Boolean(tailscalePath()), signedIn: false };
    if (t.installed) {
      try {
        t.signedIn = (await tailscaleJson(["status", "--json"])).BackendState === "Running";
      } catch {}
    }
    const people = {};
    for (const token of Object.values(this.data.tokens)) {
      if (token.kind !== "refresh" || token.until < Date.now()) continue;
      const app = (this.data.clients[token.client] || {}).app;
      if (app) people[app] = Math.max(people[app] || 0, (this.data.clients[token.client] || {}).seen || 0);
    }
    return {
      tailscale: t,
      enabled: this.data.enabled,
      url: this.data.enabled ? `${this.data.url}/mcp` : "",
      password: this.password, // only until the program is closed: afterwards nobody knows it, a new one can be made
      reach: this.reach,
      apps: Object.entries(people).map(([name, seen]) => ({ name, seen }))
    };
  }

  newPassword() {
    this.password = makePassword();
    this.data.salt = crypto.randomBytes(16).toString("hex");
    this.data.hash = hashPassword(this.password, this.data.salt);
    this.data.tokens = {}; // everybody signs in anew
    this.codes.clear();
    this.wrong = [];
    this.save();
  }

  async enable() {
    if (!tailscalePath()) throw new Error("Спершу встановіть Tailscale: tailscale.com/download.");
    const state = await tailscaleJson(["status", "--json"]);
    if (state.BackendState !== "Running") throw new Error("Відкрийте Tailscale, увійдіть у нього і спробуйте ще раз.");
    const host = String((state.Self && state.Self.DNSName) || "").replace(/\.$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) throw new Error("Tailscale не дав адреси цьому комп'ютеру. Увімкніть MagicDNS у налаштуваннях Tailscale.");
    if (!this.data.hash) this.newPassword();
    await this.listen();
    const target = `http://127.0.0.1:${this.data.port}`;
    // What the user already shows through Tailscale on this computer is never replaced.
    const serve = await tailscaleJson(["serve", "status", "--json"]).catch(() => ({}));
    const rootOf = (p) => ((((serve.Web || {})[`${host}:${p}`] || {}).Handlers || {})["/"] || {}).Proxy || "";
    const free = (p) => !(serve.TCP || {})[p] && !(serve.Web || {})[`${host}:${p}`];
    const publicPort = PUBLIC_PORTS.find((p) => rootOf(p) === target) || PUBLIC_PORTS.find(free);
    if (!publicPort) {
      await this.close();
      throw new Error("Усі три адреси Tailscale на цьому комп'ютері вже зайняті іншими програмами.");
    }
    let result;
    try {
      result = await funnel(["--bg", "--yes", `--https=${publicPort}`, target]);
    } catch (error) {
      await this.close();
      throw error;
    }
    if (result.approve) {
      await this.close();
      return { approve: result.approve };
    }
    Object.assign(this.data, { enabled: true, publicPort, url: `https://${host}${publicPort === 443 ? "" : `:${publicPort}`}` });
    this.save();
    this.journal("Доступ з інтернету увімкнено.");
    this.check();
    return {};
  }

  async disable() {
    const { publicPort } = this.data;
    this.password = "";
    this.reach = "";
    Object.assign(this.data, { enabled: false, url: "", publicPort: 0, salt: "", hash: "", clients: {}, tokens: {} });
    this.save();
    await this.close();
    this.journal("Доступ з інтернету вимкнено.");
    if (publicPort && tailscalePath()) await funnel([`--https=${publicPort}`, "off"]).catch((error) => this.journal(`Tailscale не прибрав адресу: ${error.message}`));
  }

  // With the program itself.
  async start() {
    if (!this.data.enabled) return;
    const before = this.data.port;
    try {
      await this.listen();
      if (this.data.port !== before) await this.enable();
      else this.check();
    } catch (error) {
      this.reach = "bad";
      this.journal(`Доступ з інтернету не працює: ${error.message}`);
    }
  }

  // Does the address answer? A new one needs up to a few minutes: Tailscale gets a certificate for it.
  async check() {
    const run = (this.checking = Symbol("check"));
    this.reach = "wait";
    for (let i = 0; i < 20 && this.checking === run && this.data.enabled; i += 1) {
      try {
        const res = await fetch(`${this.data.url}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(15000) });
        if (res.ok && (await res.json()).issuer === this.data.url) {
          this.reach = "ok";
          return this.tell();
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 6000).unref());
    }
    if (this.checking !== run) return;
    this.reach = "bad";
    this.tell();
  }

  // ---------- the server ----------

  listen() {
    if (this.server) return Promise.resolve();
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (!res.headersSent) this.json(res, error.status || 500, { error: error.oauth || "server_error", error_description: error.status ? error.message : "Помилка" });
        else res.end();
      });
    });
    server.headersTimeout = 15000;
    server.requestTimeout = 60000;
    server.maxConnections = 200;
    const from = this.data.port;
    return new Promise((resolve, reject) => {
      const attempt = (port) => {
        server.once("error", (error) => (error.code === "EADDRINUSE" && port < from + 10 ? attempt(port + 1) : reject(error)));
        server.listen(port, "127.0.0.1", () => {
          server.removeAllListeners("error");
          server.on("error", () => {});
          this.server = server;
          if (this.data.port !== port) this.data.port = port;
          resolve();
        });
      };
      attempt(from);
    });
  }

  close() {
    const { server } = this;
    this.server = null;
    this.checking = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  json(res, status, value, headers = {}) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
    res.end(value === null ? "" : JSON.stringify(value));
  }

  html(res, status, title, body, redirect = "") {
    // form-action also covers where the form's answer leads: back to Claude or ChatGPT.
    const back = redirect ? ` ${new URL(redirect).origin}` : "";
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${back}; frame-ancestors 'none'; base-uri 'none'`
    });
    res.end(page(title, body));
  }

  async body(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw Object.assign(new Error("Завеликий запит"), { status: 413, oauth: "invalid_request" });
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  async handle(req, res) {
    const url = new URL(req.url, "http://local");
    const base = this.data.url;
    const route = `${req.method} ${url.pathname}`;
    if (!this.data.enabled || !base) return this.json(res, 503, { error: "temporarily_unavailable" });
    if (/^GET \/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(route)) {
      return this.json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["studio"], bearer_methods_supported: ["header"], resource_name: "Студія" });
    }
    if (/^GET \/\.well-known\/(oauth-authorization-server|openid-configuration)(\/mcp)?$/.test(route)) {
      return this.json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["studio"]
      });
    }
    if (route === "POST /register") return this.register(req, res);
    if (route === "GET /authorize") return this.authorize(res, url.searchParams);
    if (route === "POST /authorize") return this.signIn(req, res);
    if (route === "POST /token") return this.token(req, res);
    if (url.pathname === "/mcp") return this.mcp(req, res);
    return this.json(res, 404, { error: "not_found" });
  }

  async register(req, res) {
    let body;
    try {
      body = JSON.parse(await this.body(req, 65536));
    } catch (error) {
      if (error.status) throw error;
    }
    const uris = body && Array.isArray(body.redirect_uris) ? body.redirect_uris.slice(0, 10).map(String) : [];
    if (!uris.length || !uris.every(appOf)) return this.json(res, 400, { error: "invalid_redirect_uri", error_description: "Only Claude and ChatGPT may connect." });
    const id = secret();
    const { clients, tokens } = this.data;
    clients[id] = { app: appOf(uris[0]), uris, made: Date.now(), seen: 0 };
    // Registrations nobody signed in with do not pile up.
    const used = new Set(Object.values(tokens).map((t) => t.client));
    const idle = Object.keys(clients).filter((c) => !used.has(c)).sort((a, b) => clients[a].made - clients[b].made);
    for (const old of idle.slice(0, Math.max(0, idle.length - 50))) delete clients[old];
    this.save();
    return this.json(res, 201, { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: clients[id].app, redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: "studio" });
  }

  // Resolves what the sign-in is for, or null when the request is not right.
  request(q) {
    const client = Object.hasOwn(this.data.clients, q.get("client_id") || "") ? this.data.clients[q.get("client_id")] : null;
    const redirect = q.get("redirect_uri") || "";
    if (!client || !client.uris.includes(redirect)) return null;
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") || "")) return null;
    const resource = q.get("resource");
    if (resource && ![this.data.url, `${this.data.url}/`, `${this.data.url}/mcp`].includes(resource)) return null;
    return { client, redirect };
  }

  authorize(res, q, problem = "", status = 200) {
    const r = this.request(q);
    if (!r) return this.html(res, 400, "Студія", "<h1>Не вийшло</h1><p>Цей вхід застарів. Поверніться в Claude або ChatGPT і натисніть «Підключити» ще раз.</p>");
    const keep = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"].filter((k) => q.has(k)).map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k))}">`).join("");
    return this.html(res, status, "Вхід у Студію", `<h1>Вхід у Студію</h1><p><b>${r.client.app}</b> хоче працювати у вашій Студії: додавати тексти й промти, запускати озвучку, картинки і відео.</p>
      <p>Вводьте пароль, тільки якщо щойно самі почали підключення.</p>${problem ? `<p class="bad">${problem}</p>` : ""}
      <form method="post" action="/authorize">${keep}<label>Пароль зі Студії<input type="password" name="password" autocomplete="off" autofocus required></label><button>Дозволити</button></form>`, r.redirect);
  }

  async signIn(req, res) {
    const q = new URLSearchParams(await this.body(req, 65536));
    const r = this.request(q);
    if (!r) return this.authorize(res, q);
    const now = Date.now();
    this.wrong = this.wrong.filter((t) => t > now - TRIES_WINDOW);
    if (this.wrong.length >= TRIES) return this.authorize(res, q, "Забагато спроб. Зачекайте 10 хвилин.", 429);
    const given = String(q.get("password") || "").trim().toLowerCase().slice(0, 100);
    if (!this.data.hash || !same(hashPassword(given, this.data.salt), this.data.hash)) {
      this.wrong.push(now);
      this.journal(`Доступ з інтернету: неправильний пароль (${r.client.app}).`);
      await new Promise((done) => setTimeout(done, 700));
      return this.authorize(res, q, "Пароль не підходить.", 401);
    }
    const code = secret();
    for (const [k, c] of this.codes) if (c.until < now) this.codes.delete(k);
    this.codes.set(sha(code), { client: q.get("client_id"), redirect: r.redirect, challenge: q.get("code_challenge"), until: now + CODE });
    this.journal(`Доступ з інтернету: увійшов ${r.client.app}.`);
    const back = new URL(r.redirect);
    back.searchParams.set("code", code);
    if (q.has("state")) back.searchParams.set("state", q.get("state"));
    back.searchParams.set("iss", this.data.url);
    res.writeHead(303, { Location: back.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    return res.end();
  }

  grant(client) {
    const access = secret(), refresh = secret(), now = Date.now();
    for (const [k, t] of Object.entries(this.data.tokens)) if (t.until < now) delete this.data.tokens[k];
    this.data.tokens[sha(access)] = { kind: "access", client, until: now + ACCESS };
    this.data.tokens[sha(refresh)] = { kind: "refresh", client, until: now + REFRESH };
    this.save();
    this.tell();
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS / 1000, refresh_token: refresh, scope: "studio" };
  }

  async token(req, res) {
    const q = new URLSearchParams(await this.body(req, 65536));
    const no = (error) => this.json(res, 400, { error });
    const client = q.get("client_id") || "";
    if (q.get("grant_type") === "authorization_code") {
      const key = sha(q.get("code") || "");
      const code = this.codes.get(key);
      this.codes.delete(key); // works once
      const proof = crypto.createHash("sha256").update(q.get("code_verifier") || "").digest("base64url");
      if (!code || code.until < Date.now() || code.client !== client || code.redirect !== q.get("redirect_uri") || !same(proof, code.challenge)) return no("invalid_grant");
      return this.json(res, 200, this.grant(client));
    }
    if (q.get("grant_type") === "refresh_token") {
      const key = sha(q.get("refresh_token") || "");
      const old = Object.hasOwn(this.data.tokens, key) ? this.data.tokens[key] : null;
      if (!old || old.kind !== "refresh" || old.until < Date.now() || old.client !== client) return no("invalid_grant");
      old.until = Math.min(old.until, Date.now() + GRACE); // two requests at once must not throw the app out
      return this.json(res, 200, this.grant(client));
    }
    return no("unsupported_grant_type");
  }

  async mcp(req, res) {
    const given = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization || "");
    const key = given ? sha(given[1]) : "";
    const token = key && Object.hasOwn(this.data.tokens, key) ? this.data.tokens[key] : null;
    if (!token || token.kind !== "access" || token.until < Date.now()) {
      return this.json(res, 401, { error: "invalid_token" }, { "WWW-Authenticate": `Bearer resource_metadata="${this.data.url}/.well-known/oauth-protected-resource/mcp", scope="studio"` });
    }
    if (req.method !== "POST") return this.json(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
    const client = this.data.clients[token.client];
    if (client) {
      const quiet = Date.now() - client.seen > 60000;
      client.seen = Date.now();
      if (quiet) this.tell();
    }
    let message;
    const raw = await this.body(req, 4 * 1024 * 1024);
    try {
      message = JSON.parse(raw);
    } catch {
      return this.json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const many = Array.isArray(message);
    const answers = (await Promise.all((many ? message.slice(0, 20) : [message]).map((m) => mcp.answer(m || {})))).filter(Boolean);
    if (!answers.length) return this.json(res, 202, null);
    return this.json(res, 200, many ? answers : answers[0]);
  }
}

module.exports = { Remote };
