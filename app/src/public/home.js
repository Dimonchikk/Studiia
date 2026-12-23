// «Початок»: three ways to begin, what is still to be connected, the latest works. And «Стандартні» in the settings.
const EXAMPLE = `Старий маяк стояв на самому краю світу, де море зустрічалося з небом.
Щоночі доглядач Остап запалював вогонь і чекав.
Одного разу з туману вийшов човен без весляра.
У човні лежав лист із його власним ім'ям.`;

// ---------- the start page ----------
const wayChip = (id, ok, text) => { $(id).textContent = text; $(id).className = `chip ${ok ? "ok" : ""}`; };
const NEEDS = [
  { ok: (n) => n.pictures, name: "Генератор картинок", why: "Малює картинки й кадри для відео. Cloudflare — безкоштовно, з денним лімітом.", tab: "images" },
  { ok: (n) => n.text, name: "Ключ для тексту", why: "Придумує кадри до сценарію. Потрібен тільки для відео, оплата за використання.", tab: "keys" }
];
let homeTimer = null;
const homeSoon = () => { clearTimeout(homeTimer); homeTimer = setTimeout(() => { if (openedTab() === "home") showHome().catch(() => {}); }, 300); };
async function showHome() {
  const [s, voice, images] = await Promise.all([api("/api/state"), api("/api/batch/voice/list"), api("/api/batch/images/list")]);
  const k = s.keys, has = { text: Boolean((k[k.provider] || {}).set), cloudflare: k.cloudflare.set, pictures: k.imageProvider === "flow" ? k.flow.set : k.cloudflare.set };
  wayChip("wayPictures", has.cloudflare, has.cloudflare ? "✓ готово до роботи" : "потрібен безкоштовний ключ");
  wayChip("wayVideo", has.text && has.pictures, has.text && has.pictures ? "✓ готово до роботи" : has.text || has.pictures ? "лишився один ключ" : "потрібні два ключі");
  const needs = NEEDS.filter((n) => !n.ok(has));
  $("homeNeeds").hidden = !needs.length;
  $("needList").replaceChildren(...needs.map((n) => {
    const row = document.createElement("div");
    row.className = "need";
    row.innerHTML = `<span><b>${n.name}</b><small>${n.why}</small></span><button>Підключити</button>`;
    row.lastChild.onclick = () => openTab(n.tab);
    return row;
  }));
  const batchText = (i, r) => (r.running && r.id === i.id ? `робиться: ${i.ready} / ${i.total}` : !i.total ? "порожній" : i.errors ? `не вийшло: ${i.errors}` : i.left ? `готово ${i.ready} / ${i.total}` : `готово: ${i.total}`);
  const works = [
    ...s.projects.map((p) => ({ way: "video", what: "Відео", name: p.name, at: p.created, text: s.run.running && s.run.project === p.name ? "робиться" : p.status.text, open: async () => { openTab("project"); await chooseProject(p.name); } })),
    ...voice.items.map((i) => ({ way: "voice", what: "Озвучка", name: i.name, at: i.created, text: batchText(i, voice.run), open: async () => { openTab("voice"); await voiceSection.choose(i.id); } })),
    ...images.items.map((i) => ({ way: "pictures", what: "Картинки", name: i.name, at: i.created, text: batchText(i, images.run), open: async () => { openTab("pictures"); await picturesSection.choose(i.id); } }))
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6);
  $("homeRecent").hidden = !works.length;
  $("recentList").replaceChildren(...works.map((w) => {
    const row = document.createElement("button");
    row.className = "recent"; row.dataset.way = w.way;
    row.innerHTML = `<span class="tag">${w.what}</span><span class="nm">${esc(w.name)}</span><span class="st">${esc(w.text)}</span>`;
    row.onclick = () => w.open().catch((e) => say(e.message));
    return row;
  }));
}
onTab.home = () => showHome().catch((e) => say(e.message));
document.addEventListener("studio", ({ detail: ev }) => { if (["hello", "imported", "end", "start", "batch", "state"].includes(ev.type)) homeSoon(); });

const GO = {
  voice: async () => { openTab("voice"); await voiceSection.paste(); },
  pictures: async () => { openTab("pictures"); await picturesSection.paste(); },
  video: async () => { openTab("project"); await newFromClipboard(); },
  example: async () => { openTab("voice"); await voiceSection.addText("Приклад", EXAMPLE, true); }
};
document.querySelectorAll("[data-go]").forEach((b) => (b.onclick = async () => {
  b.disabled = true;
  try { await GO[b.dataset.go](); } catch (e) { say(e.message); } finally { b.disabled = false; }
}));

// A file dropped on the start page: which of the three is it for?
onFiles.home = async (files) => {
  const texts = files.filter((f) => /\.txt$/i.test(f.name));
  if (!texts.length) return say("Потрібні текстові файли .txt");
  $("wayText").textContent = texts.length === 1 ? `Що зробити з «${texts[0].name}»?` : `Що зробити з цими файлами (${texts.length})?`;
  document.querySelectorAll("[data-into]").forEach((b) => (b.onclick = async () => {
    $("wayBox").close();
    if (b.dataset.into) await onFiles[b.dataset.into](texts);
  }));
  $("wayBox").showModal();
};

// ---------- «Стандартні» ----------
const stdFields = [...document.querySelectorAll("[data-std]")];
function showStandards(all) {
  for (const f of stdFields) {
    const [kind, key] = f.dataset.std.split(".");
    if (f.type === "checkbox") f.checked = all[kind][key]; else f.value = all[kind][key];
  }
  $("stdReset").disabled = !all.own.length;
  const wide = all.video.format === "horizontal";
  $("std-video.layout").disabled = !wide;
  if (!wide) $("std-video.layout").value = "full";
}
async function keepStandard(kind, settings) {
  const { standards } = await api("/api/standard", { kind, settings });
  state.standards = standards; state.defaults = standards.video;
  showStandards(standards);
  if (!current && !$("script").value.trim()) fillSettings(state.defaults);
  return standards;
}
onTab.standard = async () => {
  try {
    const s = await api("/api/state");
    $("std-video.style").innerHTML = Object.entries(s.styles).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
    showStandards(s.standards);
  } catch (e) { say(e.message); }
};
for (const f of stdFields) f.onchange = async () => {
  const [kind, key] = f.dataset.std.split(".");
  if (f.type === "number" && (f.value === "" || !f.validity.valid)) return onTab.standard();
  try { await keepStandard(kind, { [key]: f.type === "checkbox" ? f.checked : f.type === "number" ? Number(f.value) : f.value }); } catch (e) { say(e.message); }
};
$("stdReset").onclick = async () => {
  if (!(await ask("Повернути стандартні налаштування, які були після встановлення? Ваші роботи не зміняться.", "Повернути"))) return;
  try { for (const kind of ["video", "voice", "images"]) await keepStandard(kind, null); say("Повернуто.", "ok"); } catch (e) { say(e.message); }
};

// Ctrl+Enter: «Старт» of the open section.
document.addEventListener("keydown", (e) => {
  if (!e.ctrlKey || e.key !== "Enter" || document.querySelector("dialog[open]")) return;
  const start = { video: () => $("start"), voice: () => voiceSection.x("start"), pictures: () => picturesSection.x("start") }[document.body.dataset.section];
  if (start && !start().disabled) { e.preventDefault(); start().click(); }
});

// The program opens where it was closed.
openTab(lastTab[document.body.dataset.section] || "home");
