"""Mikser'i bu bilgisayarda çalıştırır. Kullanım: python server.py [--open]

Şarkılar data/songs altında kanallarına ayrılmış olarak saklanır, dışarıya hiçbir şey gönderilmez.
Ekrandaki mix ayarları tarayıcıda adrese bağlı durduğu için kapı numarası sabittir.
"""
import hashlib
import json
import logging
import math
import os
import queue
import shutil
import socket
import sys
import threading
import time
import traceback
import urllib.request
import uuid
import webbrowser
from pathlib import Path

import numpy as np
import uvicorn
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import engine
from engine import STEMS, AudioError

PORT = int(os.environ.get("MIKSER_PORT", 5179))
URL = f"http://localhost:{PORT}/"
ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("MIKSER_DATA", ROOT / "data"))
SONGS, CACHE, TMP = DATA / "songs", DATA / "cache", DATA / "tmp"
CACHE_LIMIT = 4 * 1024 ** 3
UPLOAD_LIMIT = 1024 ** 3


# ---------- Şarkı kitaplığı ----------

class Cancelled(Exception):
    pass


songs = {}
lock = threading.RLock()
jobs = queue.Queue()


def folder(song_id):
    return SONGS / song_id


def save(song):
    path = folder(song["id"]) / "song.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(song, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def update(song_id, **values):
    with lock:
        song = songs.get(song_id)
        if not song:
            raise Cancelled
        song.update(values)
        if set(values) - {"progress"}:  # yalnızca ilerleme değiştiyse diske yazmaya değmez
            save(song)
        return song


def get(song_id, ready=False):
    with lock:
        song = songs.get(song_id)
    if not song:
        raise HTTPException(404, "Şarkı bulunamadı.")
    if ready and song["status"] != "ready":
        raise HTTPException(409, "Şarkı henüz hazır değil.")
    return song


def load_library():
    for path in (SONGS, CACHE, TMP):
        path.mkdir(parents=True, exist_ok=True)
    for old in TMP.iterdir():
        old.unlink(missing_ok=True)
    for path in SONGS.glob("*/song.json"):
        try:
            song = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            continue
        songs[song["id"]] = song
        if song["status"] not in ("ready", "error"):  # uygulama ayırma sürerken kapanmış
            song.update(status="queued", progress=0)
            jobs.put(song["id"])


def analyse(wav, stems):
    grid = engine.snap_to_drums(engine.build_grid(*engine.detect_beats(wav)), stems["drums"])
    key, mode, sure, cents = engine.detect_key(stems)
    return {"grid": grid, "key": key, "mode": mode, "keySure": round(sure, 2), "cents": cents}


def process(song_id):
    dest = folder(song_id)
    source = dest / "source"
    update(song_id, status="reading", progress=0)
    wav = engine.decode(source)
    update(song_id, status="separating", duration=wav.shape[1] / engine.SR)
    stems = engine.separate(wav, lambda p: update(song_id, progress=round(p, 3)))

    update(song_id, status="analysing", progress=1)
    found = analyse(wav, stems)
    start = engine.vocal_start(stems["vocals"], wav)
    level = engine.loudness(wav)
    # Kanallar tek tek 0 dB'yi aşabilir, esnetme de tepeleri biraz yükseltir. Kırpılmasın diye hepsi aynı oranda kısılır.
    scale = min(1.0, 0.7 / max(1e-9, *(float(np.abs(s).max()) for s in stems.values())))
    for name, data in stems.items():
        engine.write(dest / f"{name}.flac", data * scale)
    (dest / "peaks.bin").write_bytes(b"".join(engine.peaks(stems[n] * scale).tobytes() for n in STEMS))

    update(song_id, status="ready", **found,
           loudness=round(level + 20 * math.log10(scale), 2), vocalStart=start, rev=1)
    source.unlink(missing_ok=True)


def worker():
    while True:
        song_id = jobs.get()
        try:
            process(song_id)
        except (Cancelled, KeyboardInterrupt):
            pass  # şarkı işlenirken silindi
        except Exception as err:
            text = str(err)
            if not isinstance(err, AudioError):
                traceback.print_exc()
                text = "Şarkı işlenirken beklenmedik bir hata oldu."
            try:
                update(song_id, status="error", error=text)
            except Cancelled:
                pass
        if song_id not in songs:
            shutil.rmtree(folder(song_id), ignore_errors=True)


# ---------- Esnetilmiş kanallar ----------

render_slots = threading.Semaphore(6)
render_locks = {}


def rendered(song, stem, bpm, mult, semitones):
    """Kanalın istenen hız ve tondaki hali; bir kez üretilir, sonra önbellekten gelir."""
    raw = folder(song["id"]) / f"{stem}.flac"
    grid = song["grid"]
    pitched = stem != "drums" and abs(semitones) > 0.01
    if grid["steady"] and not pitched and abs(bpm / (engine.grid_bpm(grid) * mult) - 1) < 2e-5:
        return raw  # hiçbir şey değişmiyor: özgün ses en temizi
    key = json.dumps([song["id"], stem, grid["points"], round(bpm, 4), mult, round(semitones, 3) if pitched else 0])
    path = CACHE / f"{song['id']}-{stem}-{hashlib.sha1(key.encode()).hexdigest()[:16]}.flac"
    with lock:
        own = render_locks.setdefault(path.name, threading.Lock())
    with own:
        if path.exists():
            os.utime(path)
            return path
        with render_slots:
            engine.reshape(raw, path, grid, stem, bpm, mult, semitones)
    trim_cache(keep=path)
    return path


def trim_cache(keep):
    files = sorted(CACHE.glob("*.flac"), key=lambda p: p.stat().st_mtime)
    total = sum(p.stat().st_size for p in files)
    for path in files:
        if total <= CACHE_LIMIT:
            break
        if path == keep:
            continue
        size = path.stat().st_size
        try:
            path.unlink()
            total -= size
        except OSError:
            pass  # şu an tarayıcıya gönderiliyor


# ---------- API ----------

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def only_this_page(request: Request, call_next):
    """Tarayıcıda açık başka bir site bu sunucuya istek gönderemesin."""
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if host not in (f"localhost:{PORT}", f"127.0.0.1:{PORT}") or (origin and origin != f"http://{host}"):
        return Response(status_code=403)
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.exception_handler(HTTPException)
async def http_error(_, err):
    return JSONResponse({"error": err.detail}, err.status_code)


async def receive(request, path):
    size = 0
    with open(path, "wb") as out:
        async for chunk in request.stream():
            size += len(chunk)
            if size > UPLOAD_LIMIT:
                raise HTTPException(413, "Dosya çok büyük.")
            out.write(chunk)


@app.get("/api/songs")
def list_songs():
    with lock:
        return sorted(songs.values(), key=lambda s: -s["created"])


@app.post("/api/songs")
async def add_song(request: Request, name: str):
    song_id = uuid.uuid4().hex[:12]
    folder(song_id).mkdir()
    try:
        await receive(request, folder(song_id) / "source")
    except BaseException:
        shutil.rmtree(folder(song_id), ignore_errors=True)
        raise
    song = {"id": song_id, "name": Path(name).stem[:120] or "Adsız", "created": time.time(), "status": "queued", "progress": 0}
    with lock:
        songs[song_id] = song
        save(song)
    jobs.put(song_id)
    return song


@app.get("/api/songs/{song_id}")
def get_song(song_id: str):
    return get(song_id)


@app.delete("/api/songs/{song_id}")
def delete_song(song_id: str):
    song = get(song_id)
    with lock:
        busy = song["status"] not in ("ready", "error", "queued")
        del songs[song_id]
    if not busy:  # işlenmekte olanın klasörünü işi bırakınca `worker` siler
        shutil.rmtree(folder(song_id), ignore_errors=True)
    for path in CACHE.glob(f"{song_id}-*.flac"):
        path.unlink(missing_ok=True)
    return {}


@app.patch("/api/songs/{song_id}")
async def edit_song(song_id: str, request: Request):
    """Algılamayı elle düzeltir: {bpm} | {shift: ±vuruş} | {key, mode}"""
    body = await request.json()
    song = get(song_id, ready=True)
    grid = song["grid"]
    if "bpm" in body:
        bpm = float(body["bpm"])
        if not 30 <= bpm <= 300:
            raise HTTPException(400, "Tempo 30 ile 300 arasında olmalı.")
        first = next(t for k, t in grid["points"] if k >= 0)
        points = [[0, first], [1, round(first + 60 / bpm, 6)]]
        return update(song_id, grid={"points": points, "steady": True, "found": True}, rev=song["rev"] + 1)
    if "shift" in body:
        points = [[k - int(body["shift"]), t] for k, t in grid["points"]]
        return update(song_id, grid={**grid, "points": points}, rev=song["rev"] + 1)
    if body.get("mode") in ("maj", "min") and body.get("key") in range(12):
        return update(song_id, key=body["key"], mode=body["mode"])
    raise HTTPException(400, "Geçersiz istek.")


@app.post("/api/songs/{song_id}/detect")
def detect_again(song_id: str):
    song = get(song_id, ready=True)
    stems = engine.read_stems(folder(song_id))
    return update(song_id, **analyse(sum(stems.values()), stems), rev=song["rev"] + 1)


@app.get("/api/songs/{song_id}/peaks")
def get_peaks(song_id: str):
    get(song_id, ready=True)
    return FileResponse(folder(song_id) / "peaks.bin", media_type="application/octet-stream")


@app.get("/api/songs/{song_id}/audio/{stem}")
def get_audio(song_id: str, stem: str, bpm: float, mult: float = 1, semi: float = 0):
    song = get(song_id, ready=True)
    if stem not in STEMS or not 30 <= bpm <= 300 or mult not in (0.5, 1, 2) or abs(semi) > 13:
        raise HTTPException(400, "Geçersiz istek.")
    return FileResponse(rendered(song, stem, bpm, mult, semi), media_type="audio/flac")


@app.post("/api/mp3")
async def make_mp3(request: Request, tasks: BackgroundTasks):
    name = TMP / uuid.uuid4().hex
    wav, mp3 = name.with_suffix(".wav"), name.with_suffix(".mp3")
    tasks.add_task(lambda: [p.unlink(missing_ok=True) for p in (wav, mp3)])
    await receive(request, wav)
    res = engine.ffmpeg("-f", "wav", "-i", wav, "-c:a", "libmp3lame", "-b:a", "320k", mp3)
    if res.returncode:
        raise HTTPException(500, "MP3 oluşturulamadı.")
    return FileResponse(mp3, media_type="audio/mpeg", background=tasks)


app.mount("/", StaticFiles(directory=ROOT / "web", html=True))


# ---------- Başlatma ----------

def already_running():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=2) as res:
            return b'content="synt-mikser"' in res.read(2000)
    except OSError:
        return False


def main():
    for out in (sys.stdout, sys.stderr):
        out.reconfigure(errors="replace")  # çıktı dosyaya yönlenirse Türkçe harf hata vermesin
    show = "--open" in sys.argv
    with socket.socket() as probe:
        taken = probe.connect_ex(("127.0.0.1", PORT)) == 0
    if taken:
        if already_running():
            print("Mikser zaten çalışıyor.")
            if show:
                webbrowser.open(URL)
            return
        sys.exit(f"{PORT} numaralı kapıyı başka bir program kullanıyor. Onu kapatıp yeniden dene.")
    problem = engine.check_tools()
    if problem:
        sys.exit(problem)
    logging.getLogger("asyncio").setLevel(logging.CRITICAL)  # tarayıcının yarıda kestiği istekler hata dökümü basmasın
    load_library()
    threading.Thread(target=worker, daemon=True).start()
    print(f"Mikser çalışıyor: {URL}\nKapatmak için bu pencereyi kapat.", flush=True)
    if show:
        threading.Timer(1, webbrowser.open, [URL]).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
