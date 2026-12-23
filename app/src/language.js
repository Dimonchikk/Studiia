"use strict";

// Which language a script is written in, and the voice to read it with. Works offline, from the text alone:
// the alphabet first, then how many of the commonest little words of each language the text has.

// voice: used until the user picks another one for that language (names from the Edge voice list).
const LANGUAGES = {
  en: { name: "англійська", voice: "en-US-ChristopherNeural", words: "the and of to a in is was he she it that for his her with you they had on at as but not be this from were have him them what would when there been who will into if out up" },
  es: { name: "іспанська", voice: "es-CO-GonzaloNeural", words: "el la los las de que y en un una por con no se su sus para es era lo le como más pero había si al del ella él cuando todo esta este fue muy sin sobre ya porque hasta desde nunca" },
  fr: { name: "французька", voice: "fr-FR-YvesNeural", words: "le la les de des du et en un une que qui il elle dans est était pas ne pour sur avec au aux ce cette son sa ses mais plus je nous vous ils par tout comme d l qu c n s j avait" },
  de: { name: "німецька", voice: "de-DE-ChristophNeural", words: "der die das und in zu den dem ein eine einen einer war ist nicht er sie es mit sich auf für von dass als auch an aus hatte ihr ihm wie aber nach noch wenn wurde ich wir im am" },
  it: { name: "італійська", voice: "it-IT-DiegoNeural", words: "il lo la gli le di che e un una in per con non si era è del della dei al alla suo sua come ma più da sono ha aveva nel nella lui lei quando anche questo questa ogni mai" },
  pt: { name: "португальська", voice: "pt-BR-AntonioNeural", words: "o a os as de que e em um uma para com não se seu sua do da dos das no na por mais como mas era foi ele ela ao à quando muito já estava isso você nos pelo pela até também" },
  nl: { name: "нідерландська", voice: "nl-NL-MaartenNeural", words: "de het een en van in is was dat die niet op te zijn met voor hij zij ze aan er maar om als ook had naar uit bij nog door over haar hem toen werd" },
  pl: { name: "польська", voice: "pl-PL-MarekNeural", words: "i w z na do się nie że to jest był była o jak ale po od za co tak jego jej ich przez już tylko kiedy który która dla było być czy ze" },
  cs: { name: "чеська", voice: "cs-CZ-AntoninNeural", words: "a v na se že je to s z do byl byla ale jako za po tak jeho její už by co když který která pro bylo být nebo ve si jsem" },
  sk: { name: "словацька", voice: "sk-SK-LukasNeural", words: "a v na sa že je to s z do bol bola ale ako za po tak jeho jej už by čo keď ktorý ktorá pre bolo byť alebo vo si som" },
  hr: { name: "хорватська", voice: "hr-HR-SreckoNeural", words: "i u je na se da to s za od bio bila ali kao po tako njegov njezin već bi što kad koji koja nije biti ili iz su sam ga" },
  ro: { name: "румунська", voice: "ro-RO-EmilNeural", words: "și în de la a cu pe nu o un că din era este care pentru se sa său mai dar ca fost lui ei el ea când au avea ce prin fi" },
  hu: { name: "угорська", voice: "hu-HU-TamasNeural", words: "a az és hogy nem egy volt is de meg ez azt csak már el mint ha még ki mert van vagy minden aki ő neki amikor" },
  tr: { name: "турецька", voice: "tr-TR-AhmetNeural", words: "ve bir bu da de o için ile çok ama gibi daha ne kadar sonra onun ona her değil var olarak ben en ki zaman hiç" },
  sv: { name: "шведська", voice: "sv-SE-MattiasNeural", words: "och att det i en som på är av för med den var han hon inte ett till sig men de om hade från när så jag" },
  da: { name: "данська", voice: "da-DK-JeppeNeural", words: "og at det i en som på er af for med den var han hun ikke et til sig men de om havde fra da så jeg blev" },
  nb: { name: "норвезька", voice: "nb-NO-FinnNeural", words: "og å det i en som på er av for med den var han hun ikke et til seg men de om hadde fra da så jeg ble" },
  fi: { name: "фінська", voice: "fi-FI-HarriNeural", words: "ja on ei että se oli hän mutta kun niin kuin hänen joka ovat myös vain jos sen olla mitä nyt ne sitten minä" },
  id: { name: "індонезійська", voice: "id-ID-ArdiNeural", words: "yang dan di itu dengan untuk tidak ini dari dalam akan pada juga ke karena ada dia mereka saya sudah seorang telah oleh" },
  vi: { name: "в'єтнамська", voice: "vi-VN-NamMinhNeural", words: "và của là có một không được cho người đã trong với anh những này đó để khi ở cô đến như nhưng" },
  uk: { name: "українська", voice: "uk-UA-OstapNeural" },
  ru: { name: "російська", voice: "ru-RU-DmitryNeural" },
  bg: { name: "болгарська", voice: "bg-BG-BorislavNeural" },
  el: { name: "грецька", voice: "el-GR-NestorasNeural" },
  he: { name: "іврит", voice: "he-IL-AvriNeural" },
  ar: { name: "арабська", voice: "ar-SA-HamedNeural" },
  hi: { name: "гінді", voice: "hi-IN-MadhurNeural" },
  th: { name: "тайська", voice: "th-TH-NiwatNeural" },
  ja: { name: "японська", voice: "ja-JP-KeitaNeural" },
  ko: { name: "корейська", voice: "ko-KR-InJoonNeural" },
  zh: { name: "китайська", voice: "zh-CN-YunxiNeural" }
};

const WORDS = Object.entries(LANGUAGES).filter(([, l]) => l.words).map(([code, l]) => [code, new Set(l.words.split(" "))]);
const ALPHABETS = { el: "Greek", he: "Hebrew", ar: "Arabic", hi: "Devanagari", th: "Thai", ko: "Hangul", ja: "Hiragana", kana: "Katakana", zh: "Han", cyrillic: "Cyrillic", latin: "Latin" };

// "en", "es", ... or "" when the text is too short or too mixed to be sure.
function detectLanguage(text) {
  const sample = String(text || "").slice(0, 20000).toLowerCase();
  const count = (re) => (sample.match(re) || []).length;
  const found = Object.entries(ALPHABETS).map(([key, script]) => [key, count(new RegExp(`\\p{Script=${script}}`, "gu"))]);
  const amount = Object.fromEntries(found);
  // Japanese mixes its own letters with Chinese characters; Chinese has none of them.
  if (amount.ja + amount.kana > (amount.zh + amount.ja + amount.kana) * 0.1) {
    amount.ja += amount.kana + amount.zh;
    amount.zh = 0;
  }
  amount.kana = 0;
  const [alphabet, letters] = Object.entries(amount).sort((a, b) => b[1] - a[1])[0];
  if (letters < 4) return "";
  if (alphabet === "cyrillic") {
    const ukrainian = count(/[іїєґ]/g), russian = count(/[ыэё]/g), hard = count(/ъ/g);
    if (ukrainian > russian) return "uk";
    if (russian) return "ru";
    if (hard > letters * 0.005) return "bg";
    // No letter tells: a few little words do, otherwise it is Ukrainian.
    return /(^|[^\p{L}])(и|что|как|или|только|привет|если|его|был|была|они)(?![\p{L}])/u.test(sample) ? "ru" : "uk";
  }
  if (alphabet !== "latin") return alphabet;

  const tokens = sample.match(/\p{L}+/gu) || [];
  const scores = WORDS.map(([code, set]) => [code, tokens.filter((t) => set.has(t)).length]).sort((a, b) => b[1] - a[1]);
  const [best, second] = scores;
  const sure = best[1] >= 2 && best[1] >= tokens.length * 0.15 && best[1] >= second[1] * 1.15;
  return sure ? best[0] : "";
}

const voiceLanguage = (voice) => String(voice || "").split("-")[0];

module.exports = { LANGUAGES, detectLanguage, voiceLanguage };
