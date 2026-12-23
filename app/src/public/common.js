// Shared by all sections: requests, short messages, questions, the theme, moving between sections.
if (/Electron/.test(navigator.userAgent)) document.body.classList.add("electron");
const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "x-studio": "1" }, body: JSON.stringify(body) };
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.headers.get("content-type").includes("json") ? res.json() : res;
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
const countOf = (n, one, few, many) => {
  const d = n % 10, h = n % 100;
  return `${n} ${d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many}`;
};
const clock = (t) => new Date(t).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });

// A message in the corner: kind "bad" (stays longer) or "ok".
// act: a button in it, { label, go }. A message about keys gets one by itself.
function say(text, kind = "bad", ms = kind === "bad" ? 12000 : 5000, act = null) {
  if (!act && kind === "bad" && /«(Ключі|Генератори картинок)»/.test(text)) {
    act = { label: "Відкрити налаштування", go: () => openTab(/Генератори картинок/.test(text) ? "images" : "keys") };
  }
  const box = document.createElement("div");
  box.className = `say ${kind}`;
  box.innerHTML = `<span>${esc(text)}</span><button aria-label="Закрити">✕</button>`;
  box.lastChild.onclick = () => box.remove();
  if (act) {
    const button = document.createElement("button");
    button.className = "act"; button.textContent = act.label;
    button.onclick = () => { box.remove(); act.go(); };
    box.insertBefore(button, box.lastChild);
  }
  $("says").append(box);
  while ($("says").children.length > 3) $("says").firstChild.remove();
  setTimeout(() => box.remove(), ms);
}

// Something is finished: a message here, and one from Windows if the user is in another program.
function tellDone(text, kind, act) {
  say(text, kind, 15000, act);
  if (window.studioWindow && window.studioWindow.done) window.studioWindow.done(text);
}
// The copied text, if it looks like one: a single word or a path is not what somebody wants to have read aloud.
async function copiedText() {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    return /\S\s+\S/.test(text) && !/^([a-z]:\\|https?:)\S*$/i.test(text) ? text : "";
  } catch { return ""; }
}

// Resolves with true or false.
function ask(text, yes = "Так") {
  const box = $("askBox");
  $("askText").textContent = text;
  $("askYes").textContent = yes;
  return new Promise((resolve) => {
    const done = (answer) => () => { box.onclose = null; box.close(); resolve(answer); };
    $("askYes").onclick = done(true);
    $("askNo").onclick = done(false);
    box.onclose = () => resolve(false);
    box.showModal();
  });
}

// ---------- the theme ----------
const root = document.documentElement;
const windowsLight = matchMedia("(prefers-color-scheme: light)");
function paintTheme() {
  const theme = root.dataset.theme;
  root.dataset.mode = theme === "system" ? (windowsLight.matches ? "light" : "dark") : theme;
  document.querySelectorAll("[data-theme-pick]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themePick === theme)));
}
function setTheme(theme) {
  root.dataset.theme = theme;
  if (window.studioWindow) window.studioWindow.setTheme(theme); // the title bar with the window buttons
  paintTheme();
  api("/api/look", { theme }).catch((e) => say("Тему не вдалося запам'ятати: " + e.message));
}
windowsLight.addEventListener("change", paintTheme);
$("themeBtn").onclick = () => setTheme(root.dataset.mode === "dark" ? "light" : "dark");
document.querySelectorAll("[data-theme-pick]").forEach((b) => (b.onclick = () => setTheme(b.dataset.themePick)));
paintTheme();

// ---------- sections and their tabs ----------
const SECTIONS = {
  home: "Озвучка, картинки й відео з вашого тексту",
  video: "Зі сценарію — готове відео: озвучка, картинки, монтаж",
  voice: "Текст → mp3: один рядок — один файл",
  pictures: "Промти → картинки: один рядок — одна картинка",
  troubles: "Що траплялося під час роботи в усіх розділах",
  settings: "Ключі, генератори картинок, стандартні налаштування, Claude і GPT, тема, папки"
};
const lastTab = { home: "home", video: "project", voice: "voice", pictures: "pictures", troubles: "troubles", settings: "keys" };
const onTab = {}; // tab -> what to do when it opens
const onFiles = {}; // section -> what to do with dropped .txt files
let tabNow = "";
const openedTab = () => tabNow;

let keptSection = document.body.dataset.section; // the program opens in the section that was open last
function openTab(name) {
  const section = Object.keys(lastTab).find((s) => s === name) || document.querySelector(`.tab[data-tab="${name}"]`).closest(".page").dataset.page;
  tabNow = name;
  document.querySelectorAll("#says .ok").forEach((b) => b.remove()); // read already
  lastTab[section] = name;
  document.body.dataset.section = section;
  $("sectionSub").textContent = SECTIONS[section];
  const current = (button, on) => (on ? button.setAttribute("aria-current", "page") : button.removeAttribute("aria-current"));
  document.querySelectorAll(".page").forEach((p) => (p.hidden = p.dataset.page !== section));
  document.querySelectorAll(".rail button").forEach((b) => current(b, b.dataset.section === section));
  const page = document.querySelector(`.page[data-page="${section}"]`);
  page.querySelectorAll(".tab").forEach((t) => (t.hidden = t.dataset.tab !== name));
  page.querySelectorAll(".tabs button").forEach((b) => current(b, b.dataset.tab === name));
  scrollTo({ top: 0, behavior: "instant" });
  if (onTab[name]) onTab[name]();
  if (["home", "video", "voice", "pictures"].includes(section) && section !== keptSection) {
    keptSection = section;
    api("/api/look", { section }).catch(() => {});
  }
}
document.querySelectorAll(".rail button[data-section]").forEach((b) => (b.onclick = () => openTab(lastTab[b.dataset.section])));
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => openTab(b.dataset.tab)));

// ---------- updates ----------
async function findUpdate() {
  const u = await api("/api/update");
  $("updateDot").hidden = !u.available;
  $("updateBtn").title = u.available ? `Є нова версія ${u.version}` : `Шукати оновлення. Зараз версія ${u.current}`;
  return u;
}
const updateText = (text) => { $("updateText").textContent = text; };
$("updateBtn").onclick = async () => {
  $("updateBtn").disabled = true; updateText("Шукаю…");
  try {
    const u = await findUpdate();
    if (!u.available) return say(`У вас найновіша версія: ${u.current}.`, "ok");
    updateText("Оновлення");
    if (!(await ask(`Є нова версія ${u.version}, у вас ${u.current}. Студія завантажить ${Math.round(u.size / 1048576)} МБ, закриється і відкриє інсталятор. Ключі й проєкти залишаться.`, "Оновити"))) return;
    updateText("0%");
    await api("/api/update/install", {});
    updateText("Закриваюсь…");
    return say("Завантажено. Відкриваю інсталятор.", "ok");
  } catch (e) { say(e.message); } finally {
    if ($("updateText").textContent !== "Закриваюсь…") { updateText("Оновлення"); $("updateBtn").disabled = false; }
  }
};
findUpdate().then((u) => { // at the start quietly: the dot and one message
  if (u.available) say(`Є нова версія Студії: ${u.version}.`, "ok", 20000, { label: "Оновити", go: () => $("updateBtn").click() });
}).catch(() => {});

// ---------- «Видалити Студію» ----------
$("removeApp").onclick = async () => {
  try {
    const r = await api("/api/uninstall");
    if (!r.can) return say("Видалити програму звідси не вийде. Спробуйте «Параметри» Windows → «Програми» → «Студія».");
    $("removeDataPath").textContent = r.data;
    $("removeWorksPath").textContent = r.works.join("\n") || "Поки нічого немає";
    $("removeData").checked = true; $("removeWorks").checked = false; $("removeWorks").disabled = !r.works.length;
    $("removeBox").showModal();
    $("removeNo2").focus();
  } catch (e) { say(e.message); }
};
$("removeNo2").onclick = () => $("removeBox").close();
$("removeYes2").onclick = async () => {
  $("removeYes2").disabled = true;
  try {
    await api("/api/uninstall", { data: $("removeData").checked, works: $("removeWorks").checked });
    $("removeTitle").textContent = "Видаляю…";
  } catch (e) { $("removeBox").close(); $("removeYes2").disabled = false; say(e.message); }
};

// A green dot on the section that works, a yellow one if it waits.
function showBusy(kind, run) {
  const dot = document.querySelector(`[data-busy="${kind}"]`);
  const waits = Boolean((run.queue && run.queue.length && !run.running) || run.pause || (run.pauses && Object.keys(run.pauses).length));
  dot.hidden = !run.running && !waits;
  dot.classList.toggle("wait", waits);
}

// ---------- .txt files dropped anywhere go to the section that is open ----------
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = "copy";
  document.body.classList.add("dropping");
});
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
document.addEventListener("drop", async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove("dropping");
  const files = [...e.dataTransfer.files]; // read before the first await: the list is emptied after the event
  const take = onFiles[document.body.dataset.section];
  if (!take) return say("Відкрийте «Початок», «Відео», «Озвучку» або «Картинки» і перетягніть файл туди.");
  if (files.length) await take(files);
});
