"use strict";

// World bible + one prompt per numbered line, through the Claude API.
// The rules are the user's own chat prompt ("Біблія світу — промт (оригінал).txt"), turned into two API calls.
// The program, not the model, adds the style and inserts the character templates, so they are always verbatim.

const AnthropicModule = require("@anthropic-ai/sdk");
const Anthropic = AnthropicModule.default || AnthropicModule;

const { withKind } = require("./patience");

const MODEL = "claude-opus-5-5";
const STYLE =
  "2-dimensional realistic style, cinematic photography style, realistic people, natural lighting, detailed faces, clear shadows";

// The looks to choose from. prefix starts every prompt; bible and prompts are extra rules for the model.
// The choice is kept in the bible (style_id), because the character templates are written for one look.
// Bibles made before there was a choice have no style_id: they are realistic.
const STYLES = {
  realistic: { label: "Реалістичний", prefix: STYLE, bible: "", prompts: "" },
  stickman: {
    label: "Стікмени",
    prefix:
      "2-dimensional flat cartoon stickman style, clean digital drawing with bold black outlines, all characters are simple stick figures with round white heads, dot eyes and thin black line bodies, arms and legs, colorful detailed cartoon background, soft shadows",
    bible: `

СТИЛЬ ЭТОГО ВИДЕО — СТИКМЕНЫ. Все персонажи-люди — рисованные человечки из палочек, а не живые люди, даже если в сценарии это не сказано. Это важнее правил выше там, где они расходятся:
- шаблон начинается так: "a thin 25-year-old stickman with a round white head, ..." (или stickwoman, stick boy, stick girl); возраст числом обязателен;
- тело — чёрные линии. Телосложение передавай ростом и толщиной линий или круглым животом: "a short stick body with a round belly";
- волосы простые и рисованные; если их нет, в hair пиши "no hair, plain round white head" и повтори это в шаблоне;
- узнают стикмена по 1–3 ярким вещам (кепка, шарф, усы, бант). У каждой назови цвет. Одежду, которой нет в сценарии, не придумывай больше одной вещи; если одежды нет, в clothing пиши "no clothes, plain black line body";
- в marks пиши главную примету. Не пиши кожу, морщины, черты живого лица, цвет глаз;
- животные, места и предметы — простые, рисованные, с чёрным контуром.`,
    prompts: `

СТИЛЬ ЭТОГО ВИДЕО — СТИКМЕНЫ: рисованные человечки из палочек. Эмоцию показывай позой, бровями и простой линией рта. Не пиши кожу, морщины, слёзы на щеках, реалистичные детали лица и слова photo, realistic. Безымянная толпа — "simple stick figures in the background".`
  }
};
const styleId = (id) => (Object.prototype.hasOwnProperty.call(STYLES, id) ? id : "realistic");
const styleOf = (bible) => STYLES[styleId(bible && bible.style_id)];
const PROMPT_BATCH = 40;

const FORMAT_EXAMPLE = `🏛 Библия мира: «Переписывая сюжет: Тренер для Лин» (Rewriting the Plot: Coach for Lin)
Кратко: светлая студенческая история о дружбе и саморазвитии. Чин Чен понимает, что живет в мире новеллы, и становится личным тренером для застенчивой полной девушки Лин Анью. В финале герои становятся лучшими версиями себя и планируют открыть фитнес-студию.
Сеттинг: современный университетский кампус. Светлая столовая, городская библиотека, спортивный стадион на закате, молодежные кафе.
Атмосфера: позитивная, теплая, мотивирующая (Slice of Life). Палитра: солнечные тона, голубое небо, зелень стадиона, теплый свет ламп.
Визуальный код: студенческий кэжуал. Чин Чен — худи, джинсы, кепки. Лин Анью сначала в мешковатой одежде.`;

const BIBLE_SYSTEM = `Ты составляешь «библию мира» для видео-истории: по ней потом рисуются кадры, и персонажи должны выглядеть одинаково во всех кадрах.

Пример ФОРМАТА из другой истории (сюжет, сеттинг и персонажей из примера НЕ используй):
----- ПРИМЕР -----
${FORMAT_EXAMPLE}
----- КОНЕЦ ПРИМЕРА -----

Составь библию мира для сценария пользователя:
1. Кратко о сюжете (3–5 предложений), по-русски.
2. Сеттинг: эпоха, страна, ключевые места.
3. Атмосфера и цветовая палитра.
4. Визуальный код (одежда, предметы).
5. СТРОГИЕ ШАБЛОНЫ ПЕРСОНАЖЕЙ — на английском, одной фразой каждый. Обязательно: возраст числом, телосложение, цвет и длина волос, особые приметы (шрамы, пятна, аксессуары), одежда. Бери приметы из текста сценария; если чего-то нет в тексте — придумай один раз и больше не меняй. Если персонаж меняется по ходу истории (другой возраст, одежда, состояние) — отдельный шаблон на каждое состояние.
   Шаблон начинается с маленькой буквы с артикля (a/an), например: "a tall, broad-shouldered 32-year-old Englishman with short-cropped brown hair, ...". Возраст в шаблоне пиши числом, тем же, что в поле age.
   Включи всех персонажей, которые появляются в кадре хотя бы раз, включая второстепенных.
   id персонажа и состояния — короткие латинские слова в нижнем регистре (например duke, butler, young).
   Точность шаблона (по нему рисуется лист персонажа, и он один на все кадры):
   - у КАЖДОЙ вещи одежды назови цвет и длину или фасон: "a red-and-navy checked flannel shirt with rolled sleeves", "knee-length faded blue denim overalls", а не просто "a checked shirt", "overalls";
   - у волос — цвет, длина и форма, и видно ли лоб: "short straight black hair combed back, forehead visible";
   - НЕ пиши эмоции и выражение лица (worried, smiling): они меняются от кадра к кадру;
   - НЕ пиши предметы в руках и позу (holding a lantern): это часть сцены, а не внешности;
   - шаблон описывает ОДИН момент: никаких "later wrapped in a scarf", "at first", "sometimes". Персонаж что-то надел, снял, получил, поранился — это отдельное состояние (например owl.plain и owl.scarf);
   - новое состояние — ТОЛЬКО когда меняется сам вид: возраст, одежда, причёска, рана. Другая поза, место, время суток, сон или эмоция — это то же состояние. Не пиши в шаблоне позу и закрытые глаза. Обычно у персонажа 1–2 состояния;
   - один шаблон — один человек. Группу («жители деревни», «семья») раздели на 2–3 отдельных персонажа с разной внешностью, а не описывай одним шаблоном;
   - если в истории есть воспоминания или детство героя — обязательно отдельное состояние с тем возрастом (например young) и теми же приметами.
6. protagonist — id главного героя. Если рассказ от первого лица («я», I), это рассказчик.
7. names — все имена и прозвища персонажа латиницей, как они могут встретиться в английской сцене (полное имя, короткое имя, прозвище), например ["Arthur", "Grandpa Arthur"].
8. ПОСТОЯННЫЕ МЕСТА И ПРЕДМЕТЫ (locations) — то, что появляется в двух и более строках: дом, комната, лодка, воздушный шар. Для каждого английский шаблон одной фразой с цветами и приметами, с маленькой буквы с артикля: "a large red hot air balloon with visible darker red patches and a light wicker basket". Людей в этих шаблонах нет.
Стиль промтов неизменный и задаётся программой, его не придумывай.

Ответ — только JSON по схеме.`;

const BIBLE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "title_en", "summary", "setting", "atmosphere", "visual_code", "protagonist", "characters", "locations"],
  properties: {
    title: { type: "string", description: "Название истории по-русски" },
    title_en: { type: "string", description: "Название по-английски" },
    summary: { type: "string" },
    setting: { type: "string" },
    atmosphere: { type: "string" },
    visual_code: { type: "string" },
    protagonist: { type: "string", description: "id главного героя из characters" },
    locations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "template"],
        properties: {
          id: { type: "string" },
          name: { type: "string", description: "Что это, по-русски" },
          template: { type: "string", description: "Английский шаблон одной фразой, без людей" }
        }
      }
    },
    characters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "names", "role", "states"],
        properties: {
          id: { type: "string" },
          names: { type: "array", items: { type: "string" }, description: "Имена и прозвища латиницей" },
          name: { type: "string", description: "Имя как в сценарии" },
          role: { type: "string", description: "Кто это, по-русски, коротко" },
          states: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "label", "age", "build", "hair", "marks", "clothing", "template"],
              properties: {
                id: { type: "string" },
                label: { type: "string", description: "Состояние по-русски, например «Дворецкий» или «В финале»" },
                age: { type: "integer" },
                build: { type: "string" },
                hair: { type: "string" },
                marks: { type: "string" },
                clothing: { type: "string" },
                template: { type: "string", description: "Английский шаблон одной фразой" }
              }
            }
          }
        }
      }
    }
  }
};

const PROMPTS_SYSTEM_HEAD = `Ты пишешь промты для генерации кадров видео-истории. Один промт = одна картинка = одна строка озвучки.

Правила:
- Пишешь промты ТОЛЬКО для тех строк, номера которых перечислены в задании. Ни одной лишней.
- СТРОГО 1 промт на 1 строку: промт N описывает именно строку N. Не объединяй строки, не пропускай, не выбирай сцены сам.
- Пиши на английском только саму сцену. Стиль в начале добавит программа — НЕ пиши его.
- Если в кадре есть персонаж — НЕ описывай его внешность, а вставь метку его шаблона в фигурных скобках: {id_персонажа.id_состояния}, например {duke.butler}. Программа заменит метку на шаблон из библии дословно. Выбирай состояние, которое соответствует моменту истории.
- После метки описывай только действие, позу, эмоцию, место, свет: "{duke.butler} standing stiffly behind a carved chair in a candlelit dining room, his smile fading."
- КАЖДЫЙ человек из истории в кадре — только меткой, даже если видны лишь руки, спина или силуэт: "{arthur.main}'s gloved hands tightening a rope", а не "his hands" и не "Arthur's hands". Имена персонажей в сцене НЕ пиши.
- «Я», «рассказчик», I, narrator — это главный герой: ставь его метку.
- Воспоминание или другое время — бери состояние с нужным возрастом. Если такого состояния нет, покажи место или предмет без людей.
- Повторяющиеся места и предметы вставляй меткой {place.id} из списка: "standing beside {place.balloon}". Не описывай их заново другими словами.
- Если людей в кадре нет, не упоминай их вообще.
- Если в строке нет действия (мысль, короткая фраза, диалог) — покажи то, что подходит по смыслу: лицо героя крупным планом, предмет, место.
- Учитывай место и время действия из соседних строк, чтобы кадры шли последовательно.
- Поле characters — список меток (без скобок), использованных в сцене.

Ответ — только JSON по схеме.`;

const PROMPTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["prompts"],
  properties: {
    prompts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["n", "characters", "scene"],
        properties: {
          n: { type: "integer" },
          characters: { type: "array", items: { type: "string" } },
          scene: { type: "string" }
        }
      }
    }
  }
};

function makeClient(apiKey) {
  if (!apiKey) throw new Error("Не вписаний ключ Claude API («Налаштування» → «Ключі»).");
  return new Anthropic({ apiKey, maxRetries: 4, timeout: 15 * 60 * 1000 });
}

function explainError(error) {
  if (error instanceof Anthropic.AuthenticationError) return "Claude не прийняв ключ API. Перевірте ключ в «Налаштуваннях».";
  if (error instanceof Anthropic.PermissionDeniedError) return "Ключ Claude не має доступу до цієї моделі.";
  if (error instanceof Anthropic.RateLimitError) return "Claude: забагато запитів або закінчився ліміт. Спробуйте трохи пізніше.";
  if (error instanceof Anthropic.BadRequestError) {
    const msg = String(error.message || "");
    if (/credit|balance|billing/i.test(msg)) return "На рахунку Claude API закінчились кошти (platform.claude.com → Billing).";
    return `Claude відхилив запит: ${msg}`;
  }
  if (error instanceof Anthropic.APIConnectionError) return "Немає зв'язку з Claude. Перевірте інтернет.";
  if (error instanceof Anthropic.APIError) return `Помилка Claude (${error.status}): ${error.message}`;
  return error && error.message ? error.message : String(error);
}

// What kind of trouble it is (see patience.js).
function errorKind(error) {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return "access";
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.APIConnectionError) return "wait";
  if (error instanceof Anthropic.BadRequestError) return /credit|balance|billing/i.test(String(error.message)) ? "money" : "";
  if (error instanceof Anthropic.APIError && error.status === 402) return "money";
  return error instanceof Anthropic.APIError && error.status >= 500 ? "wait" : "";
}

const retryAfterMs = (headers) => {
  const seconds = Number(headers && headers.get && headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
};

// One structured call straight to Claude. Returns { data, usage }.
async function callAnthropic(client, { system, user, schema, effort, signal }) {
  let message;
  try {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 64000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        cache_control: { type: "ephemeral" },
        system,
        output_config: { effort, format: { type: "json_schema", schema } },
        messages: [{ role: "user", content: user }]
      },
      { signal }
    );
    message = await stream.finalMessage();
  } catch (error) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    throw withKind(new Error(explainError(error)), errorKind(error), { retryAfterMs: retryAfterMs(error && error.headers) });
  }

  if (message.stop_reason === "refusal") {
    const why = message.stop_details && message.stop_details.explanation ? `: ${message.stop_details.explanation}` : "";
    throw new Error(`Claude відмовився обробляти цей текст${why}`);
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("Відповідь Claude обрізалась (задовгий сценарій для одного запиту).");
  }
  const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Claude повернув відповідь не у форматі JSON.");
  }
  return { data, usage: message.usage };
}

// ---------- Gateways: Inworld and WhiteTools (many models, OpenAI-compatible chat completions) ----------

const GATEWAYS = {
  inworld: {
    name: "Inworld",
    chatUrl: "https://api.inworld.ai/v1/chat/completions",
    modelsUrl: "https://api.inworld.ai/llm/v1alpha/models",
    defaultModel: "anthropic/claude-opus-5-5",
    // Inworld docs show "Basic <key>" (the key from the portal is already Base64); the OpenAI SDK sends "Bearer".
    // Basic first, Bearer if that is refused.
    schemes: ["Basic", "Bearer"],
    billing: "platform.inworld.ai → Billing"
  },
  whitetools: {
    name: "WhiteTools",
    chatUrl: "https://api.whitetools.dev/v1/chat/completions",
    modelsUrl: "https://api.whitetools.dev/v1/models",
    defaultModel: "claude-sonnet-5-5",
    schemes: ["Bearer"],
    billing: "whitetools.dev → баланс"
  }
};
const DEFAULT_INWORLD_MODEL = GATEWAYS.inworld.defaultModel;

function gatewayOf(provider) {
  return GATEWAYS[provider] || null;
}

async function gatewayFetch(gw, url, apiKey, init = {}) {
  let response;
  for (const scheme of gw.schemes) {
    response = await fetch(url, {
      ...init,
      headers: { ...(init.headers || {}), Authorization: `${scheme} ${apiKey}` }
    });
    if (response.status !== 401) return response;
  }
  return response;
}

async function gatewayErrorText(gw, response) {
  let text = "";
  try {
    text = await response.text();
  } catch {}
  let message = text;
  try {
    const json = JSON.parse(text);
    message = (json.error && (json.error.message || json.error)) || json.message || text;
  } catch {}
  message = String(message || "").slice(0, 400);
  if (response.status === 401 || response.status === 403) return `${gw.name} не прийняв ключ. Перевірте ключ в «Налаштуваннях».`;
  // Free plan: the answer is capped (e.g. 1000 tokens), too short for a world bible.
  const cap = /max tokens.*plan limit \((\d+)\)/i.exec(message);
  if (cap) {
    return `${gw.name}: на безкоштовному плані відповідь обмежена ${cap[1]} токенами — для біблії світу замало. Поповніть баланс (${gw.billing}), і обмеження зніметься.`;
  }
  if (/not available on your plan|billing method|unlock/i.test(message)) {
    return `${gw.name}: ця модель недоступна на вашому плані — потрібен спосіб оплати і поповнений баланс (${gw.billing}).`;
  }
  if (response.status === 402 || /balance|credit|insufficient|payment/i.test(message)) {
    return `На балансі ${gw.name} закінчились кошти (${gw.billing}).`;
  }
  if (response.status >= 500) return `${gw.name}: сервер тимчасово не відповідає (HTTP ${response.status}). ${message.slice(0, 160)}`.trim();
  if (response.status === 404 || (response.status !== 429 && /model/i.test(message))) return `${gw.name}: модель не знайдена або недоступна (${message})`;
  if (response.status === 429) return `${gw.name}: забагато запитів. Спробуйте трохи пізніше.`;
  return `${gw.name} HTTP ${response.status}: ${message}`;
}

function gatewayKind(status, message) {
  if (status === 402 || /закінчились кошти|[Пп]оповніть баланс|поповнений баланс/.test(message)) return "money";
  if (status === 401 || status === 403 || status === 404) return "access";
  return status === 429 || status === 408 || status >= 500 ? "wait" : "";
}

// Models list for the choice of model in the window. The answer's exact shape isn't documented,
// so model names are collected from any list in it.
async function listModels(provider, apiKey) {
  const gw = gatewayOf(provider);
  const response = await gatewayFetch(gw, gw.modelsUrl, apiKey);
  if (!response.ok) throw new Error(await gatewayErrorText(gw, response));
  const payload = await response.json();
  const list = Array.isArray(payload) ? payload : payload.models || payload.data || Object.values(payload).find(Array.isArray) || [];
  const names = new Set();
  for (const item of list) {
    if (typeof item === "string") names.add(item);
    else if (item && typeof item === "object") {
      const name = item.model || item.id || item.name || item.modelId || (item.spec && (item.spec.model || item.spec.name));
      if (name) names.add(String(name).replace(/^models\//, ""));
    }
  }
  return [...names].sort();
}

function stripFences(text) {
  return String(text || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

const listInworldModels = (apiKey) => listModels("inworld", apiKey);

async function callGateway(llm, { system, user, schema, signal }) {
  const gw = gatewayOf(llm.provider);
  const systemText = (Array.isArray(system) ? system.map((b) => b.text).join("\n\n") : system) +
    `\n\nОтвет — только один JSON-объект строго по этой JSON-схеме, без пояснений и без \`\`\`:\n${JSON.stringify(schema)}`;
  const body = {
    model: llm.model || gw.defaultModel,
    max_tokens: 32000,
    messages: [
      { role: "system", content: systemText },
      { role: "user", content: user }
    ],
    response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema } }
  };
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (signal && signal.aborted) throw new Error("Зупинено.");
    let response;
    try {
      response = await gatewayFetch(gw, gw.chatUrl, llm.apiKey, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (signal && signal.aborted) throw new Error("Зупинено.");
      lastError = withKind(new Error(`Немає зв'язку з ${gw.name}. Перевірте інтернет.`), "wait");
      await new Promise((r) => setTimeout(r, 3000 * attempt));
      continue;
    }
    if (!response.ok) {
      const message = await gatewayErrorText(gw, response);
      // Some models don't take a JSON schema: ask again without it (the schema is still in the instructions).
      if (response.status === 400 && body.response_format && /response_format|json_schema|schema/i.test(message)) {
        delete body.response_format;
        continue;
      }
      lastError = withKind(new Error(message), gatewayKind(response.status, message), { retryAfterMs: retryAfterMs(response.headers) });
      if (lastError.kind === "wait") {
        await new Promise((r) => setTimeout(r, 5000 * attempt));
        continue;
      }
      throw lastError;
    }
    const payload = await response.json();
    const choice = payload.choices && payload.choices[0];
    if (choice && choice.finish_reason === "length") {
      throw new Error("Відповідь моделі обрізалась (задовгий сценарій для одного запиту).");
    }
    const content = choice && choice.message ? choice.message.content : "";
    const text = Array.isArray(content) ? content.map((c) => c.text || "").join("") : content;
    try {
      return { data: JSON.parse(stripFences(text)), usage: payload.usage, answeredBy: payload.model || body.model };
    } catch {
      lastError = new Error("Модель повернула відповідь не у форматі JSON.");
    }
  }
  throw lastError;
}

// A tiny request (a fraction of a cent) that proves the chosen model really answers on this key and plan.
// Returns the name of the model that actually answered.
async function testModel(llm) {
  const gw = gatewayOf(llm.provider);
  const model = llm.model || gw.defaultModel;
  const response = await gatewayFetch(gw, gw.chatUrl, llm.apiKey, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: "user", content: "Reply with the single word OK." }] })
  });
  if (!response.ok) throw new Error(await gatewayErrorText(gw, response));
  const payload = await response.json();
  const choice = payload.choices && payload.choices[0];
  if (!choice || !choice.message) throw new Error("Модель не повернула відповіді.");
  return payload.model || model;
}

const testInworldModel = (llm) => testModel({ ...llm, provider: "inworld" });

function providerName(provider) {
  const gw = gatewayOf(provider);
  return gw ? gw.name : "Claude API";
}

// llm = { provider: "anthropic" | "inworld" | "whitetools", apiKey, model }
async function callJson(llm, { patience, ...options }) {
  return patience ? patience.run(() => callOnce(llm, options)) : callOnce(llm, options);
}

async function callOnce(llm, options) {
  if (!llm || !llm.apiKey) {
    throw new Error(`Не вписаний ключ ${providerName(llm && llm.provider)} («Налаштування» → «Ключі»).`);
  }
  if (gatewayOf(llm.provider)) return callGateway(llm, options);
  const result = await callAnthropic(makeClient(llm.apiKey), options);
  return { ...result, answeredBy: MODEL };
}

// ---------- bible ----------

function cleanId(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function normalizeBible(raw, style) {
  const bible = { ...raw, style_id: styleId(style), style: STYLES[styleId(style)].prefix, protagonist: cleanId(raw.protagonist) };
  const places = new Set();
  bible.locations = (Array.isArray(raw.locations) ? raw.locations : [])
    .map((l) => ({ id: cleanId(l.id), name: String(l.name || "").trim(), template: String(l.template || "").trim().replace(/[.\s]+$/, "") }))
    .filter((l) => l.id && l.template && !/[{}]/.test(l.template) && !places.has(l.id) && places.add(l.id));
  bible.characters = (raw.characters || []).map((c) => ({
    ...c,
    names: (Array.isArray(c.names) ? c.names : []).map((n) => String(n).trim()).filter((n) => /^[A-Z]/.test(n) && n.length >= 2),
    id: cleanId(c.id) || "character",
    states: (c.states || []).map((s) => ({
      ...s,
      id: cleanId(s.id) || "main",
      template: String(s.template || "").trim().replace(/[.\s]+$/, "")
    }))
  }));
  return bible;
}

// Returns a list of problems; empty = bible is complete.
function checkBible(bible) {
  const problems = [];
  if (!bible.characters || !bible.characters.length) problems.push("У біблії немає жодного персонажа.");
  const seen = new Set();
  for (const c of bible.characters || []) {
    if (!c.states || !c.states.length) problems.push(`${c.name}: немає жодного шаблону.`);
    for (const s of c.states || []) {
      const key = `${c.id}.${s.id}`;
      if (seen.has(key)) problems.push(`Повторюється мітка ${key}.`);
      seen.add(key);
      const missing = ["build", "hair", "marks", "clothing", "template"].filter((f) => !String(s[f] || "").trim());
      if (missing.length) problems.push(`${c.name} (${s.label}): не заповнено ${missing.join(", ")}.`);
      if (!Number.isInteger(s.age) || s.age <= 0 || s.age > 120) problems.push(`${c.name} (${s.label}): вік не числом.`);
      else if (!String(s.template).includes(String(s.age))) problems.push(`${c.name} (${s.label}): у шаблоні немає віку ${s.age}.`);
    }
  }
  return problems;
}

// Things that make a character drift from picture to picture. Worth one more try of the bible, not a failure.
const GARMENT =
  /\b(shirt|t-shirt|blouse|coat|overcoat|jacket|dress|trousers|pants|jeans|skirt|sweater|vest|waistcoat|hat|cap|scarf|headscarf|boots|shoes|cloak|cape|overalls?|shorts|gloves|apron|robe|uniform|raincoat|hoodie|suit|tie|belt)\b/gi;
const COLOUR =
  /\b(black|white|gr[ae]y|red|blue|green|brown|beige|khaki|cream|navy|yellow|orange|pink|purple|violet|tan|burgundy|teal|gold|golden|silver|olive|maroon|turquoise|crimson|charcoal|ivory|copper|scarlet|lilac|mustard|bronze|denim|straw)\b/i;
function weakSpots(bible) {
  const out = [];
  for (const c of bible.characters) {
    for (const s of c.states) {
      const t = String(s.template);
      const who = `${c.id}.${s.id}`;
      const mood = /\b(worried|sad|happy|smiling|angry|scared|frightened|anxious|cheerful|nervous|surprised|\w+ expression)\b/i.exec(t);
      if (mood) out.push(`${who}: убери из шаблона эмоцию «${mood[0]}»`);
      const prop = /\b(holding|carrying|clutching)\b[^,]*/i.exec(t);
      if (prop) out.push(`${who}: убери из шаблона предмет в руках «${prop[0]}»`);
      const change = /\b(later|at first|initially|eventually|sometimes|afterwards?|by the end)\b[^,]*/i.exec(t);
      if (change) out.push(`${who}: в шаблоне два момента («${change[0]}») — раздели на отдельные состояния`);
      const plainClothes = [];
      for (const m of t.matchAll(GARMENT)) {
        const before = t.slice(0, m.index).split(/,|\b(?:and|over|under|with|wearing)\b/i).pop();
        if (!COLOUR.test(before) && !COLOUR.test(t.slice(m.index, m.index + 40).split(/,|\band\b/)[0])) plainClothes.push(m[0]);
      }
      if (plainClothes.length) out.push(`${who}: назови цвет: ${plainClothes.join(", ")}`);
    }
  }
  return out;
}

function bibleToText(bible) {
  const lines = [];
  lines.push(`🏛 Библия мира: «${bible.title}» (${bible.title_en})`);
  lines.push(`Кратко: ${bible.summary}`);
  lines.push(`Сеттинг: ${bible.setting}`);
  lines.push(`Атмосфера: ${bible.atmosphere}`);
  lines.push(`Визуальный код: ${bible.visual_code}`);
  lines.push("");
  lines.push("📌 СТРОГИЕ ШАБЛОНЫ ПЕРСОНАЖЕЙ (копировать без изменений)");
  for (const c of bible.characters) {
    lines.push(`${c.name} (${c.role}):`);
    for (const s of c.states) lines.push(`(${s.label}) [${c.id}.${s.id}]: ${s.template}`);
  }
  if (bible.locations && bible.locations.length) {
    lines.push("");
    lines.push("🏠 ПОСТОЯННЫЕ МЕСТА И ПРЕДМЕТЫ (копировать без изменений)");
    for (const l of bible.locations) lines.push(`${l.name} [place.${l.id}]: ${l.template}`);
  }
  lines.push("");
  lines.push("🎬 СТИЛЬ ПРОМПТОВ (неизменный)");
  lines.push(styleOf(bible).prefix);
  return `${lines.join("\n")}\n`;
}

async function makeBible({ llm, scriptText, style, signal, log, patience }) {
  let lastProblems = [];
  let spare = null; // complete, but with weak spots
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const extra = lastProblems.length
      ? `\n\nВ прошлой версии были ошибки, исправь их:\n- ${lastProblems.join("\n- ")}`
      : "";
    log(`Біблія світу: запит до ${llmLabel(llm)}${attempt > 1 ? ` (спроба ${attempt})` : ""}...`);
    const { data, answeredBy } = await callJson(llm, {
      system: BIBLE_SYSTEM + STYLES[styleId(style)].bible,
      user: `МОЙ СЦЕНАРИЙ:\n\n${scriptText}${extra}`,
      schema: BIBLE_SCHEMA,
      effort: "high",
      signal,
      patience
    });
    log(`Біблію написала модель: ${answeredBy}`);
    const bible = normalizeBible(data, style);
    bible.written_by = answeredBy;
    lastProblems = checkBible(bible);
    if (!lastProblems.length) {
      const weak = weakSpots(bible);
      if (!weak.length) return bible;
      if (spare) return weakSpots(spare).length < weak.length ? spare : bible; // asked once already: the better one
      spare = bible;
      lastProblems = weak;
      log(`Біблія: уточнюю описи персонажів (${weak.length}), щоб одяг і вигляд не змінювались у кадрах.`);
      continue;
    }
    if (spare) return spare;
    log(`Біблія неповна: ${lastProblems.join(" ")}`);
  }
  if (spare) return spare;
  throw new Error(`Не вдалося отримати повну біблію: ${lastProblems.join(" ")}`);
}

// ---------- prompts ----------

function templateMap(bible) {
  const map = new Map();
  for (const l of bible.locations || []) map.set(`place.${l.id}`, l.template);
  for (const c of bible.characters) for (const s of c.states) map.set(`${c.id}.${s.id}`, s.template);
  return map;
}

function capitalizeFirst(text) {
  return text.replace(/^\s*([a-z])/, (m, ch) => m.replace(ch, ch.toUpperCase()));
}

const LABEL = /\{\s*([a-z0-9_]+)\s*\.\s*([a-z0-9_]+)\s*\}/gi;

// Labels of the characters in a scene, in order, each once: ["arthur.main", "leo.main"].
function sceneCharacters(scene) {
  const out = [];
  for (const m of String(scene || "").matchAll(LABEL)) {
    const key = `${m[1]}.${m[2]}`.toLowerCase();
    if (!key.startsWith("place.") && !out.includes(key)) out.push(key);
  }
  return out;
}

// Words that mean somebody is in the picture. Hands and faces are people too, unless it is a clock.
const PEOPLE =
  /\b(he|she|his|her|him|hers|they|their|man|men|woman|women|boys?|girls?|child|children|kids?|baby|person|people|someone|somebody|figures?|silhouettes?|crowds?|family|families|couple|villagers?|townspeople|townsfolk|soldiers?|guards?|workers?|sailors?|fishermen|fisherman|farmers?|guests?|customers?|neighbou?rs?|passengers?|pedestrians?|strangers?|students?|teachers?|doctors?|nurses?|servants?|officers?|knights?|kings?|queens?|narrator|crew|onlookers?|bystanders?|stick(?:m[ae]n|wom[ae]n)|grandfather|grandmother|father|mother|son|daughter|brothers?|sisters?)\b/i;
const BODY = /\b(hands?|fingers?|faces?|eyes?|arms?|shoulders?|feet|lips|palms?|fists?)\b/i;
const showsPeople = (scene) => {
  const text = String(scene || "").replace(LABEL, " ").replace(/\bno (people|one|persons?)\b/gi, " ");
  return PEOPLE.test(text) || (BODY.test(text) && !/\b(clocks?|watch|dial)\b/i.test(text));
};

// Scene with {char.state} labels -> final prompt. Returns { prompt, problems }.
// A scene with nobody in it says so: the style speaks of "realistic people", and a stranger gets drawn otherwise.
function buildPrompt(scene, templates, { plain = false, style = STYLES.realistic } = {}) {
  const problems = [];
  let text = String(scene || "").trim();
  text = text.replace(/^\s*2-dimensional (?:realistic|flat cartoon stickman) style[^.]*\.\s*/i, ""); // model added the style anyway
  const empty = !plain && text && !sceneCharacters(text).length && !showsPeople(text);
  text = text.replace(LABEL, (match, c, s) => {
    const key = `${c.toLowerCase()}.${s.toLowerCase()}`;
    if (!templates.has(key)) {
      problems.push(`невідома мітка ${match}`);
      return match;
    }
    return templates.get(key);
  });
  if (/[{}]/.test(text)) problems.push("залишились фігурні дужки");
  if (!text) problems.push("порожня сцена");
  text = capitalizeFirst(text.replace(/\s+/g, " ").trim());
  if (text && !/[.!?]$/.test(text)) text += ".";
  if (empty && !/no people/i.test(text)) text += " No people in the frame.";
  return { prompt: `${style.prefix}. ${text}`, problems };
}

// Is a saved prompt what the bible says? Prompts made before "No people in the frame" count as right too.
function promptMatches(saved, templates, style) {
  return [false, true].some((plain) => {
    const r = buildPrompt(saved.scene, templates, { plain, style });
    return !r.problems.length && r.prompt === saved.prompt;
  });
}

// ---------- the autopilot: every scene is checked before any picture is made ----------
// Taken from the Комбайн's autopilot: a character named in a scene but not marked is drawn as a random person.

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "a letter from Arthur", "a photo of Arthur": spoken of, not in the picture.
const ONLY_MENTIONED = /\b(about|for|named|name|from|remember(?:s|ing)?|think(?:s|ing)? of|photo(?:graph)? of|picture of|portrait of|letter (?:to|from)|without|like)\s+$/i;

function namedCharacters(scene, bible) {
  const text = String(scene || "").replace(LABEL, " ").replace(/"[^"]{1,300}"/g, " ");
  const marked = new Set(sceneCharacters(scene).map((k) => k.split(".")[0]));
  const owners = new Map(); // name -> character ids: a name two characters share proves nothing
  for (const c of bible.characters) {
    const names = new Set(c.names && c.names.length ? c.names : [c.id.charAt(0).toUpperCase() + c.id.slice(1)]);
    if (c.id === bible.protagonist) for (const n of ["Narrator", "narrator"]) names.add(n);
    for (const n of names) if (n.length >= 3) owners.set(n, [...(owners.get(n) || []), c.id]);
  }
  const found = new Map();
  for (const [name, ids] of [...owners].sort((a, b) => b[0].length - a[0].length)) {
    if (ids.length !== 1 || marked.has(ids[0]) || found.has(ids[0])) continue;
    for (const m of text.matchAll(new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`, "g"))) {
      if (ONLY_MENTIONED.test(text.slice(0, m.index))) continue;
      found.set(ids[0], name);
      break;
    }
  }
  return found;
}

// The state a character has in the nearest line, so a name gets the right age and clothes.
function nearestState(id, n, result, bible) {
  const c = bible.characters.find((x) => x.id === id);
  let best = null;
  for (const [k, p] of result) {
    const label = sceneCharacters(p.scene).find((l) => l.split(".")[0] === id);
    if (label && (!best || Math.abs(k - n) < best.far)) best = { label, far: Math.abs(k - n) };
  }
  return best ? best.label : `${c.id}.${c.states[0].id}`;
}

function labelsList(bible) {
  const rows = [];
  for (const l of bible.locations || []) rows.push(`{place.${l.id}} — ${l.name}: ${l.template}`);
  for (const c of bible.characters) {
    for (const s of c.states) rows.push(`{${c.id}.${s.id}} — ${c.name}, ${s.label}: ${s.template}`);
  }
  return rows.join("\n");
}

// lines: [{n, text}]. Returns Map n -> { scene, prompt }.
async function makePrompts({ llm, bible, lines, existing = new Map(), signal, log, patience, onBatch = async () => {} }) {
  const templates = templateMap(bible);
  const fullScript = lines.map((l) => `${l.n} ${l.text}`).join("\n");
  const system = [
    { type: "text", text: PROMPTS_SYSTEM_HEAD + styleOf(bible).prompts },
    {
      type: "text",
      text: `БИБЛИЯ МИРА:\n${bibleToText(bible)}\nМЕТКИ ПЕРСОНАЖЕЙ, МЕСТ И ПРЕДМЕТОВ (используй только их):\n${labelsList(bible)}\n\nВЕСЬ СЦЕНАРИЙ ПО СТРОКАМ (для понимания контекста):\n${fullScript}`
    }
  ];

  const result = new Map(existing);
  let todo = lines.filter((l) => !result.has(l.n));
  for (let round = 1; round <= 3 && todo.length; round += 1) {
    if (round > 1) log(`Промти: дозапит для ${todo.length} рядків (${todo.map((l) => l.n).join(", ")})...`);
    for (let i = 0; i < todo.length; i += PROMPT_BATCH) {
      if (signal && signal.aborted) throw new Error("Зупинено.");
      const batch = todo.slice(i, i + PROMPT_BATCH);
      const first = batch[0].n;
      const last = batch[batch.length - 1].n;
      log(`Промти: рядки ${first}–${last} (${batch.length} шт.), запит до ${llmLabel(llm)}...`);
      const { data, answeredBy } = await callJson(llm, {
        system,
        user: `СТРОКИ — напиши ровно ${batch.length} промтов, по одному на каждую строку:\n${batch.map((l) => `${l.n} ${l.text}`).join("\n")}`,
        schema: PROMPTS_SCHEMA,
        effort: "medium",
        signal,
        patience
      });
      log(`Промти ${first}–${last} написала модель: ${answeredBy}`);
      const wanted = new Set(batch.map((l) => l.n));
      for (const item of data.prompts || []) {
        if (!wanted.has(item.n) || result.has(item.n)) continue;
        const { prompt, problems } = buildPrompt(item.scene, templates, { style: styleOf(bible) });
        if (problems.length) {
          log(`Промт ${item.n} відхилено: ${problems.join(", ")}`);
          continue;
        }
        result.set(item.n, { scene: item.scene, prompt, model: answeredBy });
      }
      await onBatch(result);
    }
    todo = lines.filter((l) => !result.has(l.n));
  }
  await autopilot({ llm, system, bible, lines, templates, result, done: new Set(existing.keys()), signal, log, patience });
  await onBatch(result);
  return result;
}

async function autopilot({ llm, system, bible, lines, templates, result, done, signal, log, patience }) {
  const fresh = lines.filter((l) => result.has(l.n) && !done.has(l.n)); // prompts of an earlier run stay as they are
  if (!fresh.length) return;
  const set = (n, scene, model) => {
    const { prompt, problems } = buildPrompt(scene, templates, { style: styleOf(bible) });
    if (problems.length) return false;
    result.set(n, { scene, prompt, model });
    return true;
  };

  // 1. People without a label and without a name: the model is asked once more, for these lines only.
  const strangers = fresh.filter((l) => {
    const { scene } = result.get(l.n);
    return !sceneCharacters(scene).length && !namedCharacters(scene, bible).size && showsPeople(scene);
  });
  let rewritten = 0;
  if (strangers.length) {
    log(`Автопілот: у рядках ${strangers.map((l) => l.n).join(", ")} є люди без позначки персонажа — уточнюю.`);
    try {
      for (let i = 0; i < strangers.length; i += PROMPT_BATCH) {
        const batch = strangers.slice(i, i + PROMPT_BATCH);
        const { data, answeredBy } = await callJson(llm, {
          system,
          user: `В этих сценах есть люди без метки, поэтому вместо героя нарисуется случайный человек. Перепиши ровно ${batch.length} сцен. Если это персонаж из библии (в том числе только руки, лицо, силуэт) — поставь его метку. Если люди там не нужны — убери их из сцены. Безымянную толпу на фоне оставь, но пиши "seen from afar, faces not visible".\n${batch.map((l) => `${l.n} СТРОКА: ${l.text}\n${l.n} СЦЕНА: ${result.get(l.n).scene}`).join("\n")}`,
          schema: PROMPTS_SCHEMA,
          effort: "medium",
          signal,
          patience
        });
        const wanted = new Set(batch.map((l) => l.n));
        for (const item of data.prompts || []) if (wanted.delete(item.n) && set(item.n, item.scene, answeredBy)) rewritten += 1;
      }
    } catch (error) {
      if (signal && signal.aborted) throw error;
      log(`Автопілот: уточнити не вдалося (${error.message}) — лишаю ці сцени як є.`);
    }
  }

  // 2. A character called by name but not marked gets the label here, by the program itself.
  const named = [];
  for (const l of fresh) {
    const p = result.get(l.n);
    const missing = namedCharacters(p.scene, bible);
    if (!missing.size) continue;
    const extra = [...missing].map(([id, name]) => `${/^narrator$/i.test(name) ? "The narrator" : name} is {${nearestState(id, l.n, result, bible)}}.`);
    if (set(l.n, `${p.scene.trim().replace(/[.\s]*$/, ".")} ${extra.join(" ")}`, p.model)) named.push(l.n);
  }

  const empty = fresh.filter((l) => / No people in the frame\.$/.test(result.get(l.n).prompt)).length;
  log(
    `Автопілот: перевірено ${fresh.length} сцен. Дописано персонажів: ${named.length}${named.length ? ` (рядки ${named.join(", ")})` : ""}, уточнено сцен: ${rewritten}, кадрів без людей: ${empty}.`
  );
}

// ---------- character sheets ----------

// One picture with the character from all sides: the sample for every frame with them.
function sheetPrompt(template, { sameFace = false, style = STYLES.realistic } = {}) {
  const same = sameFace ? " The attached sheet shows the same character at another moment: keep exactly the same face, only the age, hair and clothes follow the description above." : "";
  return `${style.prefix}. Character reference sheet of ONE single character: ${template}.${same} Layout on one wide image: on the left a large head-and-shoulders portrait looking straight at the viewer; to the right the same character standing at full height three times side by side at the same scale: front view, side profile, back view, head to toe visible, arms down, calm neutral expression. The face, hair, body and the complete outfit are exactly the same in every view. Plain light-grey studio backdrop, soft even light. No text, no labels, no props, no other people.`;
}

// Tells the model which attached sheet is whom: "the 70-year-old man (short white hair)".
function samplesNote(states) {
  const order = ["first", "second", "third", "fourth", "fifth"];
  const who = states.map((s, i) => {
    const m = /(\d{1,3}-year-old)\s+([a-z]+)/i.exec(s.template);
    const hair = String(s.hair || "").trim();
    return `the ${order[i]} one is the ${m ? `${m[1]} ${m[2]}` : "character"}${hair && /^[\x20-\x7e]{3,80}$/.test(hair) ? ` (${hair})` : ""}`;
  });
  return ` The attached character sheet${states.length > 1 ? "s show" : " shows"} exactly how the character${states.length > 1 ? "s look" : " looks"}: ${who.join(", ")}. Keep the same faces, hair and clothes. Draw one single scene, not a sheet, without the grey backdrop.`;
}

function llmLabel(llm) {
  const gw = llm && gatewayOf(llm.provider);
  return gw ? `${gw.name} (${llm.model || gw.defaultModel})` : `Claude (${MODEL})`;
}

module.exports = {
  STYLES,
  styleId,
  styleOf,
  MODEL,
  DEFAULT_INWORLD_MODEL,
  makeBible,
  makePrompts,
  bibleToText,
  checkBible,
  buildPrompt,
  promptMatches,
  sceneCharacters,
  sheetPrompt,
  samplesNote,
  weakSpots,
  templateMap,
  explainError,
  makeClient,
  GATEWAYS,
  providerName,
  listModels,
  testModel,
  listInworldModels,
  testInworldModel
};
