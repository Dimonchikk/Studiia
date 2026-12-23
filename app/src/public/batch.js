// The sections «Озвучка» and «Картинки». Both are the same window: a list on the left, the chosen text and what
// comes out of it on the right. Differences are in the two `setup` objects at the end.
// Every change is saved by itself; the server answers with the rows as they will be made.

const icon = (d, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const PLAY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>';
const PAUSE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5h4v15H6zM14 4.5h4v15h-4z"/></svg>';
const AGAIN = icon('<path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/>', 14);
const CHEV = `<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const field = (label, width, inner, title = "", cls = "") => `<div class="field ${cls}" style="--name:${width}px" title="${esc(title)}"><label>${label}</label>${inner}</div>`;
const lasting = (seconds) => {
  const m = Math.round(seconds / 60);
  return seconds < 60 ? `${seconds} с` : m < 60 ? `${m} хв` : `${Math.floor(m / 60)} год ${m % 60} хв`;
};

function section(setup) {
  const { kind, page, words } = setup;
  const el = $(page);
  const post = (action, body) => api(`/api/batch/${kind}/${action}`, body);
  let items = [], run = { queue: [] }, item = null, selected = "";
  let dirty = null, saveTimer = null, saving = Promise.resolve(), openSeq = 0, listTimer = null;

  el.innerHTML = `
<div class="subbar"><span class="title" data-x="title"></span>
  <div class="headbtns">
    <button class="danger" data-x="stop" title="Зупиняє роботу і очищає чергу" hidden>■ Стоп</button>
    <button data-x="startAll">▶ Усі по черзі</button>
    <button class="primary" data-x="start">▶ Старт</button>
  </div></div>
<div class="tab" data-tab="${setup.tab}" style="display:block"><div class="shell">
<aside class="left">
  <h2>${words.list}</h2>
  <div class="leftbtns">
    <button class="add" data-x="add">+ Додати .txt</button>
    <button class="danger" data-x="remove" disabled>✕ Прибрати</button>
    <button data-x="paste">Вставити текст</button>
    <button data-x="open" disabled>Відкрити папку</button>
  </div>
  <input type="file" data-x="files" accept=".txt" multiple hidden>
  <div class="projlist" data-x="list" role="group" aria-label="${words.list}" style="flex:1 1 0;min-height:0;display:grid;align-content:start;gap:6px;overflow:auto"></div>
  <div class="drophint"><span class="idle">Перетягніть сюди файли .txt</span><span class="over">Відпустіть — додам у список</span></div>
</aside>
<main>
  <div class="banner calm" data-x="banner" hidden><span><b data-x="bannerTitle"></b> <span data-x="bannerWhy"></span></span>
    <span class="bannerbtns"><button class="primary" data-x="go">Продовжити</button><button data-x="clear">Очистити чергу</button></span></div>
  ${setup.banner || ""}
  <section class="hello" data-x="hello" hidden>${icon(setup.helloIcon, 44)}<h2>${words.helloTitle}</h2><p>${words.hello}</p>
    <div class="row"><button class="primary" data-x="helloAdd">Додати .txt</button><button data-x="helloPaste">Вставити текст</button></div></section>
  <div data-x="body" style="display:grid;gap:16px" hidden>
    <section class="sum" data-x="sum"><div class="big"><span data-x="big"></span><small data-x="small"></small></div><div class="side" data-x="side"></div><div class="track"><div class="fill" data-x="fill"></div></div></section>
    ${setup.html}
  </div>
</main></div></div>`;
  const x = (name) => el.querySelector(`[data-x="${name}"]`);
  // A label belongs to the field next to it.
  el.querySelectorAll(".field > label").forEach((label, i) => {
    const input = label.parentElement.querySelector("input, select, .pick");
    if (input) { input.id = input.id || `${kind}-f${i}`; label.htmlFor = input.id; }
  });

  const isLive = (id) => run.running && run.id === id;
  const place = (id) => run.queue.indexOf(id) + 1;

  // ---------- the list ----------
  function showList() {
    x("list").replaceChildren(...items.map((i) => {
      const row = document.createElement("button");
      const live = isLive(i.id), queued = place(i.id);
      const state = live ? "live" : queued ? "queued" : i.errors ? "failed" : i.total && !i.left ? "ready" : "";
      const text = live ? (run.pause ? `пауза до ${clock(run.pause.until)}` : `${i.ready} / ${i.total}`)
        : queued ? `в черзі: ${queued}` : !i.total ? "порожній" : i.errors ? `не вийшло: ${i.errors}, готово ${i.ready} / ${i.total}`
        : !i.left ? `готово: ${i.total}` : i.ready ? `готово ${i.ready} / ${i.total}` : countOf(i.total, ...words.units);
      row.className = `projrow ${state}${live && run.pause ? " paused" : ""}`;
      row.setAttribute("aria-pressed", String(i.id === selected));
      row.innerHTML = `<span class="dot"></span><span class="nm">${esc(i.name)}</span><span class="st">${esc(text)}</span>` +
        (live ? `<span class="track"><span class="fill" style="width:${i.total ? Math.round((i.ready / i.total) * 100) : 0}%"></span></span>` : "");
      row.onclick = () => choose(i.id);
      return row;
    }));
    x("hello").hidden = items.length > 0;
    showButtons();
  }

  function showButtons() {
    const live = item && isLive(item.id), queued = item && place(item.id);
    const all = items.filter((i) => i.left && !place(i.id) && !isLive(i.id));
    x("stop").hidden = !run.running;
    x("remove").disabled = !item || live;
    x("open").disabled = !item;
    x("start").disabled = !item || live || (!queued && !item.left);
    x("start").textContent = !item || live ? "▶ Старт" : queued ? "✕ З черги" : !item.total ? "▶ Старт" : !item.left ? "✓ Усе готово" : `${run.running ? "▶ У чергу" : "▶ Старт"} (${item.left})`;
    x("start").title = item && item.ready && item.left ? "Зробить тільки те, чого бракує або що змінилося (Ctrl+Enter)" : "Ctrl+Enter";
    x("startAll").hidden = items.length < 2;
    x("startAll").disabled = !all.length;
    x("startAll").textContent = all.length ? `▶ Усі по черзі (${all.length})` : "▶ Усі по черзі";
    x("title").textContent = item ? item.name : words.list;
    // The text that is being made now is not changed under its hands.
    el.querySelectorAll('[data-x="body"] [data-s], [data-x="body"] .pick, [data-x="folderPick"]').forEach((f) => (f.disabled = Boolean(live)));
    x("text").readOnly = Boolean(live);
  }

  function showBanner() {
    const halted = !run.running && run.queue.length > 0, pause = run.pause;
    x("banner").hidden = !halted && !pause;
    x("clear").hidden = !halted;
    if (halted) {
      x("bannerTitle").textContent = `Черга чекає (${run.queue.length}).`;
      x("bannerWhy").textContent = run.halted;
      x("go").textContent = "Продовжити";
    } else if (pause) {
      x("bannerTitle").textContent = `Пауза до ${clock(pause.until)}.`;
      x("bannerWhy").textContent = `${pause.reason} Далі продовжу сам.`;
      x("go").textContent = "Продовжити зараз";
    }
  }

  async function refresh() {
    const r = await api(`/api/batch/${kind}/list`);
    items = r.items; run = r.run;
    showBusy(kind, run);
    if (!items.some((i) => i.id === selected)) { selected = items.length ? (run.running && run.id) || items[0].id : ""; item = null; }
    showList(); showBanner();
  }
  // While a text that is not on the screen is being made: its numbers in the list.
  function refreshSoon() {
    if (!listTimer) listTimer = setTimeout(() => { listTimer = null; refresh().catch(() => {}); }, 1500);
  }

  // ---------- the chosen text ----------
  function showSum() {
    if (!item) return;
    const done = item.total > 0 && !item.left;
    x("sum").classList.toggle("done", done);
    x("big").textContent = item.total ? `${item.ready} / ${item.total}` : "0";
    x("small").textContent = item.total ? (done ? "усе готово" : isLive(item.id) ? "роблю…" : "готово") : words.empty;
    x("fill").style.width = item.total ? `${(item.ready / item.total) * 100}%` : "0";
    const side = [...setup.facts(item)];
    if (item.changed) side.push(`змінено: ${item.changed}`);
    if (setup.after) setup.after(item, x);
    x("side").innerHTML = side.map(esc).concat(item.errors ? [`<span class="bad">не вийшло: ${item.errors}</span>`] : []).concat(item.problems.map((p) => `<span class="bad">${esc(p)}</span>`)).join(" · ");
  }

  // fill: also puts the text and the settings into the fields (not while the user is typing there).
  function show(next, fill) {
    item = next;
    const n = items.findIndex((i) => i.id === item.id);
    if (n >= 0) items[n] = { ...items[n], ...item };
    x("body").hidden = false;
    if (fill) x("text").value = item.text;
    el.querySelectorAll("[data-s]").forEach((f) => {
      if (!fill && f === document.activeElement) return;
      const key = f.dataset.s, value = key === "name" || key === "outDir" ? item[key] : item.settings[key];
      if (f.type === "checkbox") f.checked = Boolean(value); else f.value = value;
    });
    setup.show(item, x);
    showSum(); setup.rows(item, x); showList();
  }

  async function choose(id) {
    await flush();
    selected = id;
    const seq = ++openSeq;
    showList();
    if (!id) { item = null; x("body").hidden = true; showButtons(); return; }
    try {
      const next = await api(`/api/batch/${kind}/item?id=${id}`);
      if (seq === openSeq) show(next, true);
    } catch (e) { say(e.message); }
  }

  function change(patch) {
    if (!item) return;
    dirty = { ...(dirty || { id: item.id }), ...patch, settings: { ...((dirty && dirty.settings) || {}), ...(patch.settings || {}) } };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 400);
  }
  // Changes go one after another, so an older answer never covers a newer one.
  function flush() {
    clearTimeout(saveTimer);
    saving = saving.then(async () => {
      if (!dirty) return;
      const body = dirty; dirty = null;
      try {
        const next = await post("save", body);
        if (item && item.id === next.id && !dirty) show(next, false);
      } catch (e) {
        say(e.message);
        if (item && item.id === body.id) show(item, false);
      }
    });
    return saving;
  }

  async function add(list) {
    const files = list.filter((f) => /\.txt$/i.test(f.name));
    if (!files.length) return say("Потрібні текстові файли .txt");
    let first = "";
    for (const f of files.reverse()) {
      try {
        const sourcePath = window.studioFiles ? window.studioFiles.pathFor(f) : "";
        first = (await post("add", { name: f.name, text: await f.text(), sourcePath })).id;
      } catch (e) { say(`${f.name}: ${e.message}`); }
    }
    if (!first) return;
    openTab(setup.tab);
    await refresh();
    await choose(first);
  }
  // The copied text goes in at once; without one there is an empty field to write in.
  async function paste() {
    try {
      const { id } = await post("add", { name: words.fresh, text: await copiedText(), auto: true });
      await refresh(); await choose(id);
      x("text").focus();
    } catch (e) { say(e.message); }
  }
  async function addText(name, text, now) {
    const { id } = await post("add", { name, text });
    await refresh(); await choose(id);
    if (now) await start([id]);
  }
  // «Готово» or what went wrong, when a text is finished.
  function tellEnd(id) {
    const i = items.find((it) => it.id === id);
    if (!i || !i.total || place(id)) return;
    if (!i.left) tellDone(`${words.done}: «${i.name}» (${i.total}).`, "ok", { label: "Відкрити папку", go: () => post("open", { id }).catch((e) => say(e.message)) });
    else if (i.errors) tellDone(`«${i.name}»: не вийшло ${i.errors} з ${i.total}. «Старт» зробить тільки їх.`, "bad");
  }

  async function start(ids) {
    await flush();
    try {
      const r = await post("start", { ids });
      if (!r.foreign) return;
      const yes = await ask(`У папці вже є файли з такими номерами (${r.foreign}), і зроблені вони не з цього тексту. Записати нові замість них?`, "Записати нові");
      if (yes) await post("start", { ids, overwrite: true });
    } catch (e) { say(e.message); }
  }

  el.addEventListener("input", (e) => {
    const f = e.target;
    if (f === x("text")) change({ text: f.value });
    else if (f.dataset.s && f.type !== "checkbox" && f.tagName !== "SELECT" && f.dataset.s !== "name" && f.dataset.s !== "outDir") {
      if (f.value !== "" && f.validity.valid) change({ settings: { [f.dataset.s]: Number(f.value) } });
    }
  });
  el.addEventListener("change", (e) => {
    const f = e.target, key = f.dataset.s;
    if (!key || !item) return;
    if (key === "name" || key === "outDir") change({ [key]: f.value });
    else if (f.type === "checkbox") change({ settings: { [key]: f.checked } });
    else if (f.tagName === "SELECT") change({ settings: { [key]: f.value } });
    else if (f.value === "" || !f.validity.valid) change({ settings: { [key]: f.value === "" ? item.settings[key] : Number(f.value) } });
  });
  el.addEventListener("focusout", (e) => { if (e.target.dataset.s) flush().then(() => { if (item && !dirty) show(item, false); }); });
  x("add").onclick = x("helloAdd").onclick = () => x("files").click();
  x("paste").onclick = x("helloPaste").onclick = paste;
  x("files").onchange = (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) add(files); };
  x("open").onclick = async () => { await flush(); post("open", { id: item.id }).catch((e) => say(e.message)); };
  x("remove").onclick = async () => {
    const it = item;
    if (!it || !(await ask(`Прибрати «${it.name}» зі списку?${it.ready ? `\nГотові файли залишаться в папці:\n${it.outDir}` : ""}`, "Прибрати"))) return;
    clearTimeout(saveTimer); dirty = null;
    try { await post("remove", { id: it.id }); await refresh(); await choose(selected); } catch (e) { say(e.message); }
  };
  x("start").onclick = () => (place(item.id) ? post("dequeue", { id: item.id }).catch((e) => say(e.message)) : start([item.id]));
  x("startAll").onclick = () => start(items.filter((i) => i.left && !place(i.id) && !isLive(i.id)).map((i) => i.id));
  x("stop").onclick = x("clear").onclick = () => post("stop", {}).catch((e) => say(e.message));
  x("go").onclick = () => post("continue", {}).catch((e) => say(e.message));
  x("keep").onclick = async () => {
    await flush();
    if (!item) return;
    try { await keepStandard(kind, item.settings); say(`${words.kept} Змінити: «Налаштування» → «Стандартні».`, "ok"); } catch (e) { say(e.message); }
  };
  x("folderPick").onclick = async () => {
    try { const { dir } = await api("/api/pick-folder", { from: item.outDir }); if (dir) { change({ outDir: dir }); await flush(); } } catch (e) { say(e.message); }
  };
  onFiles[setup.section] = add;

  document.addEventListener("studio", async ({ detail: ev }) => {
    if (ev.type === "imported" || (ev.type === "hello" && ev.batches)) {
      try { await refresh(); if (selected && !dirty) await choose(selected); } catch {}
    }
    if (ev.kind !== kind) return;
    if (ev.type === "batch") {
      const was = run;
      run = ev.run;
      showBusy(kind, run); showBanner();
      if (was.running !== run.running || was.id !== run.id) { try { await refresh(); if (selected && !dirty) await choose(selected); } catch {} }
      else showList();
      if (was.running && was.id && was.id !== run.id) tellEnd(was.id);
    }
    if (ev.type === "batchRow") {
      if (!item || item.id !== ev.id) return refreshSoon();
      const row = item.rows.find((r) => r.stem === ev.stem);
      if (!row) return;
      const made = (s) => s === "ready" || (s === "foreign" && setup.keepForeign);
      if (made(row.status) !== made(ev.status)) { const d = made(ev.status) ? 1 : -1; item.ready += d; item.left -= d; }
      if (row.status === "error") item.errors -= 1;
      if (row.status === "changed") item.changed -= 1;
      if (ev.status === "error") item.errors += 1;
      if (ev.status === "ready") row.v = Date.now();
      Object.assign(row, { status: ev.status, error: ev.error });
      const n = items.findIndex((i) => i.id === item.id);
      if (n >= 0) items[n] = { ...items[n], ready: item.ready, left: item.left, errors: item.errors };
      setup.row(item, row, x); showSum(); showList();
    }
  });

  return {
    x, change, flush, post, refresh, choose, paste, addText,
    get item() { return item; },
    redo: async (stem) => { try { await flush(); await post("redo", { id: item.id, stem }); } catch (e) { say(e.message); } },
    urlOf: (row) => `/batch/${kind}/${item.id}/${encodeURIComponent(row.stem)}${row.v ? `?v=${row.v}` : ""}`
  };
}

// ---------- one sound at a time ----------
const sound = new Audio();
let soundButton = null;
function hush() {
  sound.pause();
  after = null;
  if (soundButton) { soundButton.innerHTML = PLAY; soundButton.classList.remove("on"); }
  soundButton = null;
}
let after = null; // what to play next when all lines are listened to
sound.onended = () => { const next = after; hush(); if (next) next(); };
async function play(button, source, next = null) {
  const same = soundButton === button;
  hush();
  after = same ? null : next;
  if (same) return;
  soundButton = button; button.innerHTML = PAUSE; button.classList.add("on");
  try {
    const src = await source();
    if (soundButton !== button) return;
    sound.src = src;
    await sound.play();
  } catch (e) {
    if (soundButton !== button) return;
    hush(); say("Не вдалося прослухати: " + e.message);
  }
}

// ---------- «Озвучка» ----------
const ROW_STATES = { todo: "", making: "озвучую…", ready: "✓ готово", changed: "змінено, озвучу заново", foreign: "у папці є інший файл з цим номером", error: "" };
const vrow = (r, s) => `<span class="n">${r.n}</span><span class="t">${esc(r.text)}</span>
<span class="m ${r.status}">${[`≈ ${Math.max(1, Math.round(r.text.length / 16 / (1 + s.rate / 100)))} с`, r.text.length > s.max * 1.3 ? '<span class="long">довгий рядок</span>' : "", esc(r.status === "error" ? r.error : ROW_STATES[r.status])].filter(Boolean).join(" · ")}</span>
<span class="b">${["ready", "changed", "foreign"].includes(r.status) ? `<button data-play title="Прослухати" aria-label="Прослухати рядок ${r.n}">${PLAY}</button>` : ""}${["ready", "error"].includes(r.status) ? `<button data-redo title="Озвучити ще раз" aria-label="Озвучити рядок ${r.n} ще раз">${AGAIN}</button>` : ""}</span>`;

const voiceSection = section({
  kind: "voice", page: "voicePage", section: "voice", tab: "voice", keepForeign: false,
  helloIcon: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  words: { list: "Тексти", empty: "рядків: вставте текст нижче", fresh: "Новий текст", units: ["рядок", "рядки", "рядків"],
    helloTitle: "Озвучити текст", done: "Озвучено", kept: "Нові тексти починатимуться з цих налаштувань.", hello: "Додайте .txt або вставте текст. Програма сама визначить мову, підбере голос і зробить окремий mp3 на кожен рядок." },
  facts: (i) => [i.total ? `≈ ${lasting(i.seconds)} звуку` : "", i.chars ? countOf(i.chars, "символ", "символи", "символів") : "", i.language ? i.language.name : ""].filter(Boolean),
  html: `
    <section class="set">
      <div class="line">
        ${field("Голос", 72, `<button class="pick" data-x="pickVoice"></button>${CHEV}<button class="play" data-x="playVoice" title="Прослухати голос" aria-label="Прослухати голос">${PLAY}</button>`, "", "voicefield")}
        ${field("Швидкість", 96, '<input type="number" min="-50" max="100" step="5" data-s="rate"><span class="unit">%</span>', "Від −50 до 100 %. 0 — звичайна швидкість")}
        ${field("Гучність", 88, '<input type="number" min="-50" max="50" step="5" data-s="volume"><span class="unit">%</span>', "Від −50 до 50 %. 0 — звичайна гучність")}
      </div>
      <div class="line folder">
        ${field("Папка", 72, '<input data-s="outDir" spellcheck="false">', "Сюди складаються mp3", "folderfield")}
        <button data-x="folderPick">Вибрати…</button>
        ${field("Назва у файлах", 120, '<input type="checkbox" class="switch" data-s="prefix">', "Увімкнено: «Назва_1.mp3». Потрібно, коли кілька текстів складаються в одну папку", "flip")}
      </div>
      <button class="textlink" data-x="keep">Зробити ці налаштування стандартними</button>
    </section>
    <div class="pair"><div>
      <section class="pane">
        <div class="sechead"><h2>Текст</h2></div>
        ${field("Назва", 72, '<input data-s="name" maxlength="80">', "", "namefield")}
        <textarea data-x="text" aria-label="Текст для озвучки" placeholder="Вставте текст тією мовою, якою його треба прочитати…"></textarea>
        <div class="opts">
          ${field("Розбивка", 88, `<select data-s="split"><option value="asis">Рядок = файл</option><option value="auto">По реченнях</option></select>${CHEV}`, "«По реченнях» збирає цілі речення в рядки потрібної довжини. «Рядок = файл» лишає текст як є")}
          ${field("Від", 40, '<input type="number" min="0" max="600" step="10" data-s="min">', "Рядок збирається щонайменше з такої кількості символів")}
          ${field("До", 36, '<input type="number" min="40" max="600" step="10" data-s="max">', "Довше за це рядок не стане, хіба що одне речення саме довше")}
        </div>
      </section>
      <section class="pane">
        <div class="sechead"><h2>Рядки</h2><span class="end" data-x="long"></span></div>
        <div class="rows" data-x="rows"></div>
        <div class="foot"><button data-x="playAll" title="Прослухати всі готові рядки підряд">Слухати все</button><button data-x="join" title="Зʼєднати всі рядки в один mp3 поруч з окремими">Одним mp3</button><button data-x="toVideo" title="Створити проєкт у розділі «Відео» з цих самих рядків">У відео</button><button data-x="saveLines" title="Зберегти рядки одним текстовим файлом у папку з mp3">Рядки в .txt</button></div>
      </section>
    </div></div>`,
  show(i, x) {
    x("pickVoice").textContent = voiceTitle(i.settings.voice);
    x("pickVoice").setAttribute("aria-label", `Голос: ${voiceTitle(i.settings.voice)}. Вибрати інший`);
    const off = i.settings.split !== "auto";
    for (const key of ["min", "max"]) x("body").querySelector(`[data-s="${key}"]`).closest(".field").hidden = off; // nothing to measure in ready lines
    x("long").textContent = i.long ? `довгих рядків: ${i.long}` : "";
    x("long").title = i.long ? "Довгий рядок — довгий mp3. «Розбивка: по реченнях» поділить його" : "";
  },
  rows(i, x) {
    hush();
    x("rows").innerHTML = i.rows.map((r) => `<div class="vrow" data-stem="${esc(r.stem)}">${vrow(r, i.settings)}</div>`).join("") || '<p class="hint">Тут з\'являться рядки: кожен стане окремим mp3.</p>';
  },
  after(i, x) {
    x("playAll").disabled = !i.ready;
    x("join").disabled = !i.total || i.left > 0;
    x("toVideo").disabled = x("saveLines").disabled = !i.total;
  },
  row(i, r, x) {
    const line = x("rows").querySelector(`[data-stem="${CSS.escape(r.stem)}"]`);
    if (line) line.innerHTML = vrow(r, i.settings);
  }
});
{
  const s = voiceSection, { x } = s;
  x("rows").onclick = (e) => {
    const line = e.target.closest(".vrow"), button = e.target.closest("button");
    if (!line || !button) return;
    const row = s.item.rows.find((r) => r.stem === line.dataset.stem);
    if (button.dataset.redo !== undefined) s.redo(row.stem);
    else play(button, () => s.urlOf(row));
  };
  // One line after another; the button of the line that sounds is lit.
  const playFrom = (n) => {
    const rows = s.item.rows.slice(n), k = rows.findIndex((r) => ["ready", "changed", "foreign"].includes(r.status));
    if (k < 0) return;
    const line = x("rows").querySelector(`[data-stem="${CSS.escape(rows[k].stem)}"]`), button = line && line.querySelector("[data-play]");
    if (!button) return;
    line.scrollIntoView({ block: "nearest" });
    play(button, () => s.urlOf(rows[k]), () => playFrom(n + k + 1));
  };
  x("playAll").onclick = () => (soundButton ? hush() : playFrom(0));
  x("join").onclick = async () => {
    x("join").disabled = true;
    try {
      await s.flush();
      const { id } = s.item, { file } = await s.post("join", { id });
      say(`Збережено: ${file.split(/[\\/]/).pop()}`, "ok", 12000, { label: "Відкрити папку", go: () => s.post("open", { id }).catch((e) => say(e.message)) });
    } catch (e) { say(e.message); } finally { x("join").disabled = false; }
  };
  x("saveLines").onclick = async () => {
    try { await s.flush(); const { file } = await s.post("lines", { id: s.item.id }); say(`Збережено: ${file}`, "ok"); } catch (e) { say(e.message); }
  };
  // The same lines and the same voice go on to «Відео»: there they get pictures and montage.
  x("toVideo").onclick = async () => {
    await s.flush();
    const i = s.item;
    if (!i.rows.length) return say("Спершу вставте текст.");
    const { voice, rate, volume } = i.settings;
    try {
      const added = await api("/api/project/add", { fileName: i.name, script: i.rows.map((r) => r.text).join("\n"), settings: { ...state.defaults, voice, rate, volume, voiceAuto: false, split: { ...state.defaults.split, mode: "asis" } } });
      await showAdded(added.name);
      say(`Проєкт «${added.name}» — у розділі «Відео».`, "ok");
    } catch (e) { say(e.message); }
  };
  x("pickVoice").onclick = () => chooseVoice(s.item.settings.voice, (voice) => {
    s.change({ settings: { voice, voiceAuto: false } });
    s.flush();
    if (s.item.language && voice.split("-")[0] === s.item.language.code) api("/api/voice", { voice }).catch(() => {}); // the next texts in this language get it too
  }, () => (s.item.rows[0] ? s.item.rows[0].text : ""));
  x("playVoice").onclick = () => {
    const { voice, rate, volume } = s.item.settings;
    play(x("playVoice"), () => sample(voice, { rate, volume, text: s.item.rows[0] && s.item.rows[0].text }));
  };
}

// ---------- the library of voices ----------
const PHRASES = {
  en: "Hello! This is how I read your text.", uk: "Привіт! Ось так я читаю ваш текст.", ru: "Привет! Вот так я читаю ваш текст.", es: "¡Hola! Así leo tu texto.",
  de: "Hallo! So lese ich deinen Text.", fr: "Bonjour ! Voici comment je lis votre texte.", pl: "Cześć! Tak czytam twój tekst.", it: "Ciao! Ecco come leggo il tuo testo.",
  pt: "Olá! É assim que eu leio o seu texto.", tr: "Merhaba! Metninizi böyle okuyorum.", ja: "こんにちは。このように文章を読みます。", ko: "안녕하세요. 이렇게 글을 읽습니다.", zh: "你好！我就是这样朗读文字的。"
};
let favorites = [];
const starOf = (voice) => favorites.find((f) => f.voice === voice);
let langNames = null;
try { langNames = new Intl.DisplayNames(["uk"], { type: "language", languageDisplay: "standard" }); } catch {}
const localeName = (locale) => {
  try { const t = langNames.of(locale); return t.charAt(0).toUpperCase() + t.slice(1); } catch { return locale; }
};
const localeOf = (voice) => voice.split("-").slice(0, -1).join("-");
const voiceTitle = (voice) => {
  const star = starOf(voice), place = localeName(localeOf(voice));
  return `${star ? `★ ${star.label ? `${star.label}: ` : ""}` : ""}${shortVoice(voice)}, ${place.charAt(0).toLowerCase()}${place.slice(1)}`;
};
// The own text if there is any, else a greeting in the language of the voice.
async function sample(voice, { rate = 0, volume = 0, text = "" } = {}) {
  const res = await api("/api/preview", { voice, rate, volume, text: text || PHRASES[voice.split("-")[0]] || PHRASES.en });
  return URL.createObjectURL(await res.blob());
}

let picking = null;
async function chooseVoice(current, done, textOf) {
  picking = { current, done, textOf, sex: "" };
  $("voiceFind").value = "";
  const locales = [...new Set(voices.map((v) => v.locale))].sort();
  $("voiceFindLang").innerHTML = '<option value="">Усі мови</option>' + languageOptions(locales);
  $("voiceFindLang").value = locales.includes(localeOf(current)) ? localeOf(current) : "";
  sexPicked("");
  $("voiceBox").showModal();
  if (!voices.length) {
    $("voiceList").innerHTML = '<p class="hint">Завантажую список голосів…</p>';
    try { voices = (await api("/api/voices")).voices; if ($("voiceBox").open) chooseVoiceAgain(); }
    catch (e) { $("voiceList").innerHTML = `<p class="hint">Список голосів не завантажився. Перевірте інтернет і відкрийте це вікно ще раз.<br>${esc(e.message)}</p>`; }
  }
}
function chooseVoiceAgain() { const p = picking; $("voiceBox").close(); chooseVoice(p.current, p.done, p.textOf); }
function sexPicked(sex) {
  picking.sex = sex;
  document.querySelectorAll("#voiceSex button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.sex === sex)));
  // Favourites are shown in all languages.
  if (sex === "star") $("voiceFindLang").value = "";
  showVoices();
}
function showVoices() {
  if (!voices.length) return;
  const words = $("voiceFind").value.trim().toLowerCase(), locale = $("voiceFindLang").value, { sex } = picking;
  const found = voices.filter((v) => {
    const star = starOf(v.name);
    if (sex === "star" ? !star : sex && v.gender !== sex) return false;
    if (locale && v.locale !== locale) return false;
    return !words || `${v.name} ${localeName(v.locale)} ${star ? star.label : ""}`.toLowerCase().includes(words);
  }).sort((a, b) => Boolean(starOf(b.name)) - Boolean(starOf(a.name)));
  $("voiceCount").textContent = countOf(found.length, "голос", "голоси", "голосів");
  $("voiceList").innerHTML = found.map((v) => {
    const star = starOf(v.name);
    return `<div class="vo ${v.name === picking.current ? "on" : ""}" data-voice="${esc(v.name)}">
      <button class="iconbtn star" aria-pressed="${Boolean(star)}" title="Улюблений" aria-label="Улюблений: ${esc(shortVoice(v.name))}">${star ? "★" : "☆"}</button>
      <button class="who">${esc(shortVoice(v.name))}<small>${esc(localeName(v.locale))} · ${v.gender === "Female" ? "жіночий" : "чоловічий"}</small></button>
      ${star ? `<input value="${esc(star.label)}" maxlength="40" placeholder="мітка" aria-label="Мітка голосу">` : "<span></span>"}
      <button class="iconbtn hear" title="Прослухати" aria-label="Прослухати: ${esc(shortVoice(v.name))}">${PLAY}</button></div>`;
  }).join("") || `<p class="hint">${sex === "star" ? "Улюблених ще немає: натисніть ☆ біля голосу." : "Таких голосів немає."}</p>`;
}
const saveFavorites = async () => { try { favorites = (await api("/api/favorites", { favorites })).favorites; } catch (e) { say(e.message); } };
$("voiceList").onclick = async (e) => {
  const row = e.target.closest(".vo"), button = e.target.closest("button");
  if (!row || !button) return;
  const voice = row.dataset.voice;
  if (button.classList.contains("star")) {
    favorites = starOf(voice) ? favorites.filter((f) => f.voice !== voice) : [...favorites, { voice, label: "" }];
    const top = $("voiceList").scrollTop;
    await saveFavorites(); showVoices(); $("voiceList").scrollTop = top;
  } else if (button.classList.contains("hear")) {
    const text = picking.textOf(), same = voice.split("-")[0] === picking.current.split("-")[0];
    play(button, () => sample(voice, { text: same ? text : "" }));
  } else { picking.done(voice); $("voiceBox").close(); }
};
$("voiceList").onchange = (e) => {
  const row = e.target.closest(".vo"), star = row && starOf(row.dataset.voice);
  if (star) { star.label = e.target.value.trim(); saveFavorites(); }
};
$("voiceFind").oninput = () => { if ($("voiceFind").value.trim()) $("voiceFindLang").value = ""; showVoices(); };
$("voiceFindLang").onchange = showVoices;
$("voiceSex").onclick = (e) => { if (e.target.dataset.sex !== undefined) sexPicked(e.target.dataset.sex); };
$("voiceClose").onclick = () => $("voiceBox").close();
$("voiceBox").addEventListener("close", () => {
  hush();
  if (voiceSection.item) voiceSection.x("pickVoice").textContent = voiceTitle(voiceSection.item.settings.voice);
});
$("voiceBox").addEventListener("click", (e) => { if (e.target === $("voiceBox")) $("voiceBox").close(); });

// ---------- «Картинки» ----------
const SHOT_STATES = { todo: "", making: "малюю…", ready: "", foreign: "", changed: "промт змінено", error: "не вийшло" };
const shot = (r) => {
  const has = ["ready", "foreign", "changed"].includes(r.status), url = has ? picturesSection.urlOf(r) : "";
  return `${has ? `<button class="see" title="${esc(r.text)}"><img loading="lazy" src="${url}" alt="${esc(r.text)}"></button>` : `<span class="txt">${esc(r.status === "error" ? r.error : r.text)}</span>`}
    <span class="no">${esc(r.stem)}</span>${SHOT_STATES[r.status] ? `<span class="st">${SHOT_STATES[r.status]}</span>` : ""}
    ${has || r.status === "error" ? `<button class="redo" title="Намалювати ще раз. Попередня картинка збережеться в папці «попередні»" aria-label="Намалювати ${esc(r.stem)} ще раз">${AGAIN}</button>` : ""}`;
};
const RATIOS = { square: ["1", 170], vertical: ["9 / 16", 150], horizontal: ["16 / 9", 230] };
const picturesSection = section({
  kind: "images", page: "picturesPage", section: "pictures", tab: "pictures", keepForeign: true,
  helloIcon: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  words: { list: "Набори промтів", empty: "промтів: вставте їх нижче", fresh: "Новий набір", units: ["промт", "промти", "промтів"],
    helloTitle: "Картинки за промтами", done: "Намальовано", kept: "Нові набори починатимуться з цих налаштувань.", hello: "Додайте .txt або вставте промти: один рядок — одна картинка. Малює Cloudflare FLUX, щодня є безкоштовний ліміт." },
  banner: `<div class="banner plain" data-x="noKeys" hidden><span><b>Для картинок ще треба:</b> ключ Cloudflare. Він безкоштовний, вписується один раз.</span><a href="#" data-x="toKeys">Підключити</a></div>`,
  facts: (i) => (i.left ? [`≈ $${i.cost.toFixed(i.cost < 0.1 ? 3 : 2)} за ${countOf(i.left, "картинку", "картинки", "картинок")}`, `безкоштовно ≈ ${i.free} на день`] : [])
    .concat(i.trimmed ? [`задовгі промти будуть обрізані: ${i.trimmed}`] : []),
  html: `
    <section class="set">
      <div class="line">
        ${field("Формат", 80, `<select data-s="format"><option value="horizontal">Горизонтальний 16:9 — YouTube</option><option value="vertical">Вертикальний 9:16 — Shorts, Reels, TikTok</option><option value="square">Квадрат 1:1 — найдешевше</option></select>${CHEV}`)}
        ${field("Одночасно", 98, '<input type="number" min="1" max="20" data-s="concurrency">', "Скільки картинок малювати одночасно. Багато помилок — зменште")}
        ${field("Номери", 78, `<select data-s="numbers"><option value="zero">000, 001…</option><option value="one">1, 2, 3…</option></select>${CHEV}`, "Як називати файли. «1, 2, 3…» збігається з номерами mp3")}
      </div>
      <div class="line folder two">
        ${field("Папка", 72, '<input data-s="outDir" spellcheck="false">', "Сюди складаються картинки", "folderfield")}
        <button data-x="folderPick">Вибрати…</button>
      </div>
      <button class="textlink" data-x="keep">Зробити ці налаштування стандартними</button>
    </section>
    <section class="pane" style="height:320px">
      <div class="sechead"><h2>Промти</h2><span class="end">один рядок — одна картинка, краще англійською</span></div>
      ${field("Назва", 72, '<input data-s="name" maxlength="80">', "", "namefield")}
      <textarea data-x="text" spellcheck="false" aria-label="Промти" placeholder="dramatic anime girl standing in heavy rain, cinematic lighting&#10;lonely prince on a ruined balcony at sunset"></textarea>
    </section>
    <section><div class="shots" data-x="shots"></div></section>`,
  show(i, x) {
    const [ratio, width] = RATIOS[i.settings.format];
    x("shots").style.setProperty("--ratio", ratio);
    x("shots").style.setProperty("--shot", `${width}px`);
  },
  rows(i, x) {
    x("shots").innerHTML = i.rows.map((r) => `<figure class="shot ${r.status}" data-stem="${esc(r.stem)}">${shot(r)}</figure>`).join("") || '<p class="hint">Тут з\'являться картинки.</p>';
  },
  row(i, r, x) {
    const box = x("shots").querySelector(`[data-stem="${CSS.escape(r.stem)}"]`);
    if (box) { box.className = `shot ${r.status}`; box.innerHTML = shot(r); }
  }
});
picturesSection.x("shots").onclick = (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  const { stem } = button.closest(".shot").dataset;
  if (button.classList.contains("redo")) picturesSection.redo(stem);
  else showBig(stem);
};
// The picture in full size, with the arrows to its neighbours.
let bigStem = "";
function showBig(stem) {
  const row = picturesSection.item.rows.find((r) => r.stem === stem);
  bigStem = stem;
  $("bigPic").src = picturesSection.urlOf(row);
  $("bigText").textContent = `${row.stem} · ${row.text}`;
  if (!$("bigBox").open) $("bigBox").showModal();
}
function turnBig(step) {
  const made = picturesSection.item.rows.filter((r) => ["ready", "foreign", "changed"].includes(r.status));
  const n = made.findIndex((r) => r.stem === bigStem);
  if (made.length) showBig(made[(n + step + made.length) % made.length].stem);
}
$("bigPrev").onclick = () => turnBig(-1);
$("bigNext").onclick = () => turnBig(1);
$("bigClose").onclick = () => $("bigBox").close();
$("bigBox").addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") turnBig(-1); if (e.key === "ArrowRight") turnBig(1); });
$("bigBox").addEventListener("click", (e) => { if (e.target === $("bigBox")) $("bigBox").close(); });
picturesSection.x("toKeys").onclick = (e) => { e.preventDefault(); openTab("images"); };
onTab.pictures = async () => {
  try { const { keys } = await api("/api/state"); picturesSection.x("noKeys").hidden = keys.cloudflare.set; } catch {}
};
api("/api/favorites").then((r) => { favorites = r.favorites; }).catch(() => {});
