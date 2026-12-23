import atexit
import os
import json
import random
import re
import shutil
import struct
import subprocess
import time
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Optional


# =========================
# PATHS
# =========================
# Студія: the montage runs on a project folder (STUDIO_MONTAGE_PROJECT). Shared things
# (music/, talking_logo/, fonts/) live once in STUDIO_MONTAGE_ASSETS (Документи\Студія\монтаж);
# a project's own non-empty music/, talking_logo/ or fonts/ folder wins over the shared one.
BASE_DIR = Path(os.environ.get("STUDIO_MONTAGE_PROJECT") or Path(__file__).resolve().parent)
ASSETS_DIR = Path(os.environ.get("STUDIO_MONTAGE_ASSETS") or BASE_DIR)


def _asset_dir(name: str) -> Path:
    own = BASE_DIR / name
    if own.is_dir() and any(p.is_file() for p in own.iterdir()):
        return own
    return ASSETS_DIR / name


MEDIA_DIR = BASE_DIR / "media"
AUDIO_DIR = BASE_DIR / "audio"          # сюда кладём аудио-части: 000.mp3, 001.mp3 ...

OUTPUT_DIR = BASE_DIR / "output"
SEGMENTS_DIR = BASE_DIR / "output_segments"
REPLACEMENT_DIR = BASE_DIR / "replacement_video"
FINAL_VIDEO_PATH = BASE_DIR / "final_video.mp4"

AVATAR_MAP_FILE = BASE_DIR / "avatar_map.txt"
LINES_FILE = BASE_DIR / "lines.txt"       # текст абзацев для субтитров
# Студія: a font put by the user into fonts\ wins; without it the program's own one, which has Cyrillic.
FONTS_DIR = _asset_dir("fonts")
if not (FONTS_DIR.is_dir() and any(p.suffix.lower() in (".ttf", ".otf") for p in FONTS_DIR.iterdir())):
    FONTS_DIR = Path(__file__).resolve().parent / "fonts"
SUBTITLE_TEMP_DIR = (
    Path(tempfile.gettempdir()) / f"manhwa_ass_{os.getpid()}"
)

FFMPEG_EXE = os.environ.get("STUDIO_FFMPEG") or r"C:\bin\ffmpeg.exe"
FFPROBE_EXE = os.environ.get("STUDIO_FFPROBE") or r"C:\bin\ffprobe.exe"


# =========================
# SETTINGS
# =========================
# Студія: the size of the video comes from the program (9:16 for Shorts and Reels, 1:1, 16:9).
VIDEO_WIDTH, VIDEO_HEIGHT = (int(v) for v in (os.environ.get("STUDIO_MONTAGE_SIZE") or "1920x1080").split("x"))
FPS = int(os.environ.get("STUDIO_MONTAGE_FPS") or 60)
CRF = "20"
MIN_SEGMENT_DURATION = 0.08

# Видео:
# stretch = растягивать видео по времени до длины сегмента
# loop    = зацикливать до длины сегмента
VIDEO_FIT_MODE = "stretch"
VIDEO_CROP_SCALE = 1.17

RANDOMIZE_EFFECTS = True
RANDOM_SEED = 42

ENABLE_FADE = True

# =========================
# СУБТИТРЫ (вжигаются в кадр, стиль как в recap-драме)
# Текст берётся из lines.txt: абзац N -> сегмент NNN. Каждый абзац режется на
# короткие фразы и распределяется по времени сегмента пропорционально длине фраз.
# Шрифт Mitr Bold лежит в fonts/Mitr-Bold.ttf и подхватывается через fontsdir
# (в Windows устанавливать не нужно).
# =========================
ENABLE_SUBTITLES = True


def _font_family(folder: Path) -> str:
    """The family name inside the first font file of the folder."""
    for file in sorted(folder.glob("*")) if folder.is_dir() else []:
        if file.suffix.lower() not in (".ttf", ".otf"):
            continue
        try:
            data = file.read_bytes()
            tables = {data[12 + i * 16:16 + i * 16]: struct.unpack(">II", data[20 + i * 16:28 + i * 16])
                      for i in range(struct.unpack(">H", data[4:6])[0])}
            at = tables[b"name"][0]
            count, strings = struct.unpack(">HH", data[at + 2:at + 6])
            for i in range(count):
                platform, _, _, name_id, size, start = struct.unpack(">6H", data[at + 6 + i * 12:at + 18 + i * 12])
                if name_id == 1 and platform == 3:
                    return data[at + strings + start:at + strings + start + size].decode("utf-16-be")
        except Exception:
            continue
    return "Arial"


SUB_FONT = _font_family(FONTS_DIR)
SUB_FONT_SIZE = 108                  # размер для 1080p
SUB_BOLD = False                     # Студія: the font file is already bold
SUB_PRIMARY_COLOR = "&H00FFFFFF"     # текст: белый (формат ASS = &HAABBGGRR)
SUB_OUTLINE_COLOR = "&H00000000"     # обводка: чёрная
SUB_OUTLINE = 5.0                    # толщина обводки
SUB_SHADOW = 0.9                     # тень
SUB_MARGIN_V = 45                    # отступ снизу, px (у самого низа кадра)
SUB_MAX_WORDS = 9                    # макс. слов во фразе
SUB_MAX_CHARS = 40                   # макс. символов во фразе
SUB_MARGIN_X = 80
# Студія: a tall or square picture is narrower, so shorter phrases; in 9:16 they stand above the buttons of Shorts and Reels.
if VIDEO_HEIGHT > VIDEO_WIDTH:
    SUB_FONT_SIZE, SUB_MAX_WORDS, SUB_MAX_CHARS, SUB_MARGIN_V = 92, 5, 26, 430
elif VIDEO_HEIGHT == VIDEO_WIDTH:
    SUB_FONT_SIZE, SUB_MAX_WORDS, SUB_MAX_CHARS, SUB_MARGIN_V = 84, 6, 30, 70
else:
    SUB_FONT_SIZE, SUB_MARGIN_V = 96, 56

# Manhwa reference style for still images:
# fullscreen blurred background + centered vertical foreground with Y scroll.
IMAGE_BACKGROUND_SCALE = 1.35
IMAGE_BACKGROUND_BLUR = 28
IMAGE_BACKGROUND_DARKEN = 0.90
IMAGE_BACKGROUND_PAN_X = 0.60
IMAGE_BACKGROUND_PAN_Y = 0.60
IMAGE_BACKGROUND_CROSSFADE_DURATION = 0.90
AUTO_CROP_WHITE_BORDERS = True
WHITE_BORDER_CROP_LIMIT = 0.08
PREVIOUS_PANEL_EXIT_PORTION = 0.70
IMAGE_FRAME_WIDTH = 768
IMAGE_FRAME_HEIGHT = 1024
IMAGE_SLIDE_X = 260
IMAGE_SLIDE_Y = 45
IMAGE_TRANSITION_DURATION = 0.90
IMAGE_PANEL_FADE_IN_DURATION = 0.35
IMAGE_ENTER_SLIDE_FACTOR = 1.0
IMAGE_EXIT_SLIDE_FACTOR = 1.0
IMAGE_DRIFT_X = 0
IMAGE_DRIFT_Y = 0
IMAGE_PANEL_RENDER_SCALE = 2
IMAGE_CONTENT_BASE_ZOOM = 1.08
IMAGE_CONTENT_ZOOM = 0.08
IMAGE_CONTENT_MOVE_PORTION = 1.0
# Move only along the source's dominant overflow axis. Tiny simultaneous X/Y
# offsets quantize at different frames and read as micro-shake.
IMAGE_CONTENT_PAN_X = 0.16
IMAGE_CONTENT_PAN_Y = 0.24
IMAGE_CURVE_BEND = 0.10
IMAGE_FRAME_PADDING = 6
# Рамка: раньше появлялась случайно (IMAGE_FRAME_CHANCE), теперь — всегда,
# и цвет меняется парами: первые 2 картинки одного цвета, следующие 2 — другого и т.д.
IMAGE_FRAME_ALWAYS_ON = True     # True = рамка у каждой картинки. False = вернуть старую случайную логику
IMAGE_FRAME_CHANCE = 0.22        # используется только если IMAGE_FRAME_ALWAYS_ON = False
IMAGE_FRAME_PAIR_SIZE = 2        # сколько картинок подряд получают один и тот же цвет рамки
IMAGE_FRAME_COLORS = [
    "0xF2F2F2",   # белый
    "0xF2E4C8",   # тёплый бежевый
    "0xC9E2F2",   # холодный голубой
    "0xE8D4F2",   # сиреневый
    "0xD4F2D9",   # мятный
]
IMAGE_FRAME_COLOR = "0xF2F2F2"   # запасной цвет, если IMAGE_FRAME_COLORS пуст
IMAGE_SHADOW_BLUR = 22
IMAGE_SHADOW_ALPHA = 0.30
IMAGE_SHADOW_SPREAD = 28
IMAGE_SHADOW_OFFSET_X = 8
IMAGE_SHADOW_OFFSET_Y = 10
ENABLE_IMAGE_FADE = False

# Videos stay fullscreen and only get a short appearance fade-in.
ENABLE_VIDEO_APPEAR = True
VIDEO_APPEAR_DURATION = 0.22

# Эффекты на картинки
ENABLE_IMAGE_GRAIN = False
ENABLE_IMAGE_COLOR_POP = True
ENABLE_IMAGE_SHAKE = False

IMAGE_GRAIN_CHANCE = 0.18
IMAGE_COLOR_POP_CHANCE = 0.22

# Shake редко, чтобы не трясло каждый кадр
IMAGE_SHAKE_CHANCE = 0.06

# Эффекты на видео
ENABLE_VIDEO_GRAIN = True
ENABLE_VIDEO_COLOR_POP = True

VIDEO_GRAIN_CHANCE = 0.08
VIDEO_COLOR_POP_CHANCE = 0.14

VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".avi", ".webm"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".jfif", ".bmp"}
AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"}

# Аудио на выходе
AUDIO_CODEC = "aac"
AUDIO_BITRATE = "192k"
AUDIO_SAMPLE_RATE = "44100"
AUDIO_CHANNELS = "2"

# Фоновая музыка.
# Кладём в папку music/ один или несколько аудиофайлов — имя файла не важно,
# скрипт сам находит ВСЕ файлы с расширением из AUDIO_EXTENSIONS.
# Если файлов несколько — они склеиваются по алфавиту в один плейлист,
# который затем зацикливается на всю длину финального видео.
ENABLE_BACKGROUND_MUSIC = True
MUSIC_DIR = _asset_dir("music")
MUSIC_VOLUME = 0.03          # "ползунок": 0.0 = не слышно, 1.0 = как голос. 0.08-0.18 обычно комфортно
MUSIC_FADE_IN = 1.5          # сек, плавное появление музыки в начале ролика
MUSIC_FADE_OUT = 2.5         # сек, плавное затухание музыки в конце ролика

# =========================
# ГОВОРЯЩИЙ ЛОГОТИП (талисман открывает/закрывает рот под закадровый голос)
# =========================
# Кладём РОВНО два файла с ТАКИМИ ИМЕНАМИ в папку talking_logo/:
#   talking_logo/open.png    -> кадр персонажа с ОТКРЫТЫМ ртом
#   talking_logo/closed.png  -> кадр персонажа с ЗАКРЫТЫМ ртом
# (папка создаётся сама при запуске, если её ещё нет — просто положи туда файлы)
#
# Логотип висит НЕПОДВИЖНО в одной и той же точке кадра на протяжении ВСЕГО
# финального видео (как водяной знак/маскот), а рот у него мигает
# open/closed в такт закадровому голосу: пока в аудио есть речь — рот
# "болтает" с частотой LOGO_FLAP_INTERVAL, в паузах тишины — рот закрыт.
# Накладывается один раз на уже готовое final_video.mp4, ДО добавления
# фоновой музыки (чтобы детектор речи не путал музыку с голосом).
ENABLE_TALKING_LOGO = True
LOGO_DIR = _asset_dir("talking_logo")
LOGO_OPEN_FILE = LOGO_DIR / "open.png"
LOGO_CLOSED_FILE = LOGO_DIR / "closed.png"

# Позиция и размер оверлея в кадре 1920x1080 (координаты — верхний левый
# угол картинки). Подбираются на глаз по готовому видео: поменял числа ->
# пересобрал только эту накладку (можно прогнать main() заново, старые
# сегменты не пересобираются заново благодаря RESUME).
LOGO_X = (VIDEO_WIDTH - 260) // 2
LOGO_Y = 0
LOGO_WIDTH = 260   # высота считается сама, пропорционально ширине

# Как часто мигает рот ВНУТРИ непрерывного куска речи (сек) — когда пауз
# между словами детектор не находит, рот всё равно должен "болтать", а не
# висеть неподвижно открытым. Меньше = более рублено-быстро (живее).
LOGO_FLAP_INTERVAL = 0.11

# Порог/минимальная длительность тишины для детектора речи (та же идея,
# что и обрезка тишины в аудио выше). Пауза короче LOGO_SILENCE_MIN_DURATION
# не считается паузой. Значения ниже специально небольшие: они ловят даже
# короткие паузы МЕЖДУ СЛОВАМИ (не только между фразами) — за счёт этого
# рот закрывается ровно там, где реально есть тишина в озвучке, а не
# произвольно по таймеру.
LOGO_SILENCE_THRESHOLD_DB = -40
LOGO_SILENCE_MIN_DURATION = 0.08

# Final assembly:
# If replacement_video has one video file, it replaces the last output segment.
# If replacement_video is empty, all output_segments are concatenated as-is.
BUILD_FINAL_VIDEO = True

# Кодирование видео:
#   USE_GPU = True  -> NVIDIA NVENC (быстро, грузит видеокарту)
#   USE_GPU = False -> libx264 на CPU (медленно, файл чуть меньше)
# Студія: how pictures are shown. "panels" = the usual look (blurred background + pictures as panels),
# "full" = each picture alone on the whole 16:9 screen, one after another.
IMAGE_LAYOUT = "full" if os.environ.get("STUDIO_MONTAGE_LAYOUT") == "full" else "panels"
USE_GPU = os.environ.get("STUDIO_MONTAGE_GPU", "1") != "0"   # Студія: 0 on a computer without NVIDIA NVENC
GPU_CQ = "21"              # качество NVENC: меньше = лучше/больше файл (аналог CRF)
GPU_PRESET = "p5"          # p1 (быстро) ... p7 (качественнее/медленнее)
X264_PRESET = "medium"     # пресет libx264, если USE_GPU = False

# Сколько сегментов собирать ОДНОВРЕМЕННО.
# Manhwa-фильтр однопоточный, поэтому параллель сильно ускоряет на многоядерном CPU.
# 1 = по одному. Если NVENC ругается на лимит сессий — снизь до 3 или поставь USE_GPU=False.
PARALLEL_JOBS = 4

# Быстрый режим картинок: фиксированный зум вместо покадрового (убирает scale eval=frame).
# True  -> заметно быстрее, теряется плавный зум (панорама и въезд кадра остаются).
# False -> как раньше: плавный зум, но медленно.
FAST_IMAGE = True

# Продолжение с места остановки:
# True  -> уже готовые сегменты пропускаются, output_segments НЕ очищается.
# False -> полная пересборка с нуля (папка очищается).
RESUME = True

# Обрезка пустого хвоста (тишины) в конце аудио-части.
# Длительность сегмента считается до конца РЕЧИ, а не до конца файла.
TRIM_TRAILING_SILENCE = True
TRIM_LEADING_SILENCE = True
SILENCE_THRESHOLD_DB = -45      # тише этого порога считается тишиной (выше = агрессивнее режет)
SILENCE_MIN_DURATION = 0.04     # короткие пустые края MP3 тоже удаляем
SILENCE_HEAD_PAD = 0.0          # начинаем сразу с первого слышимого звука
SILENCE_TAIL_PAD = 0.010        # почти бесшовный стык после последнего слова
SILENCE_MAX_HEAD_TRIM = 0.50    # защита от удаления намеренной паузы в начале
SILENCE_HEAD_GLITCH_TOLERANCE = 0.03
# Если хвостовая тишина начинается в пределах этого расстояния от конца файла,
# считаем её хвостом и режем, даже если silencedetect закрыл её парным silence_end
# (из-за щелчка/шумового всплеска в самом конце).
SILENCE_TAIL_TOLERANCE = 0.6

# Manhwa scroll motion для картинок.
# from_left / from_right / from_top / from_bottom / diagonal -> сторона, откуда выплывает кадр.
# pan_up / pan_down -> направление панорамы по картинке.
IMAGE_PRESETS = [
    "from_left_zoom_pan_up",
    "from_right_zoom_pan_up",
    "from_left_zoom_pan_down",
    "from_right_zoom_pan_down",
    "from_top_zoom_pan_up",
    "from_top_zoom_pan_down",
    "from_bottom_zoom_pan_up",
    "from_bottom_zoom_pan_down",
    "from_top_left_zoom_pan_up",
    "from_top_right_zoom_pan_down",
    "from_bottom_left_zoom_pan_down",
    "from_bottom_right_zoom_pan_up",
]

VIDEO_PRESETS = [
    "video_appear",
]


# =========================
# HELPERS
# =========================
def ensure_dirs():
    OUTPUT_DIR.mkdir(exist_ok=True)
    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    LOGO_DIR.mkdir(parents=True, exist_ok=True)

    if SEGMENTS_DIR.exists() and not RESUME:
        shutil.rmtree(SEGMENTS_DIR)
    SEGMENTS_DIR.mkdir(exist_ok=True)


def cleanup_subtitle_temp_dir():
    shutil.rmtree(SUBTITLE_TEMP_DIR, ignore_errors=True)


atexit.register(cleanup_subtitle_temp_dir)


# Студія: ffmpeg on the video card sometimes hangs on one piece for hours (the Комбайн's autopilot watches for
# the same). If the output file does not grow for this long, ffmpeg is stopped; a piece the video card
# failed or hung on is made again on the processor.
STALL_SECONDS = float(os.environ.get("STUDIO_MONTAGE_STALL") or 300)


def run_watched(cmd, cwd=None):
    """Код завершения ffmpeg или None, если он завис и был остановлен."""
    out = Path(str(cmd[-1]))
    if not out.is_absolute() and cwd:
        out = Path(cwd) / out
    process = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL)
    size, changed = -1, time.monotonic()
    try:
        while True:
            try:
                return process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass
            try:
                now_size = out.stat().st_size
            except OSError:
                now_size = -1
            if now_size != size:
                size, changed = now_size, time.monotonic()
            elif time.monotonic() - changed > STALL_SECONDS:
                return None
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def run_cmd(cmd, cwd=None):
    print("RUN:", " ".join(map(str, cmd)))
    code = run_watched(cmd, cwd)
    if code == 0:
        return
    reason = "завис" if code is None else f"код {code}"
    gpu = video_encode_args(gpu=True)
    at = next((i for i in range(len(cmd)) if list(cmd[i:i + len(gpu)]) == gpu), None)
    if at is not None:
        print(f"[GPU] {Path(str(cmd[-1])).name}: ffmpeg на відеокарті не впорався ({reason}) — роблю на процесорі.", flush=True)
        code = run_watched([*cmd[:at], *video_encode_args(gpu=False), *cmd[at + len(gpu):]], cwd)
        if code == 0:
            return
        reason = "завис" if code is None else f"код {code}"
    raise RuntimeError(f"ffmpeg: {reason}")


def video_encode_args(gpu=None):
    """Аргументы видеокодека: NVENC (GPU) или libx264 (CPU)."""
    if USE_GPU if gpu is None else gpu:
        return [
            "-c:v", "h264_nvenc",
            "-preset", GPU_PRESET,
            "-rc", "vbr",
            "-cq", GPU_CQ,
            "-b:v", "0",
            "-pix_fmt", "yuv420p",
        ]
    return [
        "-c:v", "libx264",
        "-preset", X264_PRESET,
        "-threads", "1",
        "-crf", CRF,
        "-pix_fmt", "yuv420p",
    ]


def ffprobe_duration(path: Path) -> float:
    cmd = [
        FFPROBE_EXE,
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}\n{result.stderr}")
    return float(result.stdout.strip())


def detect_content_bounds(audio_path: Path, total: float):
    """Return the audible window without the generated MP3 edge silence."""
    cmd = [
        FFMPEG_EXE,
        "-i", str(audio_path),
        "-af", f"silencedetect=noise={SILENCE_THRESHOLD_DB}dB:d={SILENCE_MIN_DURATION}",
        "-f", "null",
        "-",
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    log = result.stderr or ""

    starts = [float(x) for x in re.findall(r"silence_start:\s*(-?[0-9.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end:\s*(-?[0-9.]+)", log)]

    if not starts:
        return 0.0, total

    content_start = 0.0
    if (
        TRIM_LEADING_SILENCE
        and ends
        and starts[0] <= 0.02
        and ends[0] <= SILENCE_MAX_HEAD_TRIM
    ):
        head_end = ends[0]
        # Some generated MP3 files contain a tiny click inside their leading
        # silence. Treat gaps shorter than this tolerance as encoder noise,
        # then start at the first sustained speech instead.
        for next_start, next_end in zip(starts[1:], ends[1:]):
            if (
                next_start - head_end <= SILENCE_HEAD_GLITCH_TOLERANCE
                and next_end <= SILENCE_MAX_HEAD_TRIM
            ):
                head_end = next_end
                continue
            break
        content_start = max(0.0, head_end - SILENCE_HEAD_PAD)

    content_end = total
    if len(starts) > len(ends):
        content_end = max(content_start, starts[-1])
    else:
        last_start = starts[-1]
        last_end = ends[-1]
        if last_end >= last_start and (total - last_end) <= SILENCE_TAIL_TOLERANCE:
            content_end = max(content_start, last_start)

    return content_start, content_end


def detect_content_end(audio_path: Path, total: float) -> float:
    """Compatibility helper returning only the audible end."""
    _, content_end = detect_content_bounds(audio_path, total)
    return content_end


def effective_audio_window(audio_path: Path):
    """Return (input seek, output duration) with only edge silence removed."""
    total = ffprobe_duration(audio_path)

    if not TRIM_TRAILING_SILENCE and not TRIM_LEADING_SILENCE:
        return 0.0, max(MIN_SEGMENT_DURATION, total)

    content_start, content_end = detect_content_bounds(audio_path, total)
    if not TRIM_LEADING_SILENCE:
        content_start = 0.0
    if not TRIM_TRAILING_SILENCE:
        content_end = total

    stop = min(total, content_end + SILENCE_TAIL_PAD)
    duration = max(MIN_SEGMENT_DURATION, stop - content_start)
    return content_start, duration


def effective_audio_duration(audio_path: Path) -> float:
    """Duration of the audible window after edge-silence trimming."""
    _, duration = effective_audio_window(audio_path)
    return duration


def audio_input_args(audio_path: Path, audio_start: float):
    return ["-i", str(audio_path)]


def audio_trim_filter_args(audio_start: float):
    if audio_start <= 0.001:
        return []
    return [
        "-af",
        f"atrim=start={audio_start:.6f},asetpts=PTS-STARTPTS",
    ]


def extract_number(name: str) -> Optional[str]:
    m = re.match(r"^(\d+)", name)
    if not m:
        return None
    return m.group(1).zfill(3)


def is_video(path: Path) -> bool:
    return path.suffix.lower() in VIDEO_EXTENSIONS


def is_image(path: Path) -> bool:
    return path.suffix.lower() in IMAGE_EXTENSIONS


def detect_white_border_crop(path: Path) -> Optional[str]:
    """Return an FFmpeg crop spec that removes near-white manga gutters."""
    if not AUTO_CROP_WHITE_BORDERS:
        return None

    cmd = [
        FFMPEG_EXE,
        "-hide_banner",
        "-loop", "1",
        "-i", str(path),
        "-vf",
        f"negate,cropdetect=limit={WHITE_BORDER_CROP_LIMIT}:round=2:reset=0",
        "-t", "0.20",
        "-f", "null",
        "-",
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    log = result.stderr or ""

    crops = re.findall(r"crop=(\d+):(\d+):(\d+):(\d+)", log)
    source_size = re.search(r"Video:.*?(\d{2,5})x(\d{2,5})", log)
    if not crops or not source_size:
        return None

    crop_w, crop_h, crop_x, crop_y = map(int, crops[-1])
    source_w, source_h = map(int, source_size.groups())

    # Ignore an implausibly aggressive detection so a very bright drawing
    # cannot accidentally be reduced to a tiny central patch.
    if crop_w < source_w * 0.55 or crop_h < source_h * 0.55:
        return None
    if crop_w == source_w and crop_h == source_h and crop_x == 0 and crop_y == 0:
        return None

    return f"{crop_w}:{crop_h}:{crop_x}:{crop_y}"


def is_audio(path: Path) -> bool:
    return path.suffix.lower() in AUDIO_EXTENSIONS


MEDIA_FILES = []   # заполняется в main() из load_media_files(): отсортированный
                    # список файлов media/ (видео+картинки), 1 файл = 1 позиция


def load_media_files():
    """Сканирует media/ один раз и сортирует файлы в том же стиле, что и
    find_audio_parts() — по имени, естественной сортировкой. Позиция файла
    в этом списке (0, 1, 2 ...) и есть его "seg_num", ровно как для audio/."""
    global MEDIA_FILES
    if not MEDIA_DIR.exists():
        MEDIA_FILES = []
        return

    files = [
        p for p in MEDIA_DIR.iterdir()
        if p.is_file() and (is_video(p) or is_image(p))
    ]
    MEDIA_FILES = sorted(files, key=natural_sort_key)
    print(f"[MEDIA] файлов в media/: {len(MEDIA_FILES)}")


def find_media_for_number(num: str) -> Optional[Path]:
    """num — это позиционный seg_num (000, 001, ...), а не число из имени файла.
    Берём файл с той же позицией из отсортированного MEDIA_FILES."""
    try:
        idx = int(num)
    except ValueError:
        return None
    if idx < 0 or idx >= len(MEDIA_FILES):
        return None
    return MEDIA_FILES[idx]


def find_previous_image(seg_num: str) -> Optional[Path]:
    """Return the still used by the immediately preceding paragraph."""
    try:
        number = int(seg_num)
    except ValueError:
        return None
    if number <= 0:
        return None

    previous = find_media_for_number(f"{number - 1:03d}")
    if previous is None or not is_image(previous):
        return None
    return previous


def natural_sort_key(path: Path):
    """Естественная сортировка: 'file2' идёт перед 'file10' (а не после, как
    было бы при обычной строковой сортировке)."""
    return [
        int(tok) if tok.isdigit() else tok.lower()
        for tok in re.split(r"(\d+)", path.name)
    ]


def find_audio_parts():
    """Список (seg_num, path) для всех аудио-частей в audio/.

    ВАЖНО: seg_num здесь — это чисто ПОРЯДКОВЫЙ номер файла после сортировки
    (000, 001, 002 ...), а НЕ число, вырезанное из имени файла. Имена файлов
    в audio/ могут быть любыми — главное, чтобы сортировка audio/, media/ и
    lines.txt давала один и тот же порядок: 1-й файл озвучки всегда встаёт
    в пару с 1-й картинкой/видео из media/ и с 1-й строкой из lines.txt,
    2-й — со 2-й, и так далее. Это и есть логика "1 к 1", которую ты просил."""
    if not AUDIO_DIR.exists():
        return []

    files = [p for p in AUDIO_DIR.iterdir() if p.is_file() and is_audio(p)]
    files = sorted(files, key=natural_sort_key)

    return [(f"{i:03d}", p) for i, p in enumerate(files)]


def read_avatar_map():
    avatar_set = set()

    if not AVATAR_MAP_FILE.exists():
        return avatar_set

    lines = AVATAR_MAP_FILE.read_text(encoding="utf-8-sig").splitlines()

    for line_no, raw in enumerate(lines, start=1):
        line = raw.strip()

        if not line or line.startswith("#"):
            continue

        parts = line.split()

        if len(parts) < 2:
            print(f"[SKIP avatar_map] строка {line_no}: неверный формат -> {raw}")
            continue

        seg_num = parts[0].zfill(3)
        marker = parts[1].lower()

        if marker == "avatar":
            avatar_set.add(seg_num)

    return avatar_set


def choose_preset(seg_num: str, presets):
    if not RANDOMIZE_EFFECTS:
        return presets[0]

    rnd = random.Random(f"{RANDOM_SEED}_{seg_num}")
    return rnd.choice(presets)


def choose_bool(seg_num: str, suffix: str, chance: float) -> bool:
    rnd = random.Random(f"{RANDOM_SEED}_{seg_num}_{suffix}")
    return rnd.random() < chance


def frame_color_for(seg_num: str) -> str:
    """Цвет рамки по номеру сегмента: меняется парами (IMAGE_FRAME_PAIR_SIZE)."""
    if not IMAGE_FRAME_COLORS:
        return IMAGE_FRAME_COLOR
    try:
        idx = int(seg_num)
    except ValueError:
        idx = 0
    pair_size = max(1, IMAGE_FRAME_PAIR_SIZE)
    pair_index = idx // pair_size
    return IMAGE_FRAME_COLORS[pair_index % len(IMAGE_FRAME_COLORS)]


def get_fade_filter(duration: float) -> str:
    if not ENABLE_FADE or duration <= 0.45:
        return ""

    fade_in = "fade=t=in:st=0:d=0.18"
    fade_out_start = max(0.0, duration - 0.18)
    fade_out = f"fade=t=out:st={fade_out_start}:d=0.18"

    return f",{fade_in},{fade_out}"


def get_grain_filter(enabled: bool) -> str:
    if not enabled:
        return ""

    return ",noise=alls=5:allf=t"


def get_color_pop_filter(enabled: bool) -> str:
    if not enabled:
        return ""

    return ",eq=contrast=1.04:saturation=1.06:brightness=0.01"


# =========================
# СУБТИТРЫ
# =========================
PARAGRAPHS = []   # заполняется в main() из lines.txt


def load_paragraphs():
    global PARAGRAPHS
    if not LINES_FILE.exists():
        print(f"[SUBS] lines.txt не найден ({LINES_FILE}) — субтитры отключены.")
        PARAGRAPHS = []
        return
    text = LINES_FILE.read_text(encoding="utf-8-sig")

    # Формат 1: абзацы разделены пустой строкой (классический lines.txt).
    blocks = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]

    # Формат 2: просто одна строка = один сегмент (без пустых строк-разделителей).
    # Если "абзацев" по формату 1 получилось 0 или 1, а реальных непустых строк
    # больше одной — значит файл написан построчно, берём построчно.
    if len(blocks) <= 1:
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if len(lines) > 1:
            blocks = lines

    PARAGRAPHS = blocks
    print(f"[SUBS] абзацев для субтитров: {len(PARAGRAPHS)}")


def split_caption(text: str):
    text = re.sub(r"\s+", " ", text.strip())
    if not text:
        return []
    words = text.split(" ")
    chunks, cur, cur_chars = [], [], 0
    for w in words:
        add = (1 if cur else 0) + len(w)
        if cur and (len(cur) >= SUB_MAX_WORDS or cur_chars + add > SUB_MAX_CHARS):
            chunks.append(" ".join(cur))
            cur, cur_chars = [w], len(w)
        else:
            cur.append(w)
            cur_chars += add
        # мягкий разрыв после конца предложения
        if cur and cur[-1][-1:] in ".!?" and (len(cur) >= 3 or cur_chars >= SUB_MAX_CHARS * 0.55):
            chunks.append(" ".join(cur))
            cur, cur_chars = [], 0
    if cur:
        chunks.append(" ".join(cur))
    # Студія: a lone short tail («без весляра.») flashes by too fast, so the last two phrases are cut evenly.
    if len(chunks) > 1 and len(chunks[-1]) < SUB_MAX_CHARS * 0.45 and chunks[-2][-1:] not in ".!?":
        words = (chunks[-2] + " " + chunks[-1]).split(" ")
        half = min(range(1, len(words)), key=lambda i: abs(len(" ".join(words[:i])) - len(" ".join(words[i:]))))
        chunks[-2:] = [" ".join(words[:half]), " ".join(words[half:])]
    return [c for c in chunks if c.strip()]


def caption_events(text: str, duration: float, start: float = 0.0):
    chunks = split_caption(text)
    if not chunks or duration <= 0:
        return []
    weights = [max(1, len(c)) for c in chunks]
    total = sum(weights)
    events, t = [], start
    for i, (c, wgt) in enumerate(zip(chunks, weights)):
        s = t
        e = start + duration if i == len(chunks) - 1 else t + duration * wgt / total
        events.append((s, e, c))
        t = e
    return events


def ass_escape(text: str) -> str:
    text = text.replace("\\", " ").replace("{", "(").replace("}", ")")
    return re.sub(r"\s+", " ", text).strip()


def ass_time(sec: float) -> str:
    if sec < 0:
        sec = 0.0
    cs = int(round(sec * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h:d}:{m:02d}:{s:02d}.{cs:02d}"


def ass_header() -> str:
    bold_val = -1 if SUB_BOLD else 0
    return (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        f"PlayResX: {VIDEO_WIDTH}\n"
        f"PlayResY: {VIDEO_HEIGHT}\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n"
        "YCbCr Matrix: TV.709\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
        "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
        "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{SUB_FONT},{SUB_FONT_SIZE},{SUB_PRIMARY_COLOR},&H000000FF,"
        f"{SUB_OUTLINE_COLOR},&H64000000,{bold_val},0,0,0,100,100,0,0,1,"
        f"{SUB_OUTLINE},{SUB_SHADOW},2,{SUB_MARGIN_X},{SUB_MARGIN_X},{SUB_MARGIN_V},1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, Effect, Text\n"
    )


def make_segment_subtitles(seg_num: str, duration: float) -> str:
    """Пишет временный NNN.ass в системную TEMP и возвращает фрагмент фильтра
    subtitles=... для FFmpeg.
    Возвращает '' если субтитры выключены/нет текста."""
    if not ENABLE_SUBTITLES or not PARAGRAPHS:
        return ""
    idx = int(seg_num)
    if idx < 0 or idx >= len(PARAGRAPHS):
        return ""
    events = caption_events(PARAGRAPHS[idx], duration)
    if not events:
        return ""
    SUBTITLE_TEMP_DIR.mkdir(parents=True, exist_ok=True)
    ass_path = SUBTITLE_TEMP_DIR / f"{seg_num}.ass"
    content = ass_header() + "".join(
        f"Dialogue: 0,{ass_time(s)},{ass_time(e)},Default,,0,0,,{ass_escape(txt)}\n"
        for s, e, txt in events
    )
    ass_path.write_text(content, encoding="utf-8")
    # Студія: the full path. The common folder with fonts is not inside the project, so a relative one never found it.
    def quoted(path: Path) -> str:
        return path.resolve().as_posix().replace(":", r"\:").replace("'", r"'\\\''")

    fonts_opt = f":fontsdir='{quoted(FONTS_DIR)}'" if FONTS_DIR.exists() else ""
    return f"subtitles=filename='{quoted(ass_path)}'{fonts_opt}"


# =========================
# SEGMENT BUILDERS (видео + аудио за один проход, без временных файлов)
# =========================
def build_black_segment(
    duration: float,
    audio_path: Path,
    out_path: Path,
    seg_num: str = "",
    audio_start: float = 0.0,
):
    duration = max(MIN_SEGMENT_DURATION, duration)

    subs_filter = make_segment_subtitles(seg_num, duration) if seg_num else ""
    subs_args = ["-vf", subs_filter] if subs_filter else []

    cmd = [
        FFMPEG_EXE,
        "-y",
        "-f", "lavfi",
        "-i", f"color=c=black:s={VIDEO_WIDTH}x{VIDEO_HEIGHT}:r={FPS}",
        *audio_input_args(audio_path, audio_start),
        *subs_args,
        "-map", "0:v:0",
        "-map", "1:a:0",
        *audio_trim_filter_args(audio_start),
        "-t", str(duration),
        *video_encode_args(),
        "-c:a", AUDIO_CODEC,
        "-b:a", AUDIO_BITRATE,
        "-ar", AUDIO_SAMPLE_RATE,
        "-ac", AUDIO_CHANNELS,
        "-shortest",
        str(out_path),
    ]

    run_cmd(cmd, cwd=str(BASE_DIR))


def build_image_segment(
    image_path: Path,
    duration: float,
    audio_path: Path,
    out_path: Path,
    seg_num: str,
    preset: str,
    previous_image_path: Optional[Path] = None,
    audio_start: float = 0.0,
):
    duration = max(MIN_SEGMENT_DURATION, duration)
    if IMAGE_LAYOUT == "full":
        return build_fullscreen_image_segment(image_path, duration, audio_path, out_path, seg_num, audio_start)
    frames = max(2, int(round(duration * FPS)))
    has_previous_panel = previous_image_path is not None
    companion_image_path = previous_image_path or image_path
    previous_overlay_enable = "1" if has_previous_panel else "0"
    try:
        previous_seg_num = f"{max(0, int(seg_num) - 1):03d}"
    except ValueError:
        previous_seg_num = seg_num

    grain_enabled = ENABLE_IMAGE_GRAIN and choose_bool(seg_num, "img_grain", IMAGE_GRAIN_CHANCE)
    color_pop_enabled = ENABLE_IMAGE_COLOR_POP and choose_bool(seg_num, "img_color", IMAGE_COLOR_POP_CHANCE)
    fade_part = get_fade_filter(duration) if ENABLE_IMAGE_FADE else ""
    grain_part = get_grain_filter(grain_enabled)
    color_part = get_color_pop_filter(color_pop_enabled)
    subs_filter = make_segment_subtitles(seg_num, duration)
    subs_part = f",{subs_filter}" if subs_filter else ""
    source_crop = detect_white_border_crop(image_path)
    source_crop_part = f",crop={source_crop}" if source_crop else ""
    companion_crop = detect_white_border_crop(companion_image_path)
    companion_crop_part = f",crop={companion_crop}" if companion_crop else ""

    bg_w = int(round(VIDEO_WIDTH * IMAGE_BACKGROUND_SCALE / 2) * 2)
    bg_h = int(round(VIDEO_HEIGHT * IMAGE_BACKGROUND_SCALE / 2) * 2)
    bg_fade_duration = max(
        1.0 / FPS,
        min(IMAGE_BACKGROUND_CROSSFADE_DURATION, duration - 1.0 / FPS),
    )

    denominator = max(1, frames - 1)
    transition_frames = max(
        1,
        min(int(round(IMAGE_TRANSITION_DURATION * FPS)), max(1, frames // 2)),
    )
    exit_start_frame = min(
        int(round(denominator * PREVIOUS_PANEL_EXIT_PORTION)),
        max(0, denominator - transition_frames),
    )

    progress = f"min(max(n/{denominator},0),1)"
    scroll_progress = f"({progress})*({progress})*(3-2*({progress}))"
    enter_progress = f"min(max(n/{transition_frames},0),1)"
    # Quintic smootherstep: zero velocity and zero acceleration at both
    # endpoints, so the panel never jumps on its first visible frame.
    enter_smooth = (
        f"(({enter_progress})*({enter_progress})*({enter_progress})"
        f"*(10-15*({enter_progress})"
        f"+6*({enter_progress})*({enter_progress})))"
    )
    exit_progress = f"min(max((n-{exit_start_frame})/{transition_frames},0),1)"
    exit_smooth = (
        f"(({exit_progress})*({exit_progress})*({exit_progress})"
        f"*(10-15*({exit_progress})"
        f"+6*({exit_progress})*({exit_progress})))"
    )

    # One-way motion is intentional: the reference never returns to the
    # starting crop in the middle of a shot.
    pan_progress = scroll_progress
    if "down" in preset:
        pan_progress = f"(1-({scroll_progress}))"

    if FAST_IMAGE:
        # Keep the expensive source scale fixed. The already-cropped panel is
        # scaled below, preserving the reference zoom at a much lower cost.
        content_zoom = f"{IMAGE_CONTENT_BASE_ZOOM}"
        content_scale_eval = ""
    else:
        content_zoom = f"({IMAGE_CONTENT_BASE_ZOOM}+{IMAGE_CONTENT_ZOOM}*({scroll_progress}))"
        content_scale_eval = ":eval=frame"
    frame_ratio = IMAGE_FRAME_WIDTH / IMAGE_FRAME_HEIGHT
    panel_render_width = IMAGE_FRAME_WIDTH * IMAGE_PANEL_RENDER_SCALE
    panel_render_height = IMAGE_FRAME_HEIGHT * IMAGE_PANEL_RENDER_SCALE
    content_wexpr = (
        f"trunc((if(gte(iw/ih,{frame_ratio:.8f}),"
        f"{panel_render_height}*iw/ih,{panel_render_width})"
        f"*{content_zoom})/2)*2"
    )
    content_hexpr = (
        f"trunc((if(gte(iw/ih,{frame_ratio:.8f}),"
        f"{panel_render_height},{panel_render_width}*ih/iw)"
        f"*{content_zoom})/2)*2"
    )

    frame_enabled = IMAGE_FRAME_PADDING > 0 and (
        IMAGE_FRAME_ALWAYS_ON
        or choose_bool(seg_num, "panel_white_frame", IMAGE_FRAME_CHANCE)
    )
    frame_padding = IMAGE_FRAME_PADDING if frame_enabled else 0
    frame_part = ""
    if frame_padding:
        frame_part = (
            f",pad=iw+{frame_padding * 2}:ih+{frame_padding * 2}:"
            f"{frame_padding}:{frame_padding}:color={frame_color_for(seg_num)}"
        )

    # New paragraphs alternate sides. The previous paragraph keeps the
    # opposite side until its panel leaves later in this segment.
    try:
        current_on_left = int(seg_num) % 2 == 0
    except ValueError:
        current_on_left = choose_bool(seg_num, "current_panel_side", 0.5)
    layout = "left" if current_on_left else "right"
    base_x = "W*0.26-w/2" if current_on_left else "W*0.74-w/2"
    base_y = "(H-h)/2"

    drift_x_sign = -1 if choose_bool(seg_num, "panel_drift_x", 0.5) else 1
    drift_y_sign = -1 if choose_bool(seg_num, "panel_drift_y", 0.5) else 1
    drift_x = f"{drift_x_sign * IMAGE_DRIFT_X}*({scroll_progress}-0.5)"
    drift_y = f"{drift_y_sign * IMAGE_DRIFT_Y}*({scroll_progress}-0.5)"

    bg_xexpr = (
        f"if(gt(iw-ow,ih-oh),"
        f"(iw-ow)*(0.5+{IMAGE_BACKGROUND_PAN_X}*({pan_progress}-0.5)),"
        f"(iw-ow)/2)"
    )
    bg_yexpr = (
        f"if(gte(ih-oh,iw-ow),"
        f"(ih-oh)*(0.5+{IMAGE_BACKGROUND_PAN_Y}*({pan_progress}-0.5)),"
        f"(ih-oh)/2)"
    )
    content_xexpr = (
        f"if(gt(iw-{panel_render_width},ih-{panel_render_height}),"
        f"(iw-{panel_render_width})"
        f"*(0.5+{IMAGE_CONTENT_PAN_X}*({pan_progress}-0.5)),"
        f"(iw-{panel_render_width})/2)"
    )
    content_yexpr = (
        f"if(gte(ih-{panel_render_height},iw-{panel_render_width}),"
        f"(ih-{panel_render_height})"
        f"*(0.5+{IMAGE_CONTENT_PAN_Y}*({pan_progress}-0.5)),"
        f"(ih-{panel_render_height})/2)"
    )

    direction_x = -1 if current_on_left else 1
    direction_y = -1 if "top" in preset else (1 if "bottom" in preset else 0)

    diagonal = direction_x != 0 and direction_y != 0
    # Start just beyond the nearest edge. A longer off-screen run makes the
    # panel accelerate before it becomes visible and looks like a sudden jerk.
    move_factor = 0.36
    enter_x = f"{direction_x}*(W+w)*{move_factor * IMAGE_ENTER_SLIDE_FACTOR:.4f}" if direction_x else "0"
    enter_y = f"{direction_y}*(H+h)*{move_factor * IMAGE_ENTER_SLIDE_FACTOR:.4f}" if direction_y else "0"

    curve_sign = -1 if choose_bool(seg_num, "panel_curve_side", 0.5) else 1
    if direction_x and not direction_y:
        bend_x = "0"
        bend_y = f"{curve_sign * IMAGE_CURVE_BEND:.4f}*H"
    elif direction_y and not direction_x:
        bend_x = f"{curve_sign * IMAGE_CURVE_BEND:.4f}*W"
        bend_y = "0"
    else:
        bend_x = f"{-curve_sign * direction_y * IMAGE_CURVE_BEND * 0.65:.4f}*W"
        bend_y = f"{curve_sign * direction_x * IMAGE_CURVE_BEND * 0.65:.4f}*H"

    def curved_offset(start, end, bend, t):
        # Compact quadratic Bezier vector form. The 4*t*(1-t) term bends
        # the spatial path instead of merely easing a straight line.
        return (
            f"(({start})*(1-({t}))+({end})*({t})"
            f"+4*({bend})*({t})*(1-({t})))"
        )

    enter_offset_x = curved_offset(enter_x, "0", bend_x, enter_smooth)
    enter_offset_y = curved_offset(enter_y, "0", bend_y, enter_smooth)

    xexpr = f"({base_x})+({drift_x})+({enter_offset_x})"
    yexpr = f"({base_y})+({drift_y})+({enter_offset_y})"
    shadow_xexpr = f"({xexpr})+{IMAGE_SHADOW_OFFSET_X}-{IMAGE_SHADOW_SPREAD}"
    shadow_yexpr = f"({yexpr})+{IMAGE_SHADOW_OFFSET_Y}-{IMAGE_SHADOW_SPREAD}"

    # The old panel starts at the exact crop position where it finished in
    # the preceding segment. This prevents a visible jump at paragraph cuts.
    previous_preset = choose_preset(previous_seg_num, IMAGE_PRESETS)
    if has_previous_panel:
        companion_pan_progress = "0" if "down" in previous_preset else "1"
    else:
        companion_pan_progress = "1" if "down" in preset else "0"
    companion_bg_xexpr = (
        f"if(gt(iw-ow,ih-oh),"
        f"(iw-ow)*(0.5+{IMAGE_BACKGROUND_PAN_X}*"
        f"({companion_pan_progress}-0.5)),"
        f"(iw-ow)/2)"
    )
    companion_bg_yexpr = (
        f"if(gte(ih-oh,iw-ow),"
        f"(ih-oh)*(0.5+{IMAGE_BACKGROUND_PAN_Y}*"
        f"({companion_pan_progress}-0.5)),"
        f"(ih-oh)/2)"
    )
    companion_content_xexpr = (
        f"if(gt(iw-{panel_render_width},ih-{panel_render_height}),"
        f"(iw-{panel_render_width})*(0.5+{IMAGE_CONTENT_PAN_X}*"
        f"({companion_pan_progress}-0.5)),"
        f"(iw-{panel_render_width})/2)"
    )
    companion_content_yexpr = (
        f"if(gte(ih-{panel_render_height},iw-{panel_render_width}),"
        f"(ih-{panel_render_height})*(0.5+{IMAGE_CONTENT_PAN_Y}*"
        f"({companion_pan_progress}-0.5)),"
        f"(ih-{panel_render_height})/2)"
    )

    companion_frame_enabled = IMAGE_FRAME_PADDING > 0 and (
        IMAGE_FRAME_ALWAYS_ON
        or choose_bool(
            previous_seg_num,
            "panel_white_frame",
            IMAGE_FRAME_CHANCE,
        )
    )
    companion_frame_padding = IMAGE_FRAME_PADDING if companion_frame_enabled else 0
    companion_frame_part = ""
    if companion_frame_padding:
        companion_frame_part = (
            f",pad=iw+{companion_frame_padding * 2}:"
            f"ih+{companion_frame_padding * 2}:"
            f"{companion_frame_padding}:{companion_frame_padding}:"
            f"color={frame_color_for(previous_seg_num)}"
        )

    companion_base_x = (
        "W*0.74-w/2" if current_on_left else "W*0.26-w/2"
    )
    companion_base_y = "(H-h)/2"
    companion_drift_x_sign = (
        -1 if choose_bool(previous_seg_num, "panel_drift_x", 0.5) else 1
    )
    companion_drift_y_sign = (
        -1 if choose_bool(previous_seg_num, "panel_drift_y", 0.5) else 1
    )
    # Continue from +0.5, the previous segment's final drift value, then move
    # only slightly while the panel waits for its delayed exit.
    companion_drift_x = (
        f"{companion_drift_x_sign * IMAGE_DRIFT_X}"
        f"*(0.5+0.25*({scroll_progress}))"
    )
    companion_drift_y = (
        f"{companion_drift_y_sign * IMAGE_DRIFT_Y}"
        f"*(0.5+0.25*({scroll_progress}))"
    )

    companion_direction_x = 1 if current_on_left else -1
    if direction_y:
        companion_direction_y = -direction_y
    else:
        companion_direction_y = (
            -1 if choose_bool(seg_num, "panel2_vertical_side", 0.5) else 1
        )

    companion_move_factor = 0.48
    companion_exit_x = (
        f"{companion_direction_x}*(W+w)*"
        f"{companion_move_factor * IMAGE_EXIT_SLIDE_FACTOR:.4f}"
    )
    companion_exit_y = (
        f"{companion_direction_y}*(H+h)*"
        f"{companion_move_factor * IMAGE_EXIT_SLIDE_FACTOR:.4f}"
    )

    companion_curve_sign = -curve_sign
    companion_bend_x = (
        f"{-companion_curve_sign * companion_direction_y * IMAGE_CURVE_BEND * 0.65:.4f}*W"
    )
    companion_bend_y = (
        f"{companion_curve_sign * companion_direction_x * IMAGE_CURVE_BEND * 0.65:.4f}*H"
    )
    companion_exit_offset_x = curved_offset(
        "0",
        companion_exit_x,
        f"-({companion_bend_x})",
        exit_smooth,
    )
    companion_exit_offset_y = curved_offset(
        "0",
        companion_exit_y,
        f"-({companion_bend_y})",
        exit_smooth,
    )

    companion_xexpr = (
        f"({companion_base_x})+({companion_drift_x})"
        f"+({companion_exit_offset_x})"
    )
    companion_yexpr = (
        f"({companion_base_y})+({companion_drift_y})"
        f"+({companion_exit_offset_y})"
    )
    companion_shadow_xexpr = (
        f"({companion_xexpr})+{IMAGE_SHADOW_OFFSET_X}-{IMAGE_SHADOW_SPREAD}"
    )
    companion_shadow_yexpr = (
        f"({companion_yexpr})+{IMAGE_SHADOW_OFFSET_Y}-{IMAGE_SHADOW_SPREAD}"
    )

    filter_complex = (
        f"[0:v]fps={FPS}{source_crop_part},split=2[bgnewsrc][fg1src];"
        f"[1:v]fps={FPS}{companion_crop_part},split=2[bgoldsrc][fg2src];"
        f"[bgnewsrc]"
        f"trim=end_frame=1,"
        f"scale={bg_w}:{bg_h}:force_original_aspect_ratio=increase,"
        f"gblur=sigma={IMAGE_BACKGROUND_BLUR}:steps=2,"
        f"eq=brightness=-0.04:contrast={IMAGE_BACKGROUND_DARKEN},"
        f"loop=loop=-1:size=1:start=0,setpts=N/({FPS}*TB),"
        f"crop={VIDEO_WIDTH}:{VIDEO_HEIGHT}:x='{bg_xexpr}':y='{bg_yexpr}',"
        # xfade needs a known constant frame rate on both inputs. After a
        # filtergraph reinit the rate arrives undefined (1/0) through
        # trim+loop+setpts, so restate it last, right before the crossfade.
        f"format=yuv420p,settb=AVTB,setsar=1,fps={FPS}[bgnew];"
        f"[bgoldsrc]"
        f"trim=end_frame=1,"
        f"scale={bg_w}:{bg_h}:force_original_aspect_ratio=increase,"
        f"gblur=sigma={IMAGE_BACKGROUND_BLUR}:steps=2,"
        f"eq=brightness=-0.04:contrast={IMAGE_BACKGROUND_DARKEN},"
        f"loop=loop=-1:size=1:start=0,setpts=N/({FPS}*TB),"
        f"crop={VIDEO_WIDTH}:{VIDEO_HEIGHT}:"
        f"x='{companion_bg_xexpr}':y='{companion_bg_yexpr}',"
        f"format=yuv420p,settb=AVTB,setsar=1,fps={FPS}[bgold];"
        f"[bgold][bgnew]"
        f"xfade=transition=fade:duration={bg_fade_duration:.3f}:offset=0,"
        f"setsar=1[bg];"
        f"[fg1src]"
        f"trim=end_frame=1,"
        f"scale=w='{content_wexpr}':h='{content_hexpr}'{content_scale_eval},"
        f"loop=loop=-1:size=1:start=0,setpts=N/({FPS}*TB),"
        f"crop={panel_render_width}:{panel_render_height}:"
        f"x='{content_xexpr}':y='{content_yexpr}',"
        f"scale={IMAGE_FRAME_WIDTH}:{IMAGE_FRAME_HEIGHT}:flags=lanczos,"
        f"setsar=1"
        f"{frame_part},"
        f"format=rgba,"
        f"fade=t=in:st=0:d={IMAGE_PANEL_FADE_IN_DURATION}:alpha=1"
        f"[fg1main];"
        f"[fg2src]"
        f"trim=end_frame=1,"
        f"scale=w='{content_wexpr}':h='{content_hexpr}'{content_scale_eval},"
        f"crop={panel_render_width}:{panel_render_height}:"
        f"x='{companion_content_xexpr}':y='{companion_content_yexpr}',"
        f"scale={IMAGE_FRAME_WIDTH}:{IMAGE_FRAME_HEIGHT}:flags=lanczos,"
        f"setsar=1"
        f"{companion_frame_part},"
        f"loop=loop=-1:size=1:start=0,setpts=N/({FPS}*TB)"
        f"[fg2main];"
        # Draw the carried-over panel first, then the entering panel on top.
        f"[bg][fg2main]"
        f"overlay=x='{companion_xexpr}':y='{companion_yexpr}':eval=frame:"
        f"enable='{previous_overlay_enable}'"
        f"[withpanel2];"
        f"[withpanel2][fg1main]"
        f"overlay=x='{xexpr}':y='{yexpr}':eval=frame,"
        f"fps={FPS},"
        f"setsar=1"
        f"{grain_part}{color_part}{fade_part}{subs_part}"
        f"[v]"
    )

    cmd = [
        FFMPEG_EXE,
        "-y",
        "-loop", "1",
        "-i", str(image_path),
        "-loop", "1",
        "-i", str(companion_image_path),
        *audio_input_args(audio_path, audio_start),
        "-filter_complex", filter_complex,
        "-map", "[v]",
        "-map", "2:a:0",
        *audio_trim_filter_args(audio_start),
        "-t", str(duration),
        *video_encode_args(),
        "-c:a", AUDIO_CODEC,
        "-b:a", AUDIO_BITRATE,
        "-ar", AUDIO_SAMPLE_RATE,
        "-ac", AUDIO_CHANNELS,
        "-shortest",
        str(out_path),
    ]

    run_cmd(cmd, cwd=str(BASE_DIR))


def get_slow_zoom_filter(seg_num: str, duration: float) -> str:
    """A still picture comes a little closer, the next one goes a little away. The perspective filter counts parts of
    a pixel, so the move is even: zoompan jumps by whole pixels and the picture trembles."""
    if os.environ.get("STUDIO_MONTAGE_MOTION", "1") == "0":
        return ""
    last = max(1, int(round(duration * FPS)) - 1)
    # The same speed for short and long lines, but never more than 12 %.
    far = min(0.12, 0.018 * duration) / 2
    step = f"min(on/{last},1)"
    part = f"{far:.5f}*{step}" if int(extract_number(seg_num) or 0) % 2 == 0 else f"{far:.5f}*(1-{step})"
    return (
        f",perspective=x0='W*{part}':y0='H*{part}':x1='W*(1-{part})':y1='H*{part}'"
        f":x2='W*{part}':y2='H*(1-{part})':x3='W*(1-{part})':y3='H*(1-{part})'"
        ":interpolation=cubic:eval=frame"
    )


# Студія: "full" layout (STUDIO_MONTAGE_LAYOUT=full) — each picture alone on the whole 16:9 screen,
# one after another, no blurred background and no side panels. Fade, subtitles, music and the
# talking logo work as in the usual layout.
def build_fullscreen_image_segment(
    image_path: Path,
    duration: float,
    audio_path: Path,
    out_path: Path,
    seg_num: str,
    audio_start: float = 0.0,
):
    grain_enabled = ENABLE_IMAGE_GRAIN and choose_bool(seg_num, "img_grain", IMAGE_GRAIN_CHANCE)
    color_pop_enabled = ENABLE_IMAGE_COLOR_POP and choose_bool(seg_num, "img_color", IMAGE_COLOR_POP_CHANCE)
    fade_part = get_fade_filter(duration) if ENABLE_IMAGE_FADE else ""
    grain_part = get_grain_filter(grain_enabled)
    color_part = get_color_pop_filter(color_pop_enabled)
    subs_filter = make_segment_subtitles(seg_num, duration)
    subs_part = f",{subs_filter}" if subs_filter else ""
    source_crop = detect_white_border_crop(image_path)
    source_crop_part = f"crop={source_crop}," if source_crop else ""

    vf = (
        f"{source_crop_part}"
        f"scale={VIDEO_WIDTH}:{VIDEO_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={VIDEO_WIDTH}:{VIDEO_HEIGHT},setsar=1,fps={FPS},format=yuv420p"
        f"{get_slow_zoom_filter(seg_num, duration)}"
        f"{grain_part}{color_part}{fade_part}{subs_part}"
    )

    cmd = [
        FFMPEG_EXE,
        "-y",
        "-loop", "1",
        "-i", str(image_path),
        *audio_input_args(audio_path, audio_start),
        "-vf", vf,
        "-map", "0:v:0",
        "-map", "1:a:0",
        *audio_trim_filter_args(audio_start),
        "-t", str(duration),
        *video_encode_args(),
        "-c:a", AUDIO_CODEC,
        "-b:a", AUDIO_BITRATE,
        "-ar", AUDIO_SAMPLE_RATE,
        "-ac", AUDIO_CHANNELS,
        "-shortest",
        str(out_path),
    ]

    run_cmd(cmd, cwd=str(BASE_DIR))


def build_video_segment(
    video_path: Path,
    duration: float,
    audio_path: Path,
    out_path: Path,
    seg_num: str,
    preset: str,
    audio_start: float = 0.0,
):
    duration = max(MIN_SEGMENT_DURATION, duration)
    src_duration = ffprobe_duration(video_path)

    if src_duration <= 0:
        raise RuntimeError(f"Invalid source duration for {video_path}")

    speed_factor = src_duration / duration

    video_scale_w = int(round(VIDEO_WIDTH * VIDEO_CROP_SCALE / 2) * 2)
    video_scale_h = int(round(VIDEO_HEIGHT * VIDEO_CROP_SCALE / 2) * 2)

    base = (
        f"scale={video_scale_w}:{video_scale_h}:force_original_aspect_ratio=increase,"
        f"crop={VIDEO_WIDTH}:{VIDEO_HEIGHT},setsar=1,fps={FPS}"
    )

    appear_part = ""
    if ENABLE_VIDEO_APPEAR and duration > MIN_SEGMENT_DURATION:
        appear_duration = min(VIDEO_APPEAR_DURATION, max(0.06, duration * 0.35))
        appear_part = f",fade=t=in:st=0:d={appear_duration:.3f}"

    subs_filter = make_segment_subtitles(seg_num, duration)
    subs_part = f",{subs_filter}" if subs_filter else ""

    # Видео НЕ трясём: только fullscreen crop и короткое появление.
    if VIDEO_FIT_MODE == "stretch":
        vf = f"{base},setpts=PTS/{speed_factor}{appear_part}{subs_part}"

        cmd = [
            FFMPEG_EXE,
            "-y",
            "-i", str(video_path),
            *audio_input_args(audio_path, audio_start),
            "-vf", vf,
            "-map", "0:v:0",
            "-map", "1:a:0",
            *audio_trim_filter_args(audio_start),
            "-t", str(duration),
            *video_encode_args(),
            "-c:a", AUDIO_CODEC,
            "-b:a", AUDIO_BITRATE,
            "-ar", AUDIO_SAMPLE_RATE,
            "-ac", AUDIO_CHANNELS,
            "-shortest",
            str(out_path),
        ]

    else:
        vf = f"{base}{appear_part}{subs_part}"

        cmd = [
            FFMPEG_EXE,
            "-y",
            "-stream_loop", "-1",
            "-i", str(video_path),
            *audio_input_args(audio_path, audio_start),
            "-vf", vf,
            "-map", "0:v:0",
            "-map", "1:a:0",
            *audio_trim_filter_args(audio_start),
            "-t", str(duration),
            *video_encode_args(),
            "-c:a", AUDIO_CODEC,
            "-b:a", AUDIO_BITRATE,
            "-ar", AUDIO_SAMPLE_RATE,
            "-ac", AUDIO_CHANNELS,
            "-shortest",
            str(out_path),
        ]

    run_cmd(cmd, cwd=str(BASE_DIR))


# =========================
# ОБРАБОТКА ОДНОГО СЕГМЕНТА
# =========================
def process_segment(seg_num: str, audio_path: Path, avatar_set):
    out_seg = SEGMENTS_DIR / f"{seg_num}.mp4"

    # продолжение с места остановки: готовый сегмент пропускаем
    if RESUME and out_seg.exists() and out_seg.stat().st_size > 0:
        print(f"[SKIP {seg_num}] уже собран")
        return

    audio_start, duration = effective_audio_window(audio_path)
    # пишем во временный .part.mp4 и переименуем только при успехе
    tmp_seg = out_seg.parent / f"{seg_num}.part.mp4"

    if seg_num in avatar_set:
        print(f"[SEGMENT {seg_num}] AVATAR PLACEHOLDER -> BLACK | audio={audio_path.name} | {duration:.3f}s")
        build_black_segment(
            duration,
            audio_path,
            tmp_seg,
            seg_num,
            audio_start=audio_start,
        )

    else:
        media_path = find_media_for_number(seg_num)

        if media_path is None:
            print(f"[SEGMENT {seg_num}] MEDIA MISSING -> BLACK | audio={audio_path.name} | {duration:.3f}s")
            build_black_segment(
                duration,
                audio_path,
                tmp_seg,
                seg_num,
                audio_start=audio_start,
            )

        elif is_video(media_path):
            preset = choose_preset(seg_num, VIDEO_PRESETS)
            print(f"[SEGMENT {seg_num}] VIDEO -> {media_path.name} | preset={preset} | {duration:.3f}s")
            build_video_segment(
                media_path,
                duration,
                audio_path,
                tmp_seg,
                seg_num,
                preset,
                audio_start=audio_start,
            )

        elif is_image(media_path):
            preset = choose_preset(seg_num, IMAGE_PRESETS)
            previous_image = find_previous_image(seg_num)
            if previous_image is None:
                print(
                    f"[SEGMENT {seg_num}] RELAY START -> "
                    f"{media_path.name} enters | "
                    f"preset={preset} | {duration:.3f}s"
                )
            else:
                print(
                    f"[SEGMENT {seg_num}] RELAY IMAGE -> "
                    f"{previous_image.name} stays, {media_path.name} enters | "
                    f"preset={preset} | {duration:.3f}s"
                )
            build_image_segment(
                media_path,
                duration,
                audio_path,
                tmp_seg,
                seg_num,
                preset,
                previous_image,
                audio_start=audio_start,
            )

        else:
            print(f"[SEGMENT {seg_num}] UNKNOWN TYPE -> BLACK | audio={audio_path.name} | {duration:.3f}s")
            build_black_segment(
                duration,
                audio_path,
                tmp_seg,
                seg_num,
                audio_start=audio_start,
            )

    os.replace(tmp_seg, out_seg)

    # временный .ass больше не нужен
    (SUBTITLE_TEMP_DIR / f"{seg_num}.ass").unlink(missing_ok=True)


# =========================
# FINAL ASSEMBLY
# =========================
def list_segments(segments_dir: Path):
    return sorted(
        [f for f in segments_dir.iterdir() if re.match(r"^\d+\.mp4$", f.name)],
        key=lambda f: int(f.stem),
    )


def probe_spec(path: Path) -> dict:
    cmd = [
        FFPROBE_EXE,
        "-v", "error",
        "-show_entries",
        "stream=codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels",
        "-of", "json",
        str(path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}\n{result.stderr}")

    data = json.loads(result.stdout)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {
        "video": (
            video["codec_name"],
            video["width"],
            video["height"],
            video["r_frame_rate"],
        ) if video else None,
        "audio": (
            audio["codec_name"],
            audio["sample_rate"],
            audio["channels"],
        ) if audio else None,
    }


def quarantine_broken_segment(path: Path, reason: str):
    """Убирает битый/нечитаемый сегмент с дороги (в подпапку _broken), чтобы
    он не попал ни в текущую финальную сборку, ни в RESUME следующего
    запуска — тот пересоберёт его заново из audio/media, как обычный
    отсутствующий сегмент."""
    broken_dir = path.parent / "_broken"
    broken_dir.mkdir(exist_ok=True)
    dest = broken_dir / path.name
    try:
        if dest.exists():
            dest.unlink()
        path.replace(dest)
    except OSError as e:
        print(f"[BROKEN {path.name}] не удалось убрать файл в _broken: {e}")
    print(f"[BROKEN {path.name}] {reason} -> сегмент пропущен, "
          f"файл перемещён в {broken_dir.name}/ (будет пересобран при следующем запуске).")


def majority_specs(files):
    video_counter = Counter()
    audio_counter = Counter()
    specs = {}

    for path in list(files):
        try:
            spec = probe_spec(path)
            if not spec["video"]:
                raise RuntimeError("нет видеопотока")
        except Exception as e:
            quarantine_broken_segment(path, f"повреждён/нечитаем ({e})")
            continue

        specs[path] = spec
        video_counter[spec["video"]] += 1
        if spec["audio"]:
            audio_counter[spec["audio"]] += 1

    if not video_counter:
        raise RuntimeError("Ни одного читаемого сегмента не найдено для финальной сборки.")
    if not audio_counter:
        raise RuntimeError("Could not determine audio spec for final assembly.")

    return video_counter.most_common(1)[0][0], audio_counter.most_common(1)[0][0], specs


def reencode_to_spec(src: Path, dst: Path, video_spec, audio_spec):
    _, width, height, fps_str = video_spec
    num, den = fps_str.split("/")
    fps = float(num) / float(den)
    _, sample_rate, channels = audio_spec

    cmd = [
        FFMPEG_EXE,
        "-y",
        "-i", str(src),
        "-vf",
        (
            f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,"
            f"setsar=1,fps={fps}"
        ),
        *video_encode_args(),
        "-c:a", AUDIO_CODEC,
        "-b:a", AUDIO_BITRATE,
        "-ar", str(sample_rate),
        "-ac", str(channels),
        str(dst),
    ]
    run_cmd(cmd)


def find_replacement_video() -> Optional[Path]:
    REPLACEMENT_DIR.mkdir(exist_ok=True)
    candidates = [
        f for f in REPLACEMENT_DIR.iterdir()
        if f.is_file() and f.suffix.lower() in VIDEO_EXTENSIONS
    ]
    if len(candidates) > 1:
        names = ", ".join(f.name for f in candidates)
        raise RuntimeError(f"More than one video in {REPLACEMENT_DIR}: {names}")
    return candidates[0] if candidates else None


def maybe_replace_last_segment(files, video_spec, audio_spec):
    replacement = find_replacement_video()
    if replacement is None:
        print(f"No replacement video in {REPLACEMENT_DIR}; final video will use existing last segment.")
        return

    last_file = files[-1]
    backup_dir = BASE_DIR / "_make_final_video_backup" / datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup_path = backup_dir / last_file.name
    shutil.copy2(last_file, backup_path)
    print(f"Backed up original last segment: {backup_path}")

    replacement_spec = probe_spec(replacement)
    tmp_path = SEGMENTS_DIR / "_tmp_replacement.mp4"
    if replacement_spec["video"] != video_spec or replacement_spec["audio"] != audio_spec:
        print(f"Replacement format differs; re-encoding {replacement.name} to match segments.")
        reencode_to_spec(replacement, tmp_path, video_spec, audio_spec)
        source_for_copy = tmp_path
    else:
        source_for_copy = replacement

    last_file.unlink()
    shutil.copy2(source_for_copy, last_file)
    tmp_path.unlink(missing_ok=True)
    print(f"Replaced final segment {last_file.name} with {replacement.name}.")


def normalize_segments(files, video_spec, audio_spec, specs):
    fixed_count = 0
    for path, spec in specs.items():
        if spec["video"] == video_spec and spec["audio"] == audio_spec:
            continue

        print(f"Segment {path.name} differs from final spec; re-encoding.")
        tmp_path = path.with_name(path.stem + "_fix.mp4")
        try:
            reencode_to_spec(path, tmp_path, video_spec, audio_spec)
            path.unlink()
            tmp_path.rename(path)
            fixed_count += 1
        except Exception as e:
            tmp_path.unlink(missing_ok=True)
            quarantine_broken_segment(path, f"не удалось привести к общему формату ({e})")

    if fixed_count:
        print(f"Normalized {fixed_count} segment(s) before concat.")


def concat_segments(segments_dir: Path, output_path: Path):
    files = list_segments(segments_dir)
    if not files:
        raise RuntimeError(f"No mp4 segments found in {segments_dir}")

    list_path = segments_dir / "_concat_list.txt"
    with open(list_path, "w", encoding="utf-8") as fh:
        for seg in files:
            # Студія: an apostrophe in the name of the folder («Сім'я») closes the quote, so it is written its own way.
            name = seg.resolve().as_posix().replace("'", "'\\''")
            fh.write(f"file '{name}'\n")

    cmd = [
        FFMPEG_EXE,
        "-y",
        "-f", "concat",
        "-safe", "0",
        "-i", str(list_path),
        "-c", "copy",
        str(output_path),
    ]
    try:
        run_cmd(cmd)
    finally:
        list_path.unlink(missing_ok=True)


def verify_final_video(path: Path):
    duration = ffprobe_duration(path)

    def last_pts(stream_selector: str) -> float:
        result = subprocess.run(
            [
                FFPROBE_EXE,
                "-v", "error",
                "-select_streams", stream_selector,
                "-show_entries", "packet=pts_time",
                "-of", "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
        )
        if result.returncode != 0:
            raise RuntimeError(f"ffprobe packet check failed for {path}\n{result.stderr}")
        lines = result.stdout.strip().splitlines()
        return float(lines[-1]) if lines else 0.0

    video_last = last_pts("v:0")
    audio_last = last_pts("a:0")
    ok = abs(duration - video_last) < 3 and abs(duration - audio_last) < 3
    return ok, duration, video_last, audio_last


def find_music_files() -> list:
    """Находит ВСЕ аудиофайлы в MUSIC_DIR, без привязки к имени файла."""
    if not MUSIC_DIR.exists():
        return []
    files = [
        f for f in MUSIC_DIR.iterdir()
        if f.is_file() and f.suffix.lower() in AUDIO_EXTENSIONS
    ]
    return sorted(files, key=lambda f: f.name.lower())


def build_music_playlist(music_files: list) -> Path:
    """Склеивает найденные музыкальные файлы в один трек-плейлист
    (единый формат, готовый к зацикливанию через -stream_loop)."""
    tmp_path = OUTPUT_DIR / "_music_playlist.m4a"
    tmp_path.unlink(missing_ok=True)

    if len(music_files) == 1:
        cmd = [
            FFMPEG_EXE, "-y",
            "-i", str(music_files[0]),
            "-vn",
            "-c:a", "aac", "-b:a", "192k",
            "-ar", AUDIO_SAMPLE_RATE, "-ac", AUDIO_CHANNELS,
            str(tmp_path),
        ]
        run_cmd(cmd)
        return tmp_path

    inputs = []
    filter_parts = []
    for i, f in enumerate(music_files):
        inputs += ["-i", str(f)]
        filter_parts.append(f"[{i}:a]")
    filter_complex = "".join(filter_parts) + f"concat=n={len(music_files)}:v=0:a=1[a]"

    cmd = [
        FFMPEG_EXE, "-y",
        *inputs,
        "-filter_complex", filter_complex,
        "-map", "[a]",
        "-c:a", "aac", "-b:a", "192k",
        "-ar", AUDIO_SAMPLE_RATE, "-ac", AUDIO_CHANNELS,
        str(tmp_path),
    ]
    run_cmd(cmd)
    return tmp_path


def add_background_music(video_path: Path):
    """Накладывает зацикленную фоновую музыку на готовое финальное видео."""
    if not ENABLE_BACKGROUND_MUSIC:
        return

    music_files = find_music_files()
    if not music_files:
        print("=" * 70)
        print(f"[MUSIC] ВНИМАНИЕ: в папке {MUSIC_DIR.resolve()} нет аудиофайлов.")
        print(f"[MUSIC] Поддерживаемые расширения: {', '.join(sorted(AUDIO_EXTENSIONS))}")
        print("[MUSIC] Фоновая музыка НЕ добавлена в финальное видео.")
        print("=" * 70)
        return

    print("=" * 70)
    print(f"[MUSIC] Найдено файлов музыки: {len(music_files)} -> "
          f"{', '.join(f.name for f in music_files)}")
    print(f"[MUSIC] Папка: {MUSIC_DIR.resolve()}")
    print("=" * 70)

    duration = ffprobe_duration(video_path)
    fade_out_start = max(0.0, duration - MUSIC_FADE_OUT)

    playlist = build_music_playlist(music_files)
    tmp_out = video_path.with_name(video_path.stem + "_with_music.mp4")

    music_filter = (
        f"[1:a]volume={MUSIC_VOLUME},"
        f"afade=t=in:st=0:d={MUSIC_FADE_IN},"
        f"afade=t=out:st={fade_out_start:.3f}:d={MUSIC_FADE_OUT}[music];"
        f"[0:a][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]"
    )

    cmd = [
        FFMPEG_EXE, "-y",
        "-i", str(video_path),
        "-stream_loop", "-1",
        "-i", str(playlist),
        "-filter_complex", music_filter,
        "-map", "0:v:0",
        "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", AUDIO_CODEC,
        "-b:a", AUDIO_BITRATE,
        "-ar", AUDIO_SAMPLE_RATE,
        "-ac", AUDIO_CHANNELS,
        "-shortest",
        str(tmp_out),
    ]
    run_cmd(cmd)

    playlist.unlink(missing_ok=True)
    video_path.unlink()
    tmp_out.rename(video_path)
    print(f"[MUSIC] Фоновая музыка добавлена (громкость={MUSIC_VOLUME}, "
          f"fade_in={MUSIC_FADE_IN}s, fade_out={MUSIC_FADE_OUT}s).")


def find_talking_logo_images():
    """Проверяет, что оба файла рта на месте. Возвращает (open, closed) или
    None, если оверлей выключен/файлов нет."""
    if not ENABLE_TALKING_LOGO:
        return None
    if not LOGO_OPEN_FILE.exists() or not LOGO_CLOSED_FILE.exists():
        print("=" * 70)
        print(f"[LOGO] ВНИМАНИЕ: не найдены оба файла в {LOGO_DIR.resolve()}")
        print(f"[LOGO] Нужны РОВНО эти два имени: "
              f"{LOGO_OPEN_FILE.name} (открытый рот), {LOGO_CLOSED_FILE.name} (закрытый рот)")
        print("[LOGO] Говорящий логотип НЕ будет добавлен.")
        print("=" * 70)
        return None
    return LOGO_OPEN_FILE, LOGO_CLOSED_FILE


def detect_silence_intervals(path: Path, threshold_db: float, min_duration: float):
    """Возвращает список (start, end) отрезков тишины по ВСЕЙ длине файла/видео.
    Если ролик заканчивается тишиной без парного silence_end в логе,
    end = None (позже подставляется общая длительность)."""
    cmd = [
        FFMPEG_EXE,
        "-i", str(path),
        "-af", f"silencedetect=noise={threshold_db}dB:d={min_duration}",
        "-f", "null",
        "-",
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    log = result.stderr or ""

    starts = [float(x) for x in re.findall(r"silence_start:\s*(-?[0-9.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end:\s*(-?[0-9.]+)", log)]

    intervals = list(zip(starts, ends))
    if len(starts) > len(ends):
        intervals.append((starts[-1], None))
    return intervals


def compute_speech_and_silence_windows(silence_intervals, total_duration: float):
    """Инвертирует список пауз тишины в список отрезков РЕЧИ, и заодно
    возвращает сами отрезки тишины (обрезанные по длительности видео)."""
    speech, silence = [], []
    cursor = 0.0
    for s, e in silence_intervals:
        s = max(0.0, min(s, total_duration))
        e = total_duration if e is None else max(0.0, min(e, total_duration))
        if s > cursor:
            speech.append((cursor, s))
        if e > s:
            silence.append((s, e))
        cursor = max(cursor, e)
    if cursor < total_duration:
        speech.append((cursor, total_duration))

    speech = [(a, b) for a, b in speech if b - a > 0.02]
    silence = [(a, b) for a, b in silence if b - a > 0.02]
    return speech, silence


def build_mouth_toggle_windows(speech_windows, silence_windows, flap_interval: float):
    """Разбивает каждый отрезок речи на мелкие куски, помечая их попеременно
    open/closed (эффект "болтающегося рта"). Отрезки тишины целиком идут
    в closed — рот в покое, но логотип не исчезает из кадра."""
    open_windows = []
    closed_windows = list(silence_windows)

    for s, e in speech_windows:
        t = s
        state_open = True
        while t < e - 1e-6:
            t_end = min(e, t + flap_interval)
            (open_windows if state_open else closed_windows).append((t, t_end))
            t = t_end
            state_open = not state_open

    return open_windows, closed_windows


def enable_expr(windows) -> str:
    """FFmpeg enable-выражение: 'between(t,a,b)+between(t,c,d)+...'
    (запятые внутри between() экранированы \\, — так требует парсер фильтров)."""
    if not windows:
        return "0"
    return "+".join(f"between(t\\,{s:.3f}\\,{e:.3f})" for s, e in windows)


def add_talking_logo(video_path: Path):
    """Накладывает на готовое видео говорящий логотип: он висит неподвижно
    в LOGO_X/LOGO_Y и открывает/закрывает рот в такт закадровому голосу."""
    images = find_talking_logo_images()
    if images is None:
        return
    open_png, closed_png = images

    duration = ffprobe_duration(video_path)

    print("=" * 70)
    print("[LOGO] Ищу паузы в закадровом голосе для синхронизации рта...")
    silence_intervals = detect_silence_intervals(
        video_path, LOGO_SILENCE_THRESHOLD_DB, LOGO_SILENCE_MIN_DURATION
    )
    speech, silence = compute_speech_and_silence_windows(silence_intervals, duration)
    open_windows, closed_windows = build_mouth_toggle_windows(speech, silence, LOGO_FLAP_INTERVAL)
    print(f"[LOGO] Отрезков речи: {len(speech)} | переключений рта: "
          f"открыт={len(open_windows)}, закрыт={len(closed_windows)}")
    print("=" * 70)

    if not open_windows and not closed_windows:
        print("[LOGO] Не удалось построить тайминг рта — логотип не наложен.")
        return

    tmp_out = video_path.with_name(video_path.stem + "_with_logo.mp4")

    open_enable = enable_expr(open_windows)
    closed_enable = enable_expr(closed_windows)

    filter_complex = (
        f"[1:v]scale={LOGO_WIDTH}:-1[logo_open];"
        f"[2:v]scale={LOGO_WIDTH}:-1[logo_closed];"
        f"[0:v][logo_open]overlay=x={LOGO_X}:y={LOGO_Y}:enable='{open_enable}'[v1];"
        f"[v1][logo_closed]overlay=x={LOGO_X}:y={LOGO_Y}:enable='{closed_enable}'[vout]"
    )

    cmd = [
        FFMPEG_EXE, "-y",
        "-i", str(video_path),
        "-i", str(open_png),
        "-i", str(closed_png),
        "-filter_complex", filter_complex,
        "-map", "[vout]",
        "-map", "0:a:0",
        *video_encode_args(),
        "-c:a", "copy",
        str(tmp_out),
    ]
    run_cmd(cmd, cwd=str(BASE_DIR))

    video_path.unlink()
    tmp_out.rename(video_path)
    print(f"[LOGO] Говорящий логотип наложен ({len(open_windows) + len(closed_windows)} переключений рта).")


def build_final_video(expected_numbers):
    files = list_segments(SEGMENTS_DIR)
    expected_set = {num for num, _ in expected_numbers}
    actual_set = {path.stem for path in files}
    missing = sorted(expected_set - actual_set)
    if missing:
        preview = ", ".join(missing[:20])
        more = "..." if len(missing) > 20 else ""
        print("=" * 70)
        print(f"[SKIP] Не найдено {len(missing)} сегмент(ов), пропускаю их и "
              f"продолжаю сборку из остальных: {preview}{more}")
        print("=" * 70)

    if not files:
        raise RuntimeError("Нет ни одного собранного сегмента — сборку финального видео сделать не из чего.")

    print(f"Preparing final assembly from {len(files)} segment(s).")
    video_spec, audio_spec, specs = majority_specs(files)
    print(f"Final spec: video={video_spec} audio={audio_spec}")

    normalize_segments(files, video_spec, audio_spec, specs)
    files = list_segments(SEGMENTS_DIR)
    maybe_replace_last_segment(files, video_spec, audio_spec)

    print(f"Concatenating final video: {FINAL_VIDEO_PATH}")
    concat_segments(SEGMENTS_DIR, FINAL_VIDEO_PATH)

    ok, duration, video_last, audio_last = verify_final_video(FINAL_VIDEO_PATH)
    print(f"Final check: duration={duration:.1f}s video_last={video_last:.1f}s audio_last={audio_last:.1f}s")
    if not ok:
        raise RuntimeError(
            f"Final video failed duration check: duration={duration:.1f}s "
            f"video_last={video_last:.1f}s audio_last={audio_last:.1f}s"
        )

    add_talking_logo(FINAL_VIDEO_PATH)
    add_background_music(FINAL_VIDEO_PATH)

    print(f"Final video ready: {FINAL_VIDEO_PATH}")


# =========================
# MAIN
# =========================
def main():
    ensure_dirs()

    if not AUDIO_DIR.exists():
        raise FileNotFoundError(f"Не найдена папка с аудио-частями: {AUDIO_DIR}")

    if not MEDIA_DIR.exists():
        raise FileNotFoundError(f"Не найдена папка: {MEDIA_DIR}")

    # убираем недоделанные временные файлы от прошлого прерванного прогона
    for leftover in SEGMENTS_DIR.glob("*.part.mp4"):
        leftover.unlink()
    for leftover in SEGMENTS_DIR.glob("*.ass"):
        leftover.unlink()

    if ENABLE_SUBTITLES:
        load_paragraphs()
        if PARAGRAPHS and not FONTS_DIR.exists():
            print(f"[SUBS] папка со шрифтом не найдена: {FONTS_DIR} — "
                  f"libass возьмёт шрифт по умолчанию вместо {SUB_FONT}.")

    # media/ грузим ДО audio/, чтобы позиция файла в media/ была известна
    # заранее — сопоставление идёт строго по порядку (1-й <-> 1-й, 2-й <-> 2-й ...)
    load_media_files()

    audio_parts = find_audio_parts()
    if not audio_parts:
        raise FileNotFoundError(f"В папке {AUDIO_DIR} нет аудио-частей")

    # Проверка "1 к 1": количество файлов в audio/, media/ и строк в lines.txt
    # должно совпадать. Если нет — где-то не хватает файла/строки, и синхронизация
    # для "лишних" элементов на конце неизбежно съедет.
    n_audio = len(audio_parts)
    n_media = len(MEDIA_FILES)
    n_lines = len(PARAGRAPHS) if ENABLE_SUBTITLES else None

    print("=" * 70)
    print(f"[SYNC] аудио: {n_audio} | media: {n_media}"
          + (f" | строк в lines.txt: {n_lines}" if n_lines is not None else ""))
    print("=" * 70)

    if n_media != n_audio:
        print("=" * 70)
        print(f"[SYNC] ВНИМАНИЕ: файлов в audio/ = {n_audio}, а в media/ = {n_media}. "
              "Количество должно быть одинаковым для честной синхронизации 1-к-1!")
        if n_media < n_audio:
            print(f"[SYNC] Сегментам с {n_media}-го и дальше будет назначаться "
                  "MEDIA MISSING (чёрный фон).")
        else:
            print(f"[SYNC] Лишние файлы в media/ (с {n_audio}-го и дальше) "
                  "просто не будут использованы.")
        print("=" * 70)

    if ENABLE_SUBTITLES and PARAGRAPHS and len(PARAGRAPHS) != n_audio:
        print("=" * 70)
        print(f"[SUBS] ВНИМАНИЕ: строк в lines.txt = {len(PARAGRAPHS)}, "
              f"а аудио-частей = {n_audio}. Числа не совпадают!")
        print("[SUBS] Субтитры будут только у первых "
              f"{min(len(PARAGRAPHS), n_audio)} сегмент(ов) по порядку "
              "(1-я строка -> 1-й аудиофайл, 2-я -> 2-й, и т.д.).")
        print("=" * 70)

    avatar_set = read_avatar_map()

    jobs = max(1, PARALLEL_JOBS)
    print(f"Найдено аудио-частей: {len(audio_parts)}")
    print(f"Аватарных placeholder-сегментов: {len(avatar_set)}")
    print(f"Параллельных задач: {jobs} | кодек: {'NVENC (GPU)' if USE_GPU else 'libx264 (CPU)'}")

    errors = []
    if jobs == 1:
        for seg_num, audio_path in audio_parts:
            try:
                process_segment(seg_num, audio_path, avatar_set)
            except Exception as e:
                errors.append((seg_num, e))
                print(f"[ERROR {seg_num}] {e}")
    else:
        with ThreadPoolExecutor(max_workers=jobs) as ex:
            futures = {
                ex.submit(process_segment, seg_num, audio_path, avatar_set): seg_num
                for seg_num, audio_path in audio_parts
            }
            for fut in as_completed(futures):
                seg_num = futures[fut]
                try:
                    fut.result()
                except Exception as e:
                    errors.append((seg_num, e))
                    print(f"[ERROR {seg_num}] {e}")

    if errors:
        preview = ", ".join(seg_num for seg_num, _ in errors[:20])
        more = "..." if len(errors) > 20 else ""
        print("=" * 70)
        print(f"[SKIP] Не удалось собрать {len(errors)} сегмент(ов) — пропускаю их и "
              f"продолжаю дальше: {preview}{more}")
        print("=" * 70)

    if BUILD_FINAL_VIDEO:
        failed_nums = {seg_num for seg_num, _ in errors}
        usable_parts = [(seg_num, p) for seg_num, p in audio_parts if seg_num not in failed_nums]
        build_final_video(usable_parts)

    print("\nГОТОВО:")
    print(f"Сегменты со звуком: {SEGMENTS_DIR}")


if __name__ == "__main__":
    main()