"""Ses işleri: dosya okuma, kanallara ayırma, tempo-ton analizi, hız ve ton değiştirme.

Ses her yerde (2, örnek) biçiminde float32 ve 44,1 kHz'dir.
"""
import shutil
import subprocess
import threading

import numpy as np

SR = 44100
STEMS = ("vocals", "drums", "bass", "other")
PEAK_RATE = 100  # dalga formu çizimi için saniyedeki nokta sayısı
MAX_SECONDS = 20 * 60


class AudioError(Exception):
    """Kullanıcıya olduğu gibi gösterilebilen hata."""


# ---------- Dosya okuma ve yazma ----------

def ffmpeg(*args, **kwargs):
    exe = shutil.which("ffmpeg")
    if not exe:
        raise AudioError("ffmpeg bulunamadı. Kurup yeniden dene.")
    return subprocess.run([exe, "-hide_banner", "-nostdin", "-v", "error", *map(str, args)],
                          capture_output=True, **kwargs)


def decode(path):
    res = ffmpeg("-protocol_whitelist", "file", "-i", path, "-map", "0:a:0", "-t", MAX_SECONDS + 1,
                 "-ac", 2, "-ar", SR, "-f", "f32le", "pipe:1")
    wav = np.frombuffer(res.stdout, np.float32).reshape(-1, 2).T
    if res.returncode or wav.shape[1] < SR * 5:
        raise AudioError("Bu dosyadan ses okunamadı ya da şarkı 5 saniyeden kısa.")
    if wav.shape[1] > SR * MAX_SECONDS:
        raise AudioError("Şarkı 20 dakikadan uzun.")
    return wav.copy()


def read_stems(folder):
    import soundfile as sf
    return {name: sf.read(folder / f"{name}.flac", dtype="float32", always_2d=True)[0].T for name in STEMS}


def write(path, wav):
    """Yarım kalan dosya görünmesin diye önce geçici ada yazar."""
    import soundfile as sf
    tmp = path.with_suffix(".tmp")
    sf.write(tmp, wav.T, SR, format="FLAC", subtype="PCM_24")
    tmp.replace(path)


# ---------- Kanallara ayırma ----------

_models = {}
_model_lock = threading.Lock()


def device():
    import torch
    return "cuda" if torch.cuda.is_available() else "cpu"


def _model(name, make):
    with _model_lock:
        if name not in _models:
            _models[name] = make()
        return _models[name]


def separate(wav, progress):
    """{kanal: ses} döndürür. `progress(0..1)` düzenli çağrılır; hata fırlatırsa ayırma durur."""
    import torch
    from demucs.api import Separator

    dev = device()
    # "_ft" her kanal için ayrı model çalıştırır: daha temiz ama 4 kat uzun, işlemcide beklenmez.
    sep = _model("demucs", lambda: Separator("htdemucs_ft" if dev == "cuda" else "htdemucs", device=dev))

    def callback(info):
        done = (info["model_idx_in_bag"] + min(1, info["segment_offset"] / info["audio_length"])) / info["models"]
        progress(done)

    sep.update_parameter(callback=callback)
    try:
        _, out = sep.separate_tensor(torch.from_numpy(wav), SR)
    finally:
        if dev == "cuda":
            torch.cuda.empty_cache()
    return {name: out[name].cpu().numpy().astype(np.float32) for name in STEMS}


# ---------- Tempo ----------

def detect_beats(wav):
    from beat_this.inference import Audio2Beats
    tracker = _model("beats", lambda: Audio2Beats(device=device()))
    beats, downbeats = tracker(wav.mean(0), SR)
    return np.asarray(beats, float), np.asarray(downbeats, float)


def number_beats(beats):
    """Her vuruşa sıra numarası verir. Davulun sustuğu yerlerdeki eksik vuruşlar sayılır, fazlalıklar atılır."""
    gaps = np.diff(beats)
    usual = np.median(gaps)
    times, index = [beats[0]], [0]
    for i in range(1, len(beats)):
        local = np.median(gaps[max(0, i - 9):i + 8])
        # Sakin bölümde vuruşlar yarı (ya da iki kat) hızda algılanabilir: tempo değişmedi, sayım değişti.
        if local > usual * 1.5:
            local /= round(local / usual)
        elif local < usual / 1.5:
            local *= round(usual / local)
        step = (beats[i] - times[-1]) / local
        if step < 0.6:
            continue
        times.append(beats[i])
        index.append(index[-1] + max(1, round(step)))
    return np.array(index), np.array(times)


def _line(x, y, weights=None):
    return np.polyfit(x, y, 1, w=weights)  # (eğim, başlangıç)


def steady_line(beats):
    """Vuruşların çoğuna oturan sabit tempo: (aralık, başlangıç, oturanların oranı).

    Vuruşları saymaz, bu yüzden davulsuz girişler ve yarım hızda algılanan bölümler sonucu bozmaz.
    """
    usual, length = np.median(np.diff(beats)), np.ptp(beats)
    steps = np.arange(usual * 0.96, usual * 1.04, 0.005 * usual / length)  # şarkı sonunda 5 ms'lik adımlar
    fit = np.concatenate([np.exp(2j * np.pi * beats / part[:, None]).mean(1) for part in np.array_split(steps, len(steps) // 500 + 1)])
    best = np.abs(fit).argmax()
    slope, start = steps[best], np.angle(fit[best]) / (2 * np.pi) * steps[best]
    for _ in range(3):
        index = np.round((beats - start) / slope)
        good = np.abs(beats - start - slope * index) < 0.03
        if good.sum() < 8:
            return slope, start, 0.0
        slope, start = _line(index[good], beats[good])
    return slope, start, float(good.mean())


def build_grid(beats, downbeats):
    """Vuruş numarasını saniyeye çeviren kırık çizgi: points = [[vuruş, saniye], ...]. 0. vuruş bir ölçü başıdır.

    Sabit tempolu şarkıda iki nokta yeter. Canlı çalınmış, temposu oynayan şarkıda her vuruş ayrı noktadır.
    """
    if len(beats) < 8:
        return {"points": [[0, 0.0], [1, 0.5]], "steady": True, "found": False}
    slope, start, share = steady_line(beats)
    steady = share > 0.75
    if steady:
        # Algılama 20 ms adımlı olduğundan 100 BPM 99,99 çıkabilir. Şarkı boyunca 12 ms'den az oynatıyorsa tam sayıya yuvarla.
        exact = 60 / max(1, round(60 / slope))
        if abs(exact / slope - 1) * np.ptp(beats) / 2 < 0.012:
            index = np.round((beats - start) / slope)
            good = np.abs(beats - start - slope * index) < 0.03
            slope, start = exact, float(np.median((beats - exact * index)[good]))
        index, times = np.round((beats - start) / slope).astype(int), beats
    else:
        index, times = number_beats(beats)

    # Ölçü başı: algılanan ölçü başlarının en çok denk geldiği vuruş.
    phase = 0
    if len(downbeats):
        near = index[np.abs(times[None] - downbeats[:, None]).argmin(1)]
        phase = int(np.bincount(near % 4, minlength=4).argmax())

    if steady:
        zero = phase + 4 * int(np.ceil((-start / slope - phase) / 4 - 0.02))  # şarkıdaki ilk ölçü başı
        first = start + slope * zero
        points = [[0, first], [1, first + slope]]
    else:
        zero = phase
        every = np.arange(index[0], index[-1] + 1)
        smooth = []
        for k in every:  # algılama titremesini yerel doğruyla yumuşat
            w = np.clip(1 - (np.abs(index - k) / 5) ** 3, 0, None) ** 1.5
            if (w > 0).sum() < 4:
                smooth.append(np.interp(k, index, times))
            else:
                a, b = _line(index[w > 0], times[w > 0], w[w > 0])
                smooth.append(b + a * k)
        smooth = np.maximum.accumulate(np.array(smooth) + np.arange(len(smooth)) * 1e-6)
        points = [[int(k - zero), float(t)] for k, t in zip(every, smooth)]
    return {"points": [[k, round(float(t), 6)] for k, t in points], "steady": steady, "found": True}


def snap_to_drums(grid, drums):
    """Izgarayı davulun gerçek vuruş anlarına kaydırır: algılayıcının 20 ms'lik adımı iki davulu üst üste bindirince duyulur."""
    hop, reach = 88, 25  # 2 ms adım, ±50 ms arama
    n = drums.shape[1] // hop
    power = (drums[:, :n * hop].reshape(2, n, hop) ** 2).mean((0, 2))
    if power.max() < 1e-5:
        return grid
    rise = np.maximum(0, np.diff(np.log(power + power.max() * 1e-4), prepend=0))
    first, last = np.ceil(beat_at(grid, 0.1)), np.floor(beat_at(grid, n * hop / SR - 0.1))
    k, t = np.array(grid["points"], float).T
    beats = np.arange(first, last + 1)
    if len(k) == 2:
        times = t[0] + (beats - k[0]) * (t[1] - t[0])
    else:
        times = np.interp(beats[(beats >= k[0]) & (beats <= k[-1])], k, t)
    at = np.round(times * SR / hop).astype(int)
    at = at[(at >= reach) & (at < n - reach)]
    if len(at) < 16:
        return grid
    profile = rise[at[:, None] + np.arange(-reach, reach + 1)].mean(0)  # bütün vuruşların ortalama yükselişi
    if profile.max() < 4 * np.median(profile) + 1e-3:
        return grid  # davul vuruşlarla örtüşmüyor: elimizdeki daha güvenilir
    shift = (int(profile.argmax()) - reach) * hop / SR
    return {**grid, "points": [[a, round(b + shift, 6)] for a, b in grid["points"]]}


def grid_bpm(grid):
    k, t = np.array(grid["points"], float).T
    return float(60 / np.median(np.diff(t) / np.diff(k)))


def beat_at(grid, seconds):
    """Saniye -> vuruş. Uçların dışında ilk ve son aralığın temposuyla devam eder."""
    k, t = np.array(grid["points"], float).T
    s = np.asarray(seconds, float)
    out = np.interp(s, t, k)
    out = np.where(s < t[0], k[0] + (s - t[0]) * (k[1] - k[0]) / (t[1] - t[0]), out)
    return np.where(s > t[-1], k[-1] + (s - t[-1]) * (k[-1] - k[-2]) / (t[-1] - t[-2]), out)


# ---------- Ton, ses yüksekliği, vokal girişi ----------

MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def detect_key(stems):
    """(ton 0=Do, "maj"|"min", güven 0..1, akort farkı sent). Davul tonu bulandırdığı için dışarıda kalır."""
    import librosa
    mono = (stems["bass"] + stems["other"] + stems["vocals"]).mean(0)
    y = librosa.resample(mono, orig_sr=SR, target_sr=22050, res_type="soxr_mq")
    if np.sqrt(np.mean(y ** 2)) < 1e-4:
        return 0, "maj", 0.0, 0
    tuning = float(librosa.estimate_tuning(y=y, sr=22050))
    chroma = librosa.feature.chroma_cqt(y=y, sr=22050, hop_length=2048, tuning=tuning).mean(1)
    scores = sorted(((np.corrcoef(np.roll(p, k), chroma)[0, 1], k, mode)
                     for mode, p in (("maj", MAJOR), ("min", MINOR)) for k in range(12)), reverse=True)
    sure = float(np.clip((scores[0][0] - scores[1][0]) / 0.1, 0, 1))
    return scores[0][1], scores[0][2], sure, round(tuning * 100)


def loudness(wav):
    import pyloudnorm
    value = pyloudnorm.Meter(SR).integrated_loudness(wav.T.astype(np.float64))
    return float(value) if np.isfinite(value) else -70.0


def vocal_start(vocals, full):
    """Vokalin ilk kez sürekli duyulduğu saniye; şarkıda vokal yoksa None."""
    size = SR // 20
    n = vocals.shape[1] // size
    rms = np.sqrt((vocals[:, :n * size].reshape(2, n, size) ** 2).mean((0, 2)))
    loud, song = np.percentile(rms, 95), np.sqrt(np.mean(full ** 2))
    if loud < max(1e-3, song * 0.12):
        return None
    active = rms > loud * 0.2
    ahead = np.convolve(active, np.ones(40), "full")[39:39 + n] / 40  # sonraki 2 saniyenin doluluğu
    hits = np.flatnonzero(active & (ahead > 0.5))
    return float(hits[0] * size / SR) if len(hits) else None


def peaks(wav):
    size = SR // PEAK_RATE
    n = int(np.ceil(wav.shape[1] / size))
    padded = np.zeros((2, n * size), np.float32)
    padded[:, :wav.shape[1]] = np.abs(wav)
    return np.minimum(255, padded.reshape(2, n, size).max((0, 2)) * 255).astype(np.uint8)


# ---------- Hız ve ton değiştirme ----------

def reshape(source, dest, grid, stem, bpm, mult, semitones):
    """Kanalı, vuruşları `bpm` hızındaki düz ızgaraya oturacak biçimde esnetir ve tonunu kaydırır.

    Temposu oynayan şarkıda hız her vuruşta yeniden ayarlanır. Ölçülen kayma birkaç milisaniyedir ve birikmez.
    """
    k, t = np.array(grid["points"], float).T
    rates = np.diff(t) / (np.diff(k) * mult * 60 / bpm)
    pitch = 1.0 if stem == "drums" else 2 ** (semitones / 12)  # davulun tonu yok, kaydırmak yalnızca bozar
    chain = [f"rubberband=tempo={rates[0]:.8f}:pitch={pitch:.8f}:pitchq=quality:channels=together"
             f":transients={'crisp' if stem == 'drums' else 'mixed'}"
             f":formant={'preserved' if stem == 'vocals' else 'shifted'}"]
    tmp, plan = dest.with_suffix(".tmp"), dest.with_suffix(".txt")
    if len(rates) > 1:
        plan.write_text("".join(f"{max(0, at):.6f} rubberband tempo {rate:.8f};\n" for at, rate in zip(t[1:-1], rates[1:])))
        chain = ["asetnsamples=256:p=0", f"asendcmd=f={plan.name}", *chain]
    try:
        res = ffmpeg("-i", source, "-af", ",".join(chain), "-c:a", "flac", "-compression_level", 2,
                     "-sample_fmt", "s32", "-f", "flac", "-y", tmp, cwd=dest.parent)
        if res.returncode:
            raise AudioError("Ses yeni hıza getirilemedi: " + res.stderr.decode("utf-8", "replace")[-200:])
        tmp.replace(dest)
    finally:
        plan.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)


def check_tools():
    """Eksik araç varsa kullanıcıya gösterilecek cümle, her şey tamamsa None."""
    try:
        filters = ffmpeg("-filters").stdout
    except AudioError as err:
        return str(err)
    return None if b"rubberband" in filters else "Kurulu ffmpeg hız değiştirmeyi (rubberband) desteklemiyor. gyan.dev'deki “full” sürümünü kur."
