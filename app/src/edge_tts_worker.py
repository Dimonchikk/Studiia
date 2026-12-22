"""Озвучка через бібліотеку edge-tts (голоси Microsoft Edge).

  python edge_tts_worker.py voices                       -> JSON-список голосів у stdout
  python edge_tts_worker.py speak VOICE RATE VOLUME OUT  -> текст зі stdin (UTF-8), mp3 у файл OUT
  python edge_tts_worker.py serve                        -> працює, поки відкритий stdin: рядок JSON на вході
      {"id", "text", "voice", "rate", "volume", "out"} -> рядок JSON на виході {"id", "ok"} або {"id", "error"}.
      Один процес на всю озвучку: не треба запускати Python заново для кожного рядка тексту.
RATE і VOLUME — цілі числа у відсотках, напр. 0, 10, -5.
"""

import asyncio
import json
import sys
import threading

import edge_tts


def percent(value: str) -> str:
    n = int(value)
    return f"+{n}%" if n >= 0 else f"{n}%"


async def voices() -> None:
    items = await edge_tts.list_voices()
    out = [{"name": v["ShortName"], "locale": v["Locale"], "gender": v["Gender"]} for v in items]
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


async def speak(voice: str, rate: str, volume: str, out_path: str) -> None:
    text = sys.stdin.buffer.read().decode("utf-8").strip()
    if not text:
        raise ValueError("empty text")
    communicate = edge_tts.Communicate(text, voice, rate=percent(rate), volume=percent(volume))
    await communicate.save(out_path)


async def serve() -> None:
    loop = asyncio.get_running_loop()
    jobs: dict = {}
    inbox: asyncio.Queue = asyncio.Queue()

    def reader() -> None:
        for raw in sys.stdin.buffer:
            loop.call_soon_threadsafe(inbox.put_nowait, raw)
        loop.call_soon_threadsafe(inbox.put_nowait, None)

    def answer(value: dict) -> None:
        sys.stdout.buffer.write(json.dumps(value, ensure_ascii=False).encode("utf-8") + b"\n")
        sys.stdout.buffer.flush()

    async def work(job: dict) -> None:
        try:
            communicate = edge_tts.Communicate(
                job["text"], job["voice"], rate=percent(job["rate"]), volume=percent(job["volume"])
            )
            await communicate.save(job["out"])
            answer({"id": job["id"], "ok": True})
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - one bad line must not stop the others
            answer({"id": job["id"], "error": f"{type(error).__name__}: {error}"})
        finally:
            jobs.pop(job["id"], None)

    threading.Thread(target=reader, daemon=True).start()
    while True:
        raw = await inbox.get()
        if raw is None:
            break
        job = json.loads(raw)
        if "cancel" in job:
            task = jobs.get(job["cancel"])
            if task:
                task.cancel()
            continue
        jobs[job["id"]] = asyncio.create_task(work(job))
    for task in list(jobs.values()):
        task.cancel()


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "voices":
        asyncio.run(voices())
        return 0
    if len(sys.argv) == 6 and sys.argv[1] == "speak":
        asyncio.run(speak(*sys.argv[2:6]))
        return 0
    if len(sys.argv) == 2 and sys.argv[1] == "serve":
        asyncio.run(serve())
        return 0
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001 - report any failure to the Node side as one line
        sys.stderr.write(f"{type(error).__name__}: {error}\n")
        sys.exit(1)
