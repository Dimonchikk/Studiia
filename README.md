<div align="center">

<img src="site/img/icon.svg" width="120" height="120" alt="Студія">

# Студія

**Пишеш текст, отримуєш готове відео.**<br>
Озвучка, картинки за промтами й монтаж із субтитрами в одній програмі, українською.<br>
Озвучка працює одразу, без ключів і реєстрації.<br>
Claude може сам працювати у «Студії»: з комп'ютера, браузера й телефона.

[![Build](https://img.shields.io/github/actions/workflow/status/Dimonchikk/Studiia/build.yml?branch=main&label=Build&logo=github)](https://github.com/Dimonchikk/Studiia/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/Dimonchikk/Studiia?label=Release&color=3fb950)](https://github.com/Dimonchikk/Studiia/releases/latest)
[![License](https://img.shields.io/badge/License-MIT-3fb950)](LICENSE)
[![Завантажень](https://img.shields.io/github/downloads/Dimonchikk/Studiia/Studiia-setup.exe?label=Завантажень&color=3fb950)](https://github.com/Dimonchikk/Studiia/releases)
[![Windows](https://img.shields.io/badge/Windows-10%2F11-0078d4)](#встановлення)
[![Electron](https://img.shields.io/badge/Electron-45-9feaf9?logo=electron&logoColor=white)](#збірка)
[![Розмір](https://img.shields.io/badge/Розмір-~211%20МБ-e5534b)](https://github.com/Dimonchikk/Studiia/releases/latest)

### [⬇️ Завантажити останній реліз](https://github.com/Dimonchikk/Studiia/releases/latest) · [Встановлення](#встановлення) · [Можливості](#можливості) · [Збірка](#збірка) · [Сайт](https://dimonchikk.github.io/Studiia/)

<hr>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/img/home-dark.png">
  <img src="site/img/home-light.png" width="820" alt="«Початок»: озвучити текст, намалювати картинки, зробити відео">
</picture>

</div>

## Можливості

| | |
|---|---|
| **Озвучка** | Текст стає mp3: окремо кожен рядок або все одним файлом. Голоси Microsoft Edge, ключі не потрібні. |
| **Картинки** | Один промт дає одну картинку. Cloudflare Workers AI або Google Flow, формати 16:9, 9:16 і 1:1. |
| **Відео** | Сценарій проходить весь шлях: промти, озвучка, картинки, перевірка кадрів, монтаж із субтитрами. Для YouTube (16:9), Shorts, Reels і TikTok (9:16) або квадрат. |
| **Стандартні налаштування** | Працює одразу після встановлення. Свої налаштування можна зробити стандартними однією кнопкою. |
| **Claude і GPT** | Підключення через MCP: ШІ сам додає тексти й запускає роботу. Є доступ із телефона через Tailscale з паролем. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/img/pictures-dark.png">
  <img src="site/img/pictures-light.png" width="820" alt="Розділ «Картинки»">
</picture>

## Встановлення

1. Завантаж `Studiia-setup.exe` з [останнього релізу](https://github.com/Dimonchikk/Studiia/releases/latest) і запусти. Папку можна вибрати, права адміністратора не потрібні.
2. Якщо з'явиться синє вікно Windows, натисни «Докладніше» → «Виконати однаково»: програма не має платного цифрового підпису.
3. На «Початку» натисни «Приклад» і послухай результат. Для картинок і відео ключі додаються в «Налаштуваннях» кнопками «Підключити».

Ключі й налаштування лежать у `Документи\Студія`, готові роботи на робочому столі в папці «Студія». Нову версію знаходить кнопка «Оновлення» у програмі, файли при цьому лишаються.

Повна інструкція: [installer/ЯК КОРИСТУВАТИСЬ.txt](installer/ЯК%20КОРИСТУВАТИСЬ.txt).

## Збірка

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

## Ліцензія

Код «Студії»: [MIT](LICENSE) © Дмитро Бричнік.

FFmpeg (GPL v3), edge-tts, Python, Electron і бібліотеки Node.js поширюються на своїх умовах: [installer/ЛІЦЕНЗІЇ.txt](installer/ЛІЦЕНЗІЇ.txt).
