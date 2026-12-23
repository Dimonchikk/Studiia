// The section «Відео» with «Помилки» and the keys. Shared helpers ($, api, say, ask, openTab…) are in common.js.
let state = null, voices = [], current = null, running = false;

function setChip(el, info) {
  if (!info.set) { el.textContent = "не вписано"; el.className = "chip"; return; }
  if (info.ok === true) { el.textContent = "✓ працює"; el.className = "chip ok"; return; }
  if (info.ok === false) { el.textContent = "✗ " + (info.message || "не працює"); el.className = "chip bad"; return; }
  el.textContent = "вписано"; el.className = "chip";
}
function showProvider() {
  const p = $("provider").value;
  document.querySelectorAll(".for-inworld").forEach((el) => (el.style.display = p === "inworld" ? "" : "none"));
  document.querySelectorAll(".for-whitetools").forEach((el) => (el.style.display = p === "whitetools" ? "" : "none"));
  document.querySelectorAll(".for-gateway").forEach((el) => (el.style.display = p === "anthropic" ? "none" : ""));
  document.querySelectorAll(".for-anthropic").forEach((el) => (el.style.display = p === "anthropic" ? "" : "none"));
  document.querySelectorAll(".svc").forEach((el) => {
    const on = el.dataset.provider === p;
    el.classList.toggle("active", on);
    el.querySelector("input").checked = on;
  });
  $("llmModel").placeholder = p === "whitetools" ? "claude-sonnet-5-5" : "anthropic/claude-opus-5-5";
}
// The picture maker ticked in «Генератори картинок».
const GEN_NAMES = { cloudflare: "Cloudflare FLUX", flow: "Google Flow" };
function imageProv() {
  const r = document.querySelector('input[name="imageProvider"]:checked');
  return r ? r.value : (lastKeys && lastKeys.imageProvider) || "cloudflare";
}
function showImageProvider() {
  const p = imageProv();
  document.querySelectorAll(".gen").forEach((el) => el.classList.toggle("active", el.dataset.gen === p));
  $("genName").textContent = GEN_NAMES[p] || p;
}
function onProviderChange() {
  // Each service has its own model names: the saved choice comes back after «Зберегти».
  if (lastKeys && $("provider").value !== lastKeys.provider) {
    $("llmModel").value = "";
    $("kModel").textContent = "перевірю після «Зберегти»"; $("kModel").className = "chip"; $("kModel").title = "";
    $("modelHint").textContent = "";
  } else if (lastKeys) showKeys(lastKeys);
  if (lastKeys) showKeysNeeded({ ...lastKeys, provider: $("provider").value });
  showProvider();
  loadModels();
}
let lastKeys = null;
function showKeys(k) {
  lastKeys = k;
  setChip($("kAnthropic"), k.anthropic);
  setChip($("kInworld"), k.inworld);
  setChip($("kWhitetools"), k.whitetools || {});
  setChip($("kCloudflare"), k.cloudflare);
  if (k.flow) {
    const f = k.flow, chip = $("kFlow");
    if (!f.set) { chip.textContent = "не вписано"; chip.className = "chip"; }
    else if (f.ok === true) { chip.textContent = "✓ вхід у Google є"; chip.className = "chip ok"; }
    else if (f.ok === false) { chip.textContent = "✗ " + (f.message || "не працює"); chip.className = "chip bad"; }
    else { chip.textContent = "вписано"; chip.className = "chip"; }
    if (f.url && document.activeElement !== $("flowUrl")) $("flowUrl").value = f.url;
    if (f.tabs && document.activeElement !== $("flowTabs")) $("flowTabs").value = String(f.tabs);
    if (f.perTab && document.activeElement !== $("flowPerTab")) $("flowPerTab").value = String(f.perTab);
    if (f.gap !== undefined && document.activeElement !== $("flowGap")) $("flowGap").value = String(f.gap);
    if (f.model !== undefined && document.activeElement !== $("flowModel")) $("flowModel").value = f.model;
    if (f.sheets !== undefined && document.activeElement !== $("flowSheets")) $("flowSheets").checked = f.sheets;
    showFlowSpeed();
  }
  if (k.imageProvider && !genTouched) {
    const r = document.querySelector(`input[name="imageProvider"][value="${k.imageProvider}"]`);
    if (r) r.checked = true;
  }
  showImageProvider();
  if (k.provider && document.activeElement !== $("provider")) $("provider").value = k.provider;
  if (k.model && document.activeElement !== $("llmModel")) $("llmModel").value = k.model;
  showProvider();
  const mc = k.modelCheck, chip = $("kModel");
  if (!mc) { chip.textContent = "не перевірено"; chip.className = "chip"; chip.title = ""; }
  else if (mc.ok) { chip.textContent = "✓ відповідає: " + mc.answeredBy; chip.className = "chip ok"; chip.title = ""; }
  else { chip.textContent = "✗ не працює"; chip.className = "chip bad"; chip.title = mc.message || ""; }
  if (mc && !mc.ok && mc.message) $("modelHint").textContent = mc.message; else $("modelHint").textContent = "";
  loadModels();
  showKeysNeeded(k);
  showConnect(k);
}
// «Підключити …» opens the page where the key is; when the key works, the button is only a way back there.
function showConnect(k) {
  const of = { inworldKey: k.inworld, whitetoolsKey: k.whitetools || {}, anthropicKey: k.anthropic, cfAccount: k.cloudflare, flowUrl: k.flow || {} };
  document.querySelectorAll(".connect").forEach((b) => {
    const info = of[b.dataset.focus] || {}, done = Boolean(info.set && info.ok !== false);
    b.textContent = `${done ? "Відкрити" : "Підключити"} ${b.dataset.name} ↗`;
    b.classList.toggle("primary", !done);
    const chip = b.parentElement.querySelector("[data-svc-chip]");
    if (chip) setChip(chip, info);
  });
}
document.querySelectorAll(".connect").forEach((b) => (b.onclick = () => {
  const tile = b.closest(".svc");
  if (tile) pickService(tile.dataset.provider);
  window.open(b.dataset.site, "_blank", "noopener");
  $(b.dataset.focus).focus();
  $("says").innerHTML = ""; // only the last advice stays
  say(`Відкрив ${b.dataset.name} у браузері. ${b.dataset.tip} Потім натисніть «Зберегти і перевірити».`, "ok", 20000);
}));
function pickService(id) {
  if ($("provider").value === id) return;
  $("provider").value = id;
  onProviderChange();
}
document.querySelectorAll('input[name="textService"]').forEach((i) => (i.onchange = () => pickService(i.value)));
// Newcomers: what is still missing is shown on top, on the menu and on the step numbers.
function showKeysNeeded(k) {
  const p = k.provider || $("provider").value;
  const textKey = p === "inworld" ? k.inworld : p === "whitetools" ? k.whitetools : k.anthropic;
  const textOk = Boolean(textKey && textKey.set && textKey.ok !== false);
  const useFlow = (genTouched ? imageProv() : k.imageProvider || imageProv()) === "flow";
  const cfOk = useFlow
    ? Boolean(k.flow && k.flow.set && k.flow.ok !== false)
    : Boolean(k.cloudflare && k.cloudflare.set && k.cloudflare.ok !== false);
  const missing = [];
  // Red is only for a key that was entered and does not work; one that is not there yet is no mistake.
  const textBad = Boolean(!textOk && textKey && textKey.set);
  const picture = (useFlow ? k.flow : k.cloudflare) || {}, pictureBad = Boolean(!cfOk && picture.set);
  if (!textOk) missing.push(textBad ? "ключ для тексту не працює" : "ключ для тексту: він придумує кадри");
  if (!cfOk && useFlow) missing.push(pictureBad ? "Google Flow: " + (picture.message || "не працює") : "посилання на проєкт Google Flow: він малює");
  else if (!cfOk) missing.push(pictureBad ? "ключ Cloudflare не працює" : "ключ Cloudflare: він малює, безкоштовно");
  const bad = textBad || pictureBad;
  $("keysTitle").textContent = bad ? "Перевірте ключі." : "Для відео ще треба:";
  $("keysMissing").textContent = missing.length ? missing.join("; ") + "." : "";
  $("keysBanner").hidden = !missing.length;
  $("keysBanner").className = `banner ${bad ? "" : "plain"}`;
  $("keysLink").textContent = bad ? "Відкрити ключі" : "Підключити";
  $("keysLink").onclick = (e) => { e.preventDefault(); openTab(textOk ? "images" : "keys"); };
  $("keysDot").hidden = !textBad;
  $("genDot").hidden = !pictureBad;
  $("settingsDot").hidden = !bad;
  $("step1num").className = "stepnum " + (textOk ? "done" : "todo");
  $("step2num").className = "stepnum " + (cfOk ? "done" : "todo");
  $("step1num").textContent = textOk ? "✓" : "1";
  $("step2num").textContent = cfOk ? "✓" : "2";
}
async function loadModels() {
  const p = $("provider").value;
  if (p === "anthropic") return;
  try {
    const { models } = await api("/api/llm/models?provider=" + encodeURIComponent(p));
    if ($("provider").value !== p) return;
    $("llmModels").innerHTML = models.map((m) => `<option value="${esc(m)}"></option>`).join("");
  } catch {}
}

function settingsFromForm() {
  return {
    voice: $("voice").value || (current && current.settings.voice), voiceAuto,
    rate: Number($("rate").value), volume: Number($("volume").value),
    format: $("format").value, style: $("style").value, concurrency: Number($("concurrency").value),
    withAudio: $("withAudio").checked,
    withVideo: $("withVideo").checked, subtitles: $("subtitles").checked, layout: wideLayout,
    split: { mode: $("splitMode").value, min: Number($("splitMin").value), max: Number($("splitMax").value) }
  };
}

function fillSettings(s) {
  $("rate").value = s.rate; $("volume").value = s.volume; $("format").value = s.format;
  $("concurrency").value = s.concurrency; $("withAudio").checked = s.withAudio;
  $("withVideo").checked = s.withVideo !== false; $("subtitles").checked = s.subtitles === true;
  wideLayout = s.layout === "panels" ? "panels" : "full";
  $("splitMode").value = s.split.mode; $("splitMin").value = s.split.min; $("splitMax").value = s.split.max;
  voiceAuto = s.voiceAuto !== false;
  $("style").value = state.styles[s.style] ? s.style : "realistic";
  showStyle(); showShape();
  selectVoice(s.voice);
}
// Two pictures side by side fit only 16:9, so in other shapes there is nothing to choose.
let wideLayout = "full";
function showShape() {
  const wide = $("format").value === "horizontal";
  $("layout").disabled = !wide || !$("withVideo").checked;
  $("layout").value = wide ? wideLayout : "full";
}
// How many frames and minutes come out of the text, before anything is spent.
let estimateTimer = null, estimateSeq = 0;
function showEstimate() {
  clearTimeout(estimateTimer);
  const seq = ++estimateSeq, script = $("script").value;
  if ($("script").readOnly || !script.trim()) { $("estimate").hidden = true; return; }
  estimateTimer = setTimeout(async () => {
    try {
      const e = await api("/api/project/estimate", { script, settings: settingsFromForm() });
      if (seq !== estimateSeq) return;
      const cost = imageProv() === "flow" ? "" : e.frames <= e.free ? `картинки вкладаються в безкоштовний ліміт (≈ ${e.free} на день)` : `картинки ≈ $${e.cost.toFixed(2)}, безкоштовно ≈ ${e.free} на день`;
      $("estimate").textContent = [`Вийде ≈ ${countOf(e.frames, "кадр", "кадри", "кадрів")}`, `${lasting(e.seconds)} відео`, cost].filter(Boolean).join(" · ");
      $("estimate").hidden = !e.frames;
    } catch {}
  }, 350);
}

// The style can be changed until the project has its first picture.
function showStyle() {
  const fixed = Boolean(current && current.styleFixed);
  $("style").disabled = fixed;
  $("styleField").title = fixed ? "Картинки вже є, тому стиль цього проєкту не змінюється" : "";
  $("styleHint").textContent = !fixed && current && current.bibleStyle && current.bibleStyle !== $("style").value
    ? "Стиль змінено: після «Старт» біблія і промти напишуться заново." : "";
}

// «Авто» in the list of languages: the voice follows the language of the script. voiceLocale: whose voices are listed.
let voiceAuto = true, voiceLocale = "";

// «Авто» says which language the program understood; a line below appears only when something is wrong.
function showLanguage() {
  const language = current && current.language, voice = $("voice").value, fixed = Boolean(current && current.voiceFixed);
  const other = language && voice && voice.split("-")[0] !== language.code;
  const auto = $("voiceLang").querySelector('option[value="auto"]');
  auto.textContent = language ? `Авто: ${language.name}` : "Авто";
  auto.disabled = fixed && !voiceAuto;
  $("voiceLang").value = voiceAuto ? "auto" : voiceLocale;
  $("voiceLang").title = voiceAuto ? "Голос підбирається за мовою сценарію" : "";
  $("voice").title = fixed ? "Озвучка вже почата: інший голос прочитає тільки рядки, яких ще немає" : "";
  $("langHint").className = other ? "hint warn" : "hint";
  $("langHint").textContent = other ? `Мова сценарію: ${language.name}, а голос — іншої мови.`
    : current && !language ? "Мову сценарію не вдалося визначити — прочитає вибраний голос." : "";
}
// Picking a voice by hand: of the script's language — it is remembered for new projects in that language;
// of another language — the program keeps it and stops choosing for this project.
function voicePicked() {
  const voice = $("voice").value, language = current && current.language;
  const same = !language || voice.split("-")[0] === language.code;
  if (!same) voiceAuto = false;
  if (same) api("/api/voice", { voice }).catch(() => {});
  showLanguage();
}
// «Авто»: the save that follows brings back the voice the program chose.
function languagePicked() {
  const picked = $("voiceLang").value;
  voiceAuto = picked === "auto";
  if (voiceAuto) return showLanguage();
  voiceLocale = picked;
  fillVoices();
  voicePicked();
}

function selectVoice(name) {
  const v = voices.find((x) => x.name === name);
  if (v) { voiceLocale = v.locale; fillVoices(); $("voice").value = name; }
  else { $("voice").innerHTML = `<option value="${esc(name)}">${esc(shortVoice(name))}</option>`; }
  showLanguage();
}
// "en-US-AndrewMultilingualNeural" -> "Andrew (багатомовний)".
function shortVoice(name) {
  const short = String(name).split("-").pop().replace(/Neural$/, "");
  return /Multilingual$/.test(short) ? short.replace(/Multilingual$/, " (багатомовний)") : short;
}
// The languages used most come first, then their other variants, then all the rest by name.
const MAIN_LANGS = ["uk-UA", "en-US", "en-GB", "pl-PL", "de-DE", "es-ES", "fr-FR"];
function languageOptions(langs) {
  let names = null;
  try { names = new Intl.DisplayNames(["uk"], { type: "language", languageDisplay: "standard" }); } catch {}
  const label = (l) => {
    let t = l;
    try { t = (names && names.of(l)) || l; } catch {}
    return t === l ? l : `${t.charAt(0).toUpperCase()}${t.slice(1)} — ${l}`;
  };
  const byName = (a, b) => label(a).localeCompare(label(b), "uk");
  const main = MAIN_LANGS.filter((l) => langs.includes(l));
  const rest = langs.filter((l) => !main.includes(l));
  const near = ["en", "es", "fr"].flatMap((p) => rest.filter((l) => l.split("-")[0] === p).sort(byName));
  const other = rest.filter((l) => !near.includes(l)).sort(byName);
  return [["Основні", main], ["Інші варіанти: англійська, іспанська, французька", near], ["Інші мови", other]]
    .filter(([, list]) => list.length)
    .map(([title, list]) => `<optgroup label="${title}">${list.map((l) => `<option value="${l}">${esc(label(l))}</option>`).join("")}</optgroup>`)
    .join("");
}
function fillVoices() {
  const mine = voices.filter((v) => v.locale === voiceLocale);
  $("voice").innerHTML = [["Чоловічі", mine.filter((v) => v.gender !== "Female")], ["Жіночі", mine.filter((v) => v.gender === "Female")]]
    .filter(([, list]) => list.length)
    .map(([title, list]) => `<optgroup label="${title}">${list.map((v) => `<option value="${v.name}">${esc(shortVoice(v.name))}</option>`).join("")}</optgroup>`)
    .join("");
}

function scriptInfo() {
  const n = $("script").value.trim().length, rows = ($("script").readOnly && current && current.check && current.check.rows.length) || 0;
  $("scriptInfo").textContent = [rows && countOf(rows, "рядок", "рядки", "рядків"), n && countOf(n, "символ", "символи", "символів")].filter(Boolean).join(" · ");
}

function lockScript(locked) {
  $("script").readOnly = locked;
  for (const id of ["splitMode", "splitMin", "splitMax"]) $(id).disabled = locked;
  $("script").title = locked ? "Текст уже розбито на рядки. Для іншого тексту додайте новий проєкт" : "";
  scriptInfo(); showEstimate();
  // What there is nothing to see in yet is not shown.
  const begun = Boolean(current && current.started) || isOpenLive();
  $("barsBox").hidden = $("verify").hidden = !begun;
  for (const name of ["check", "bible"]) document.querySelector(`.tabs [data-tab="${name}"]`).hidden = !begun;
  if (!begun && ["check", "bible"].includes(openedTab())) openTab("project");
  if (!begun && ["check", "bible"].includes(lastTab.video)) lastTab.video = "project";
}

let openSeq = 0; // only the last clicked project may fill the form
async function openProject(name) {
  const seq = ++openSeq;
  const opened = await api(`/api/project?name=${encodeURIComponent(name)}`);
  if (seq !== openSeq) return;
  current = opened; dirty = false;
  $("projectName").readOnly = true; $("saveTyped").hidden = $("makeTyped").hidden = true;
  $("projectName").value = current.name;
  showProjectFolder(current.dir, !current.started);
  $("script").value = current.script;
  fillSettings(current.settings);
  lockScript(current.started);
  $("bible").textContent = current.bibleText || "Ще немає.";
  showSheets(current.sheets);
  showCheck(current.check, current.prompts);
  showLanguage();
  // The stage cards show what the opened project already has; for the one being made they go on live.
  const rows = (current.check && current.check.rows) || [];
  const count = (k) => rows.filter((r) => r[k]).length;
  setBar("lines", rows.length, rows.length);
  setBar("bible", current.bibleText ? 1 : 0, 1);
  setBar("prompts", count("prompt"), rows.length);
  setBar("audio", count("audio"), rows.length);
  setBar("image", count("image"), rows.length);
  setBar("video", current.video ? 1 : 0, 1);
  if (isOpenLive()) {
    lockScript(true);
    for (const [s, p] of Object.entries(live.stages)) setBar(s, p.done, p.total);
  }
  $("openVideo").disabled = !current.video;
}

let folderTimer = null;
let chosenFolder = ""; // picked for a pasted text that is not a project yet
function showProjectFolder(dir, free) {
  $("projectFolder").value = dir || "";
  $("projectPick").disabled = !free;
}
async function showFolder() {
  if (current) return;
  const name = $("projectName").value.trim();
  try {
    const { dir } = await api("/api/project/folder", { name: name || "Назва проєкту", folder: chosenFolder });
    if (!current && $("projectName").value.trim() === name) showProjectFolder(dir, true);
  } catch { showProjectFolder(chosenFolder, true); }
}
$("projectPick").onclick = async () => {
  try {
    const { dir } = await api("/api/pick-folder", { from: $("projectFolder").value });
    if (!dir) return;
    if (!current) { chosenFolder = dir; return await showFolder(); }
    await saveCurrent();
    const moved = await api("/api/project/move", { name: current.name, folder: dir });
    current.dir = moved.dir; showProjectFolder(moved.dir, true);
  } catch (e) { say(e.message); }
};

// The common folder for everything new.
function showBase(f) {
  $("baseFolder").value = f.base;
  $("baseStandard").hidden = !f.own;
  $("baseHint").textContent = f.own ? "" : "Стандартно: папка «Студія» на робочому столі.";
  if (!current) showFolder();
}
const saveBase = async (base) => { try { showBase(await api("/api/folder", { base })); say("Нові папки створюватимуться тут:\n" + $("baseFolder").value, "ok"); } catch (e) { say(e.message); onTab.look(); } };
onTab.look = async () => { try { showBase(await api("/api/folder")); } catch (e) { say(e.message); } };
$("baseFolder").onchange = () => saveBase($("baseFolder").value);
$("baseStandard").onclick = () => saveBase("");
$("basePick").onclick = async () => {
  try { const { dir } = await api("/api/pick-folder", { from: $("baseFolder").value }); if (dir) await saveBase(dir); } catch (e) { say(e.message); }
};

function newProject() {
  openSeq += 1;
  selected = ""; renderProjects();
  current = null; dirty = false;
  $("projectName").readOnly = false; $("saveTyped").hidden = $("makeTyped").hidden = false;
  chosenFolder = "";
  $("projectName").value = ""; $("script").value = "";
  fillSettings(state.defaults); lockScript(false);
  $("bible").textContent = "Ще немає.";
  showSheets([]);
  showCheck(null);
  resetBars();
  showLanguage();
  $("openVideo").disabled = true;
  showFolder();
}

const mark = (v) => v === null ? "—" : v ? '<span class="y">✓</span>' : '<span class="x">✗</span>';

function showSheets(list = []) {
  $("sheetsBox").hidden = !list.length;
  const name = encodeURIComponent($("projectName").value), t = Date.now();
  $("sheets").innerHTML = list.map((s) => `<figure><img loading="lazy" src="/sheet/${name}/${esc(s.key)}.jpg?t=${t}" alt=""><figcaption>${esc(s.name)} — ${esc(s.label)}</figcaption></figure>`).join("");
}

function showCheck(check, prompts = {}) {
  const v = $("verdict");
  const tbody = $("table").querySelector("tbody");
  $("problems").innerHTML = "";
  if (!check) { v.className = ""; v.textContent = ""; tbody.innerHTML = ""; if ($("modelsUsed")) $("modelsUsed").textContent = ""; return; }
  v.className = check.ok ? "ok" : "bad";
  v.textContent = check.ok
    ? `ВСЕ СХОДИТЬСЯ ✓ ${check.total} рядків: у кожного є промт${check.rows.some((r) => r.audio !== null) ? ", mp3" : ""} і кадр з тим самим номером.`
    : `Є ПРОБЛЕМИ ✗ (рядків: ${check.total})`;
  $("problems").innerHTML = check.problems.map((p) => `<li>${esc(p)}</li>`).join("");
  const name = encodeURIComponent($("projectName").value);
  const t = Date.now();
  tbody.innerHTML = check.rows.map((r) => {
    const p = prompts[r.n] ? `<div class="prompt">${esc(prompts[r.n].prompt)}</div>` : "";
    const img = r.image ? `<img loading="lazy" src="/file/${name}/media/${r.n}.jpg?t=${t}">` : "";
    const play = r.audio ? `<button onclick="new Audio('/file/${name}/audio/${r.n}.mp3?t=${t}').play()">▶</button>` : "";
    return `<tr><td class="n">${r.n}</td><td>${esc(r.text)}${p}</td><td class="c">${mark(r.prompt)}</td><td class="c">${mark(r.audio)} ${play}</td><td class="c">${mark(r.image)}</td><td>${img}</td></tr>`;
  }).join("");
}

const isOpenLive = () => Boolean(running && current && current.name === live.project);

function setRun(state) {
  running = state.running; live.project = state.project; live.queue = state.queue || [];
  live.halted = state.halted || ""; live.pauses = state.pauses || {};
  $("stop").hidden = !running;
  renderProjects();
  showQueueBanner();
  showBusy("video", state);
}

// Two reasons to speak: the queue stands still and waits for the user, or the work is paused and goes on by itself.
function showQueueBanner() {
  const pause = Object.values(live.pauses)[0];
  const halted = !running && live.queue.length > 0;
  $("queueBanner").hidden = !halted && !pause;
  $("queueClear").hidden = !halted;
  if (halted) {
    $("queueTitle").textContent = `Черга чекає (${live.queue.length}).`;
    $("queueWhy").textContent = live.halted;
    $("queueGo").textContent = "Продовжити";
  } else if (pause) {
    $("queueTitle").textContent = `Пауза до ${clock(pause.until)}.`;
    $("queueWhy").textContent = `${pause.reason} Далі продовжу сам.`;
    $("queueGo").textContent = "Продовжити зараз";
  }
}

function setBar(stage, done, total) {
  const bar = document.querySelector(`.bar[data-stage="${stage}"]`);
  if (!bar) return;
  bar.querySelector(".num").textContent = stage === "bible" ? (done ? "готова" : "—")
    : stage === "video" && !isOpenLive() ? (done ? "готове" : "—") : total ? `${done} / ${total}` : "—";
  bar.querySelector(".fill").style.width = total ? `${Math.round((done / total) * 100)}%` : "0";
}
function resetBars() { for (const s of ["lines", "bible", "prompts", "audio", "image", "video"]) setBar(s, 0, 0); }

function addLog(line) {
  const el = $("log");
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.textContent += line + "\n";
  if (atBottom) el.scrollTop = el.scrollHeight;
}

function connect() {
  const es = new EventSource("/api/events");
  es.onmessage = async (e) => {
    const ev = JSON.parse(e.data);
    document.dispatchEvent(new CustomEvent("studio", { detail: ev })); // «Озвучка» and «Картинки» listen too
    if (ev.type === "hello") {
      $("log").textContent = ""; (ev.log || []).forEach(addLog);
      live.stages = { ...ev.run.progress };
      setRun(ev.run);
      if (isOpenLive()) await openProject(current.name);
    }
    if (ev.type === "start") {
      live.stages = {}; delete failed[ev.run.project];
      if (ev.first) $("log").textContent = "";
      setRun(ev.run);
      if (isOpenLive()) { lockScript(true); $("projectPick").disabled = true; }
    }
    if (ev.type === "log") addLog(ev.line);
    if (ev.type === "progress") {
      live.stages[ev.stage] = { done: ev.done, total: ev.total };
      if (isOpenLive()) setBar(ev.stage, ev.done, ev.total);
      showLive();
    }
    if (ev.type === "state") setRun(ev.run);
    if (ev.type === "pause") { live.pauses = ev.pauses; showQueueBanner(); showLive(); }
    if (ev.type === "imported") refreshProjects().catch(() => {});
    if (ev.type === "update") updateText(`${ev.percent}%`);
    if (ev.type === "remote" && openedTab() === "ai") loadRemote();
    if (ev.type === "trouble") showTroubleCount(ev.unseen);
    if (ev.type === "end") {
      if (ev.error && !ev.stopped) failed[ev.project] = ev.error;
      await saveCurrent();
      await refreshProjects();
      if (current && current.name === ev.project) await openProject(ev.project);
      const made = state.projects.find((p) => p.name === ev.project);
      if (ev.error && !ev.stopped) tellDone(`«${ev.project}» зупинилось: ${ev.error}`, "bad");
      else if (ev.ok && made) {
        const video = /відео/.test(made.status.text);
        tellDone(`${video ? "Відео готове" : "Готово"}: «${ev.project}».`, "ok", { label: video ? "Дивитися" : "Відкрити папку", go: () => api(video ? "/api/open-video" : "/api/open", { name: ev.project }).catch((e) => say(e.message)) });
      } else if (!ev.stopped) tellDone(`«${ev.project}»: дечого бракує. Натисніть «Старт» ще раз: зробиться тільки це.`, "bad");
    }
  };
  es.onerror = () => { es.close(); setTimeout(connect, 2000); };
}

async function refreshProjects() {
  state = await api("/api/state");
  if (!state.projects.some((p) => p.name === selected)) selected = "";
  renderProjects();
  showKeys(state.keys);
  showTroubleCount(state.unseen);
}

// ---------- «Помилки» ----------
const TROUBLE_KINDS = { error: "Помилка", pause: "Пауза", fixed: "Виправлено", stop: "Зупинка", done: "Готово" };
function showTroubleCount(n) {
  if (n && openedTab() === "troubles") { loadTroubles(); return; } // already being looked at
  $("troubleCount").hidden = !n; $("troubleCount").textContent = n > 99 ? "99+" : n;
}
async function loadTroubles() {
  const { entries } = await api("/api/troubles");
  // The same trouble with many pictures is one line: «картинка 12, 45, 46».
  const groups = [];
  for (const e of entries) {
    const m = /^(\D+?)\s*(\d+)$/.exec(e.what), name = m ? m[1] : e.what, g = groups[groups.length - 1];
    if (g && g.kind === e.kind && g.project === e.project && g.name === name && g.text === e.text && g.day === e.at.slice(0, 10)) { g.count += 1; g.to = e.at; if (m) g.numbers.push(m[2]); }
    else groups.push({ ...e, name, numbers: m ? [m[2]] : [], count: 1, day: e.at.slice(0, 10), to: e.at });
  }
  let day = "";
  $("troubleList").innerHTML = groups.reverse().map((g) => {
    const title = g.day === day ? "" : `<div class="trday">${esc(new Date(g.day + "T12:00").toLocaleDateString("uk-UA", { weekday: "long", day: "numeric", month: "long" }))}</div>`;
    day = g.day;
    const from = g.at.slice(11, 16), to = g.to.slice(11, 16);
    const shown = g.numbers.slice(0, 40).join(", ") + (g.numbers.length > 40 ? "…" : "");
    const times = g.count > 1 ? ` · ×${g.count}` : "";
    return `${title}<div class="trouble ${g.kind}"><span class="when">${from === to ? from : `${from}–${to}`}</span><span class="kind">${TROUBLE_KINDS[g.kind]}</span><span class="what"><b>${esc(g.project)}</b> · ${esc(`${g.name} ${shown}`.trim())}${times}<br>${esc(g.text)}</span></div>`;
  }).join("") || '<p class="hint">Помилок не було.</p>';
  $("troubleCount").hidden = true;
  await api("/api/troubles/seen", {});
}

// ---------- the projects panel: click a project to choose it, the buttons above act on the chosen one ----------

let selected = "";
const live = { project: "", stages: {}, queue: [], halted: "", pauses: {} }; // the project being made now and those waiting
const failed = {}; // project -> why its last run in this window stopped

function liveStatus() {
  const s = live.stages, pause = Object.values(live.pauses)[0];
  if (pause) return { text: `пауза до ${clock(pause.until)}: ${pause.reason}`, paused: true };
  if (!s.lines) return { text: "ділю текст на рядки" };
  if (!s.bible) return { text: "пишу біблію світу" };
  if (!s.prompts) return { text: "пишу промти" };
  const now = (s.video ? [["video", "монтую відео"]] : [["audio", "озвучка"], ["image", "картинки"]])
    .filter(([k]) => s[k] && s[k].done < s[k].total);
  if (s.check && s.check.done < s.check.total) return { text: `перевіряю картинки ${s.check.done} / ${s.check.total}`, part: s.check.done / s.check.total };
  if (!now.length) return { text: "перевіряю" };
  const sum = (field) => now.reduce((n, [k]) => n + s[k][field], 0);
  return { text: now.map(([k, label]) => `${label} ${s[k].done} / ${s[k].total}`).join(" · "), part: sum("done") / sum("total") };
}

// Only the green line changes while a project is being made, the list itself stays as it is.
function showLive() {
  const row = document.querySelector("#projectList .live");
  if (!row) return;
  const now = liveStatus();
  row.classList.toggle("paused", Boolean(now.paused));
  row.querySelector(".st").textContent = now.text;
  row.querySelector(".fill").style.width = `${Math.round((now.part || 0) * 100)}%`;
}

function renderProjects() {
  const list = (state && state.projects) || [];
  $("removeAsk").hidden = true;
  $("removeProject").disabled = !selected || (running && selected === live.project);
  showStart();
  if (!list.length) { $("projectList").innerHTML = '<div class="empty"><b>Список порожній</b>Додайте сценарії .txt — по одному або кілька одразу</div>'; return; }
  $("projectList").replaceChildren(...list.map((p) => {
    const row = document.createElement("button");
    const isLive = running && p.name === live.project;
    const place = live.queue.indexOf(p.name) + 1;
    const error = !isLive && !place && failed[p.name];
    const status = error ? "зупинилось: " + error : place ? `в черзі: ${place}` : p.status.text;
    row.className = `projrow ${isLive ? "live" : place ? "queued" : error ? "failed" : p.status.state}`;
    row.setAttribute("aria-pressed", String(p.name === selected));
    row.innerHTML = `<span class="dot"></span><span class="nm">${esc(p.name)}</span><span class="st">${esc(status + (p.language ? " · " + p.language.name : ""))}</span>` +
      (isLive ? '<span class="track"><span class="fill"></span></span>' : "");
    row.onclick = () => chooseProject(p.name);
    return row;
  }));
  showLive();
}

// «Старт» makes the chosen project; while another one is being made it puts the chosen one in the queue.
const canRun = (p) => p.hasText && p.status.state !== "ready" && !live.queue.includes(p.name) && !(running && p.name === live.project);
function showStart() {
  const queued = live.queue.includes(selected), isLive = running && selected === live.project;
  $("start").textContent = queued ? "✕ З черги" : running && !isLive ? "▶ У чергу" : "▶ Старт";
  $("start").disabled = isLive;
  const all = ((state && state.projects) || []).filter(canRun);
  $("startAll").textContent = all.length ? `▶ Усі по черзі (${all.length})` : "▶ Усі по черзі";
  $("startAll").disabled = !all.length;
  $("startAll").hidden = ((state && state.projects) || []).length < 2;
  $("startAll").title = all.length ? "Незакінчені проєкти зі списку, згори вниз: " + all.map((p) => p.name).join(", ") : "Незакінчених проєктів немає";
}

// Pasted text that is not a project yet would be lost.
const mayLeaveForm = async () => Boolean(current) || !$("script").value.trim() || ask("Вставлений текст ще не додано в список. Відкинути його?", "Відкинути");

async function chooseProject(name) {
  if (!(await mayLeaveForm())) return;
  selected = name; renderProjects();
  const row = document.querySelector('#projectList [aria-pressed="true"]');
  if (row) row.focus();
  try { await saveCurrent(); await openProject(name); } catch (e) { say(e.message); }
}

// Changes of an opened project are kept by themselves, so any number of projects can be set up one after another.
let dirty = false, saveTimer = null;
async function saveCurrent() {
  clearTimeout(saveTimer);
  if (!dirty || !current) return;
  dirty = false;
  const saving = current;
  try {
    const saved = await api("/api/project/save", { name: saving.name, script: $("script").value, settings: settingsFromForm() });
    if (!saved.ok || current !== saving) return;
    const was = saving.language ? saving.language.code : "", now = saved.language ? saved.language.code : "";
    saving.language = saved.language;
    // Changed again meanwhile: the next save brings the answer.
    if (!dirty && voiceAuto && saved.voice !== $("voice").value) selectVoice(saved.voice);
    showLanguage();
    if (was !== now) {
      const row = state.projects.find((p) => p.name === saving.name);
      if (row) { row.language = saved.language; renderProjects(); }
    }
  } catch (e) { addLog("Не вдалося зберегти зміни проєкту: " + e.message); }
}
for (const id of ["sec-script", "sec-media", "sec-video", "sec-more"]) for (const type of ["input", "change"]) {
  $(id).addEventListener(type, () => { if (!current) return; dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(saveCurrent, 300); });
}

// Every file becomes a project in the list. Settings: those on the screen when no project is chosen, else the standard ones.
async function addScripts(files) {
  const scripts = files.filter((f) => /\.txt$/i.test(f.name));
  if (!scripts.length) return say("Потрібні текстові файли .txt");
  const settings = { ...(current ? state.defaults : settingsFromForm()), voiceAuto: true };
  const problems = [];
  let first = "";
  for (const f of scripts.reverse()) { // the newest project is on top of the list, so the first file goes last
    try {
      // In the program window the page learns where the file lies: the project is made next to it.
      const scriptPath = window.studioFiles ? window.studioFiles.pathFor(f) : "";
      const added = await api("/api/project/add", { fileName: f.name, script: await f.text(), scriptPath, settings });
      first = added.name;
    } catch (e) { problems.push(`${f.name}: ${e.message}`); }
  }
  if (first) await showAdded(first);
  if (problems.length) say("Не додано:\n" + problems.join("\n"));
}
async function showAdded(name) {
  await refreshProjects();
  // Pasted text that is not added yet stays on the screen.
  if (!current && $("script").value.trim()) return;
  openTab("project");
  await chooseProject(name);
}

async function init() {
  await refreshProjects();
  const FOR = { horizontal: "YouTube", vertical: "Shorts, Reels, TikTok", square: "квадрат" };
  $("format").innerHTML = ["horizontal", "vertical", "square"].map((k) => `<option value="${k}">${(/\d+:\d+/.exec(state.formats[k]) || [k])[0]} — ${FOR[k]}</option>`).join("");
  $("style").innerHTML = Object.entries(state.styles).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  fillSettings(state.defaults); // the voice list takes a second: a script dropped meanwhile must not get empty settings
  try {
    voices = (await api("/api/voices")).voices;
    const langs = [...new Set(voices.map((v) => v.locale))].sort();
    $("voiceLang").innerHTML = '<option value="auto">Авто</option>' + languageOptions(langs);
  } catch (e) { addLog("Не вдалося завантажити список голосів: " + e.message); }
  selected = state.run.running && state.run.project ? state.run.project : state.projects.length ? state.projects[0].name : "";
  if (selected) { renderProjects(); await openProject(selected); }
  else newProject();
  connect();
  api("/api/keys/check").then(showKeys).catch(() => {});
}

$("provider").onchange = onProviderChange;
let genTouched = false; // the user ticked another maker and has not saved yet
document.querySelectorAll('input[name="imageProvider"]').forEach((r) => (r.onchange = () => {
  genTouched = true;
  showImageProvider();
  if (lastKeys) showKeysNeeded({ ...lastKeys, imageProvider: imageProv() });
}));
$("openFlow").onclick = async () => {
  try {
    await api("/api/flow/open", { url: $("flowUrl").value.trim() });
  } catch (e) { say(e.message); }
};
// How long 100 pictures take with the chosen number of Flow tabs (~25 s per picture in one tab).
function showFlowSpeed() {
  const n = (Number($("flowTabs").value) || 1) * (Number($("flowPerTab").value) || 1);
  const gap = Math.max(0, Number($("flowGap").value) || 0);
  // A new prompt goes out at most every `gap` seconds, and at most n are in progress (~25 s each).
  const perPicture = Math.max(gap, 25 / n);
  $("flowSpeed").textContent = `Одночасно до ${n} промт(ів), новий — не частіше ніж раз на ${gap} с. 100 картинок ≈ ${Math.max(1, Math.round((100 * perPicture) / 60))} хв. Зберігається кнопкою «Зберегти і перевірити».`;
}
$("flowTabs").onchange = showFlowSpeed;
$("flowPerTab").onchange = showFlowSpeed;
$("flowGap").oninput = showFlowSpeed;
// Coming back from the Flow window after signing in: the chip shows the sign-in.
async function refreshFlowChip() {
  if (!lastKeys || imageProv() !== "flow") return;
  try { const { flow } = await api("/api/flow/status"); showKeys({ ...lastKeys, flow }); } catch {}
}
window.addEventListener("focus", refreshFlowChip);
async function newFromClipboard() {
  if (!(await mayLeaveForm())) return;
  await saveCurrent();
  newProject();
  $("script").value = await copiedText();
  textChanged(); $("script").focus();
}
$("newProject").onclick = () => { openTab("project"); newFromClipboard().catch((e) => say(e.message)); };
function textChanged() { scriptInfo(); showEstimate(); }
// Pasted text becomes a project. Returns false if something is missing.
async function addTyped() {
  const name = $("projectName").value.trim();
  if (!$("script").value.trim()) { say("Вставте текст сценарію."); $("script").focus(); return false; }
  const added = await api("/api/project/add", { fileName: name, script: $("script").value, settings: settingsFromForm(), folder: chosenFolder });
  $("script").value = ""; // it is a project now
  await showAdded(added.name);
  return true;
}
$("makeTyped").onclick = () => $("start").click();
$("saveTyped").onclick = () => addTyped().catch((e) => say(e.message));
$("voiceLang").onchange = languagePicked;
$("style").onchange = showStyle;
$("voice").onchange = voicePicked;
$("script").oninput = textChanged;
for (const id of ["splitMode", "splitMin", "splitMax", "rate"]) $(id).addEventListener("change", showEstimate);
$("format").onchange = () => {
  showShape(); showEstimate();
  // Short vertical videos are mostly watched without sound.
  if ($("format").value === "vertical" && !$("subtitles").checked) {
    $("subtitles").checked = true;
    say("Для вертикального відео ввімкнув субтитри. Не треба — вимкніть у блоці «Відео».", "ok", 7000);
  }
};
$("layout").onchange = () => { wideLayout = $("layout").value; };
$("withVideo").onchange = showShape;
$("keepVideo").onclick = async () => {
  try { await keepStandard("video", settingsFromForm()); say("Нові відео починатимуться з цих налаштувань. Змінити: «Налаштування» → «Стандартні».", "ok"); } catch (e) { say(e.message); }
};
$("addScripts").onclick = () => $("fileInput").click();
$("fileInput").onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (files.length) await addScripts(files);
};
onFiles.video = addScripts;

// «Ключі» and «Генератори картинок» save together: one .env, one check.
async function saveAll(btn) {
  const body = {
    provider: $("provider").value, model: $("llmModel").value.trim(),
    anthropic: $("anthropicKey").value, inworld: $("inworldKey").value, whitetools: $("whitetoolsKey").value,
    cfAccount: $("cfAccount").value, cfToken: $("cfToken").value,
    imageProvider: imageProv(), flowUrl: $("flowUrl").value.trim(), flowTabs: Number($("flowTabs").value), flowPerTab: Number($("flowPerTab").value), flowGap: $("flowGap").value, flowModel: $("flowModel").value, flowSheets: $("flowSheets").checked
  };
  btn.disabled = true; btn.textContent = "Перевіряю…";
  try {
    const r = await api("/api/keys", body);
    genTouched = false;
    showKeys(r.status);
    for (const id of ["anthropicKey", "inworldKey", "whitetoolsKey", "cfAccount", "cfToken"]) $(id).value = "";
  }
  catch (e) { say(e.message); }
  finally { btn.disabled = false; btn.textContent = "Зберегти і перевірити"; }
}
$("saveKeys").onclick = () => saveAll($("saveKeys"));
$("saveImages").onclick = () => saveAll($("saveImages"));

$("preview").onclick = async () => {
  $("preview").disabled = true;
  try {
    const firstLine = $("script").value.split(/[\n.!?]/).map((s) => s.trim()).find(Boolean);
    $("player").src = await sample($("voice").value, { rate: Number($("rate").value), volume: Number($("volume").value), text: firstLine }); $("player").play();
  } catch (e) { say("Не вдалося озвучити: " + e.message); }
  finally { $("preview").disabled = false; }
};

$("start").onclick = async () => {
  try {
    if (live.queue.includes(selected)) return await api("/api/queue/remove", { name: selected });
    if (!current && !(await addTyped())) return;
    await saveCurrent();
    await api("/api/queue", { names: [current.name], first: true });
  } catch (e) { say(e.message); }
};
$("startAll").onclick = async () => {
  const names = state.projects.filter(canRun).map((p) => p.name);
  if (!(await ask(`Зробити по черзі (${names.length}):\n\n${names.map((n, i) => `${i + 1}. ${n}`).join("\n")}`, "Старт"))) return;
  try { await saveCurrent(); await api("/api/queue", { names }); } catch (e) { say(e.message); }
};
$("stop").onclick = () => api("/api/stop", {});
$("queueGo").onclick = () => api("/api/queue/continue", {}).catch((e) => say(e.message));
$("queueClear").onclick = () => api("/api/stop", {}).catch((e) => say(e.message));
$("openTroubles").onclick = () => api("/api/troubles/open", {}).catch((e) => say(e.message));
$("clearTroubles").onclick = async () => {
  if (!(await ask("Почати новий список? Старий залишиться файлом у папці «журнал».", "Почати"))) return;
  try { await api("/api/troubles/clear", {}); await loadTroubles(); } catch (e) { say(e.message); }
};
$("verify").onclick = async () => {
  const name = $("projectName").value.trim(); if (!name) return;
  openTab("check");
  if (!current) return;
  try { await saveCurrent(); await openProject(name); } catch (e) { say(e.message); }
};
$("openFolder").onclick = () => { const name = $("projectName").value.trim(); if (name) api("/api/open", { name }); else say("Вкажіть назву проєкту."); };
// «Видалити» acts on the chosen project and asks once more, saying what happens to its files.
$("removeProject").onclick = () => {
  const p = state.projects.find((x) => x.name === selected);
  if (!p) return;
  $("removeText").textContent = [
    `Видалити проєкт «${p.name}»?`,
    p.external ? `Він зникне зі списку, а папка з файлами залишиться: ${p.external}.` : "",
    p.own ? `Папка ${p.own} (${p.files ? `файлів: ${p.files}` : "порожня"}) перейде в Кошик.` : ""
  ].filter(Boolean).join(" ");
  $("removeAsk").hidden = false;
  $("removeNo").focus();
};
$("removeNo").onclick = () => { $("removeAsk").hidden = true; $("removeProject").focus(); };
$("removeYes").onclick = async () => {
  const name = selected;
  $("removeYes").disabled = true;
  try {
    await api("/api/project/remove", { name });
    delete failed[name];
    await refreshProjects();
    newProject();
  } catch (e) { say(e.message); }
  finally { $("removeYes").disabled = false; }
};
$("openVideo").onclick =() => api("/api/open-video", { name: $("projectName").value.trim() }).catch((e) => say(e.message));
$("openMontage").onclick = () => api("/api/open-montage", {});
$("projectName").addEventListener("input", () => { clearTimeout(folderTimer); folderTimer = setTimeout(showFolder, 300); });

onTab.troubles = () => loadTroubles().catch((e) => addLog("Не вдалося відкрити список помилок: " + e.message));
document.querySelectorAll('a[href^="#sec-"]').forEach((a) => (a.onclick = (e) => {
  e.preventDefault();
  openTab(document.querySelector(a.getAttribute("href")).closest(".tab").dataset.tab);
}));

// ---------- «Claude і GPT» ----------
// One address and one password for both: a card for Claude and a card for ChatGPT.
const linkCards = [...document.querySelectorAll("[data-link]")];
const partOf = (card, name) => card.querySelector(`[data-r="${name}"]`);
const HIDDEN_PASSWORD = "прихований: показується тільки після створення";
let rWant = null, rNote = "", rBad = false; // rWant: the card whose button was pressed, Tailscale is not ready yet
function showRemote(r) {
  const on = r.enabled;
  if (on) { rWant = null; rNote = ""; }
  rBad = on && r.reach === "bad";
  $("rShared").hidden = !on;
  for (const card of linkCards) {
    const a = (name) => partOf(card, name), app = r.apps.find((x) => x.name === card.dataset.link);
    a("get").hidden = on; a("copyUrl").hidden = !on; a("passLine").hidden = !on;
    a("chip").textContent = !on ? "не підключено" : rBad ? "✗ адреса не відповідає" : app ? `✓ підключено${app.seen ? `, ${clock(app.seen)}` : ""}` : "адреса готова";
    a("chip").className = `chip ${rBad ? "bad" : on && app ? "ok" : ""}`;
    a("url").textContent = on ? r.url : "Тут буде адреса вашої Студії"; a("url").classList.toggle("empty", !on);
    a("pass").textContent = r.password || HIDDEN_PASSWORD; a("pass").classList.toggle("empty", !r.password);
    a("copyPass").hidden = !r.password;
    a("note").innerHTML = on ? { ok: "✓ Адреса відповідає з інтернету.", wait: "Перевіряю адресу. Перший раз це може тривати кілька хвилин.", bad: "Адреса не відповідає. Перевірте, чи ввімкнений Tailscale, потім вимкніть і ввімкніть доступ." }[r.reach] || "" : card === rWant ? rNote : "";
  }
}
async function loadRemote() { try { showRemote(await api("/api/remote")); } catch (e) { say(e.message); } }
const tailscaleLink = (href, text) => `<a class="linkbtn" target="_blank" rel="noopener" href="${esc(href)}">${text}</a>`;
async function getAddress(pressed) {
  const buttons = linkCards.map((c) => partOf(c, "get"));
  if (buttons[0].disabled) return;
  buttons.forEach((b) => { b.disabled = true; b.textContent = "Готую адресу…"; });
  try {
    let r = await api("/api/remote");
    if (!r.enabled && !r.tailscale.installed) {
      rNote = `Адресу дає безкоштовна програма Tailscale, на цьому комп'ютері її немає. ${tailscaleLink("https://tailscale.com/download/windows", "Встановіть її")}, увійдіть у свій акаунт і поверніться сюди: адреса з'явиться сама.`;
      if (pressed) window.open("https://tailscale.com/download/windows", "_blank", "noopener");
    } else if (!r.enabled && !r.tailscale.signedIn) {
      rNote = "Відкрийте Tailscale (значок біля годинника), увійдіть у свій акаунт і поверніться сюди: адреса з'явиться сама.";
    } else if (!r.enabled) {
      r = await api("/api/remote/enable", {});
      if (r.approve) {
        rNote = `Tailscale просить один раз дозволити доступ. ${tailscaleLink(r.approve, "Відкрийте цю сторінку")}, підтвердьте і поверніться сюди: адреса з'явиться сама.`;
        if (pressed) window.open(r.approve, "_blank", "noopener");
      }
    }
    showRemote(r);
  } catch (e) { rWant = null; say(e.message); } finally { buttons.forEach((b) => { b.disabled = false; b.textContent = "Отримати адресу"; }); }
}
// Back from the installer or from the Tailscale page: go on without another press.
window.addEventListener("focus", () => { if (rWant && openedTab() === "ai") getAddress(false); });
$("rStop").onclick = async () => {
  if (!(await ask("Вимкнути доступ з інтернету? Claude і ChatGPT більше не зможуть працювати зі Студією. Пароль зникне.", "Вимкнути"))) return;
  try { showRemote(await api("/api/remote/disable", {})); } catch (e) { say(e.message); }
};
$("rNew").onclick = async () => {
  if (!(await ask("Створити новий пароль? Усі, хто вже підключений, мають увійти ще раз.", "Створити"))) return;
  try { showRemote(await api("/api/remote/password", {})); } catch (e) { say(e.message); }
};
const copyText = async (text) => { try { await navigator.clipboard.writeText(text); say("Скопійовано.", "ok"); } catch { say("Не вдалося скопіювати: виділіть текст і натисніть Ctrl+C."); } };
for (const card of linkCards) {
  partOf(card, "get").onclick = () => { rWant = card; getAddress(true); };
  partOf(card, "copyUrl").onclick = () => copyText(partOf(card, "url").textContent);
  partOf(card, "copyPass").onclick = () => copyText(partOf(card, "pass").textContent);
}
onTab.ai = async () => {
  await loadRemote();
  if (rBad) api("/api/remote/check", {}).then(showRemote).catch(() => {});
};
document.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = () => copyText(b.textContent)));

// ---------- what the separate programs had saved ----------
const readFileOnce = (button, input, work) => {
  $(button).onclick = () => $(input).click();
  $(input).onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try { await work(await file.text()); } catch (error) { say(error.message); }
  };
};
readFileOnce("importVoice", "importVoiceFile", async (text) => {
  let old = null;
  try { old = JSON.parse(text); } catch {}
  const r = await api("/api/import/voice", old || {});
  document.dispatchEvent(new CustomEvent("studio", { detail: { type: "imported" } }));
  say([r.texts ? `Перенесено текстів: ${r.texts}.` : "Текстів у файлі немає.", `Улюблених голосів тепер: ${r.favorites.length}.`,
    r.missing.length ? `Не знайдено файлів: ${r.missing.slice(0, 5).join(", ")}${r.missing.length > 5 ? "…" : ""}` : ""].filter(Boolean).join("\n"), "ok");
});
readFileOnce("importFlux", "importFluxFile", async (text) => {
  const of = (key) => ((new RegExp(`^\\s*${key}\\s*=(.*)$`, "m").exec(text) || [])[1] || "").trim().replace(/^(['"])(.*)\1$/, "$2");
  const cfAccount = of("CLOUDFLARE_ACCOUNT_ID"), cfToken = of("CLOUDFLARE_API_TOKEN");
  if (!cfAccount || !cfToken || /your_|_here$/i.test(cfAccount + cfToken)) throw new Error("У цьому файлі немає ключів Cloudflare.");
  showKeys((await api("/api/keys", { cfAccount, cfToken })).status);
  say("Ключі Cloudflare перенесено.", "ok");
});

init().catch((e) => addLog("Помилка: " + e.message));
console.log("studioFiles: " + (window.studioFiles ? "є" : "немає"));
