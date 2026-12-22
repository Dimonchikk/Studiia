<div align="center">

<img src="site/img/icon.svg" width="104" height="104" alt="Студія">

# Студія

**Пишеш текст, отримуєш відео.**<br>
Озвучка, картинки за промтами й монтаж в одній програмі для Windows, українською.

[![Build](https://img.shields.io/github/actions/workflow/status/Dimonchikk/Studiia/build.yml?label=Build&logo=github)](https://github.com/Dimonchikk/Studiia/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/Dimonchikk/Studiia?label=Release&color=4c1)](https://github.com/Dimonchikk/Studiia/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-10%2F11-0078d4)](#встановлення)

### [Завантажити](https://github.com/Dimonchikk/Studiia/releases/latest) · [Сайт](https://dimonchikk.github.io/Studiia/) · [Встановлення](#встановлення) · [Збирання](#збирання)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/img/voice-dark.png">
  <img src="site/img/voice-light.png" width="820" alt="Розділ «Озвучка»">
</picture>

</div>

## Розділи

| | |
|---|---|
| **Озвучка** | Текст стає mp3, один рядок дає один файл. Голоси Microsoft Edge, ключі не потрібні. |
| **Картинки** | Один промт дає одну картинку. Cloudflare Workers AI або Google Flow, формати 16:9, 9:16 і 1:1. |
| **Відео** | Сценарій проходить весь шлях: промти, озвучка, картинки, перевірка кадрів, монтаж із субтитрами. |
| **Claude і GPT** | Підключення через MCP: ШІ сам додає тексти й запускає роботу. Є доступ із телефона через Tailscale з паролем. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/img/pictures-dark.png">
  <img src="site/img/pictures-light.png" width="820" alt="Розділ «Картинки»">
</picture>

## Встановлення

1. Завантаж `Studiia-setup.exe` з [останнього релізу](https://github.com/Dimonchikk/Studiia/releases/latest) і запусти. Права адміністратора не потрібні.
2. Якщо з'явиться синє вікно Windows, натисни «Докладніше» → «Виконати однаково»: програма не має платного цифрового підпису.
3. Почни з «Озвучки». Для картинок і відео ключі додаються в «Налаштуваннях» кнопками «Підключити».

Ключі й налаштування лежать у `Документи\Студія`, готові роботи на робочому столі в папці «Студія». Оновлення їх не чіпає.

Повна інструкція: [installer/ЯК КОРИСТУВАТИСЬ.txt](installer/ЯК%20КОРИСТУВАТИСЬ.txt).

## Збирання

Інсталятор збирає [GitHub Actions](.github/workflows/build.yml) на Windows. Після збирання він сам ставить програму, запускає її, перевіряє оновлення поверх і видалення.

На своєму комп'ютері (потрібні Node.js 22+, Python 3.12+ і NSIS 3):

```powershell
pwsh ./installer/build.ps1   # результат: dist\Studiia-setup.exe
```

**Новий реліз:** зміни `version` в `app/package.json`, допиши розділ у [CHANGES.md](CHANGES.md), запусти *Actions → Build → Run workflow* з цим номером. З'явиться чернетка релізу, її треба опублікувати вручну.

| Папка | Що там |
|---|---|
| `app/electron` | вікно програми |
| `app/src` | сервер, озвучка, картинки, монтаж, MCP |
| `app/src/public` | інтерфейс |
| `installer` | збирання, інсталятор і його перевірка |
| `site` | сайт |

## Чужі програми всередині

FFmpeg (GPL v3), edge-tts, Python, Electron і бібліотеки Node.js поширюються на своїх умовах: [installer/ЛІЦЕНЗІЇ.txt](installer/ЛІЦЕНЗІЇ.txt).
