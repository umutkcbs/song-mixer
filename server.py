"""Synt Mikser'i bu bilgisayarda çalıştırır. Kullanım: python server.py [--open]

Şarkıları kanallarına ayırır, tempo-ton eşler, ayrılmış kanalları düzenlenebilir notalara çevirir
ve Synthesizer ile tek bir stüdyoda çalıştırır. Dışarıya hiçbir şey gönderilmez.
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
from engine import ALL_STEMS, STEMS_4, STEMS_6, AudioError

PORT = int(os.environ.get("MIKSER_PORT", 5179))
URL = f"http://localhost:{PORT}/"
ROOT = Path(__file__).resolve().parent


def _resolve_data_dir():
    if env := os.environ.get("MIKSER_DATA"):
        return Path(env)
    # Mevcut mixer/data klasöründe ayrılmış şarkılar varsa doğrudan orayı kullan (kopyalama gerekmez).
    legacy = ROOT / "mixer" / "data"
    local = ROOT / "data"
    if (legacy / "songs").exists() and not (local / "songs").exists():
        return legacy
    return local


DATA = _resolve_data_dir()
SONGS, CACHE, TMP, PROJECTS = DATA / "songs", DATA / "cache", DATA / "tmp", DATA / "projects"
CACHE_LIMIT = 4 * 1024 ** 3
UPLOAD_LIMIT = 1024 ** 3
PROJECT_LIMIT = 32 * 1024 ** 2
PROJECT_ID_RE = __import__("re").compile(r"^[A-Za-z0-9_-]{1,32}$")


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
        if set(values) - {"progress"}:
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
    for path in (SONGS, CACHE, TMP, PROJECTS):
        path.mkdir(parents=True, exist_ok=True)
    for old in TMP.iterdir():
        old.unlink(missing_ok=True)
    for path in SONGS.glob("*/song.json"):
        try:
            song = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            continue
        songs[song["id"]] = song
        if song["status"] not in ("ready", "error"):
            song.update(status="queued", progress=0)
            jobs.put(song["id"])


def analyse(wav, stems):
    grid = engine.snap_to_drums(engine.build_grid(*engine.detect_beats(wav)), stems["drums"])
    key, mode, sure, cents = engine.detect_key(stems)
    return {"grid": grid, "key": key, "mode": mode, "keySure": round(sure, 2), "cents": cents}


def song_stems(song):
    stems = song.get("stems")
    return tuple(stems) if stems else STEMS_4


def process(song_id):
    dest = folder(song_id)
    source = dest / "source"
    with lock:
        song = songs.get(song_id)
        if not song:
            raise Cancelled
        want_6 = int(song.get("stemsMode") or 4) == 6
        upgrading = bool(song.get("upgrading"))

    stem_names = STEMS_6 if want_6 else STEMS_4
    update(song_id, status="reading", progress=0)
    if upgrading and not source.exists():
        # Mevcut 4 kayıpsız FLAC kanaldan tam karışımı geri kurup 6 kanala ayır
        old_stems = engine.read_stems(dest, STEMS_4)
        wav = sum(old_stems.values())
    else:
        wav = engine.decode(source)

    update(song_id, status="separating", duration=wav.shape[1] / engine.SR)
    stems = engine.separate(wav, lambda p: update(song_id, progress=round(p, 3)), stems_count=6 if want_6 else 4)

    scale = min(1.0, 0.7 / max(1e-9, *(float(np.abs(s).max()) for s in stems.values())))
    for name in stem_names:
        engine.write(dest / f"{name}.flac", stems[name] * scale)
    (dest / "peaks.bin").write_bytes(b"".join(engine.peaks(stems[n] * scale).tobytes() for n in stem_names))
    for path in CACHE.glob(f"{song_id}-*.flac"):
        path.unlink(missing_ok=True)

    if upgrading and song.get("grid"):
        # Mevcut tempo/ton düzeltmelerini koru, yalnızca yeni kanalları etkinleştir
        update(song_id, status="ready", stems=list(stem_names), stemsMode=6, upgrading=False,
               rev=int(song.get("rev", 1)) + 1)
    else:
        update(song_id, status="analysing", progress=1)
        found = analyse(wav, stems)
        start = engine.vocal_start(stems["vocals"], wav)
        level = engine.loudness(wav)
        update(song_id, status="ready", **found,
               stems=list(stem_names), stemsMode=len(stem_names), upgrading=False,
               loudness=round(level + 20 * math.log10(scale), 2), vocalStart=start, rev=1)
    source.unlink(missing_ok=True)


def worker():
    while True:
        song_id = jobs.get()
        try:
            process(song_id)
        except (Cancelled, KeyboardInterrupt):
            pass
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
        return raw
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
            pass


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
async def add_song(request: Request, name: str, stems: int = 4):
    if stems not in (4, 6):
        raise HTTPException(400, "Kanal sayısı 4 veya 6 olmalı.")
    song_id = uuid.uuid4().hex[:12]
    folder(song_id).mkdir()
    try:
        await receive(request, folder(song_id) / "source")
    except BaseException:
        shutil.rmtree(folder(song_id), ignore_errors=True)
        raise
    song = {
        "id": song_id, "name": Path(name).stem[:120] or "Adsız",
        "created": time.time(), "status": "queued", "progress": 0,
        "stemsMode": stems,
    }
    with lock:
        songs[song_id] = song
        save(song)
    jobs.put(song_id)
    return song


@app.post("/api/songs/{song_id}/upgrade6")
def upgrade_to_six_stems(song_id: str):
    """Mevcut 4 kanallı bir şarkıyı 6 kanala (Gitar + Piyano dahil) yükseltir."""
    song = get(song_id, ready=True)
    if len(song_stems(song)) >= 6:
        return song
    updated = update(song_id, status="queued", progress=0, stemsMode=6, upgrading=True)
    jobs.put(song_id)
    return updated


@app.get("/api/songs/{song_id}")
def get_song(song_id: str):
    return get(song_id)


@app.delete("/api/songs/{song_id}")
def delete_song(song_id: str):
    song = get(song_id)
    with lock:
        busy = song["status"] not in ("ready", "error", "queued")
        del songs[song_id]
    if not busy:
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
    stems = engine.read_stems(folder(song_id), song_stems(song))
    return update(song_id, **analyse(sum(stems.values()), stems), rev=song["rev"] + 1)


@app.get("/api/songs/{song_id}/peaks")
def get_peaks(song_id: str):
    get(song_id, ready=True)
    return FileResponse(folder(song_id) / "peaks.bin", media_type="application/octet-stream")


@app.get("/api/songs/{song_id}/audio/{stem}")
def get_audio(song_id: str, stem: str, bpm: float, mult: float = 1, semi: float = 0):
    song = get(song_id, ready=True)
    if stem not in song_stems(song) or not 30 <= bpm <= 300 or mult not in (0.5, 1, 2) or abs(semi) > 13:
        raise HTTPException(400, "Geçersiz istek.")
    return FileResponse(rendered(song, stem, bpm, mult, semi), media_type="audio/flac")


@app.post("/api/songs/{song_id}/transcribe")
async def transcribe(song_id: str, request: Request):
    """Ayrılmış bir kanalı Synt içinde düzenlenebilir notalara dönüştürür."""
    song = get(song_id, ready=True)
    body = await request.json()
    stem = body.get("stem")
    if stem not in song_stems(song):
        raise HTTPException(400, "Geçersiz kanal.")
    mult = float(body.get("mult", 1.0))
    if not 0.25 <= mult <= 4.0:
        raise HTTPException(400, "Geçersiz hız çarpanı.")
    semi = float(body.get("semi", 0.0))
    if abs(semi) > 24:
        raise HTTPException(400, "Geçersiz ton kaydırması.")
    quantize = float(body.get("quantize", 0.25))
    if not 0 <= quantize <= 4:
        raise HTTPException(400, "Geçersiz ızgara değeri.")
    sensitivity = float(body.get("sensitivity", 0.55))
    max_poly = int(body.get("maxPoly", 4))
    start_sec = body.get("startSec")
    end_sec = body.get("endSec")
    if start_sec is not None:
        start_sec = float(start_sec)
    if end_sec is not None:
        end_sec = float(end_sec)

    stem_path = folder(song_id) / f"{stem}.flac"
    if not stem_path.exists():
        raise HTTPException(404, "Kanal dosyası bulunamadı.")

    loop = __import__("asyncio").get_running_loop()
    try:
        return await loop.run_in_executor(
            None,
            lambda: engine.transcribe_stem(
                song, stem_path, stem,
                mult=mult, semi=semi, start_sec=start_sec, end_sec=end_sec,
                quantize=quantize, sensitivity=sensitivity, max_poly=max_poly,
            ),
        )
    except AudioError as err:
        raise HTTPException(400, str(err))
    except Exception:
        traceback.print_exc()
        raise HTTPException(500, "Kanal notalara dönüştürülürken beklenmedik bir hata oldu.")


# ---------- Projeler (diskte .syntmix dosyaları) ----------

def _project_path(project_id: str) -> Path:
    if not PROJECT_ID_RE.match(project_id):
        raise HTTPException(400, "Geçersiz proje kimliği.")
    return PROJECTS / f"{project_id}.syntmix"


def _last_project_id():
    marker = PROJECTS / "_last.json"
    try:
        return json.loads(marker.read_text(encoding="utf-8")).get("id")
    except (OSError, ValueError):
        return None


def _set_last_project_id(project_id):
    marker = PROJECTS / "_last.json"
    tmp = marker.with_suffix(".tmp")
    tmp.write_text(json.dumps({"id": project_id}, ensure_ascii=False), encoding="utf-8")
    tmp.replace(marker)


def _project_summary(path: Path):
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    data = raw.get("data") if isinstance(raw, dict) and isinstance(raw.get("data"), dict) else raw
    if not isinstance(data, dict):
        return None
    decks = data.get("decks") or {}
    song_ids = []
    if isinstance(decks, dict):
        for d in decks.values():
            if isinstance(d, dict) and d.get("id") and d["id"] not in song_ids:
                song_ids.append(d["id"])
    with lock:
        song_names = [songs[sid]["name"] for sid in song_ids if sid in songs]
    tracks = data.get("tracks") if isinstance(data.get("tracks"), list) else []
    updated = raw.get("updatedAt") if isinstance(raw, dict) else None
    if not isinstance(updated, (int, float)):
        updated = int(path.stat().st_mtime * 1000)
    return {
        "id": data.get("id") or path.stem,
        "name": data.get("name") or "Adsız proje",
        "updatedAt": updated,
        "bpm": data.get("bpm") or 120,
        "songCount": len(song_ids),
        "songNames": song_names,
        "trackCount": len(tracks),
    }


@app.get("/api/projects")
def api_list_projects():
    PROJECTS.mkdir(parents=True, exist_ok=True)
    items = []
    for path in PROJECTS.glob("*.syntmix"):
        info = _project_summary(path)
        if info:
            items.append(info)
    items.sort(key=lambda x: -(x["updatedAt"] or 0))
    return {"folder": str(PROJECTS), "lastId": _last_project_id(), "projects": items}


@app.get("/api/projects/last")
def api_last_project():
    PROJECTS.mkdir(parents=True, exist_ok=True)
    last_id = _last_project_id()
    if last_id and PROJECT_ID_RE.match(last_id):
        path = PROJECTS / f"{last_id}.syntmix"
        if path.exists():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                pass
    # Son açılan silinmişse en güncel kayıtlı projeyi döndür
    files = sorted(PROJECTS.glob("*.syntmix"), key=lambda p: -p.stat().st_mtime)
    for path in files:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            continue
    return {"data": None}


@app.get("/api/projects/{project_id}")
def api_get_project(project_id: str):
    path = _project_path(project_id)
    if not path.exists():
        raise HTTPException(404, "Proje bulunamadı.")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        raise HTTPException(500, "Proje dosyası bozuk.")


@app.put("/api/projects/{project_id}")
async def api_save_project(project_id: str, request: Request):
    path = _project_path(project_id)
    raw = await request.body()
    if len(raw) > PROJECT_LIMIT:
        raise HTTPException(413, "Proje dosyası çok büyük.")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(400, "Geçersiz proje verisi.")
    if not isinstance(data, dict):
        raise HTTPException(400, "Geçersiz proje verisi.")
    PROJECTS.mkdir(parents=True, exist_ok=True)
    now_ms = int(time.time() * 1000)
    payload = {
        "id": project_id,
        "name": str(data.get("name") or "Adsız proje")[:60],
        "updatedAt": now_ms,
        "data": data,
    }
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)
    _set_last_project_id(project_id)
    return {"id": project_id, "name": payload["name"], "updatedAt": now_ms}


@app.post("/api/projects/{project_id}/select")
def api_select_project(project_id: str):
    _project_path(project_id)
    PROJECTS.mkdir(parents=True, exist_ok=True)
    _set_last_project_id(project_id)
    return {"id": project_id}


@app.delete("/api/projects/{project_id}")
def api_delete_project(project_id: str):
    path = _project_path(project_id)
    path.unlink(missing_ok=True)
    if _last_project_id() == project_id:
        _set_last_project_id(None)
    return {}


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


@app.get("/")
def index():
    return FileResponse(ROOT / "index.html", media_type="text/html; charset=utf-8")


app.mount("/css", StaticFiles(directory=ROOT / "css"), name="css")
app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")


# ---------- Başlatma ----------

def already_running():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=2) as res:
            head = res.read(2000)
            return b'content="synt-mikser"' in head or b'content="synt-studio"' in head
    except OSError:
        return False


def main():
    for out in (sys.stdout, sys.stderr):
        out.reconfigure(errors="replace")
    show = "--open" in sys.argv
    with socket.socket() as probe:
        taken = probe.connect_ex(("127.0.0.1", PORT)) == 0
    if taken:
        if already_running():
            print("Synt Mikser zaten çalışıyor.")
            if show:
                webbrowser.open(URL)
            return
        sys.exit(f"{PORT} numaralı kapıyı başka bir program kullanıyor. Onu kapatıp yeniden dene.")
    problem = engine.check_tools()
    if problem:
        sys.exit(problem)
    logging.getLogger("asyncio").setLevel(logging.CRITICAL)
    load_library()
    threading.Thread(target=worker, daemon=True).start()
    print(f"Synt Mikser çalışıyor: {URL}\nKapatmak için bu pencereyi kapat.", flush=True)
    if show:
        threading.Timer(1, webbrowser.open, [URL]).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
