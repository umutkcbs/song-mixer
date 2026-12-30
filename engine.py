"""Ses işleri: dosya okuma, kanallara ayırma, tempo-ton analizi, hız/ton değiştirme ve notaya dönüştürme.

Ses her yerde (2, örnek) biçiminde float32 ve 44,1 kHz'dir.
"""
import shutil
import subprocess
import threading

import numpy as np

SR = 44100
STEMS_4 = ("vocals", "drums", "bass", "other")
STEMS_6 = ("vocals", "drums", "bass", "guitar", "piano", "other")
STEMS = STEMS_4
ALL_STEMS = STEMS_6
PEAK_RATE = 100  # dalga formu çizimi için saniyedeki nokta sayısı
MAX_SECONDS = 20 * 60

PITCH_MIN = 24
PITCH_MAX = 108

# Synt davul indeksleri: 0=Kick, 1=Snare, 2=Hi-hat, 3=Açık hi-hat, 4=Alkış, 5=Tom, 6=Crash, 7=Marakas
SUGGESTED_PRESET = {
    "vocals": "lead",
    "bass": "bass",
    "guitar": "pluck",
    "piano": "epiano",
    "other": "epiano",
    "drums": None,
}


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


def read_stems(folder, stems=STEMS_4):
    import soundfile as sf
    return {name: sf.read(folder / f"{name}.flac", dtype="float32", always_2d=True)[0].T for name in stems}


def read_stem_slice(path, start_sec=None, end_sec=None):
    """Tek bir kanalın istenen saniye aralığını mono float32 (44,1 kHz) olarak okur."""
    import soundfile as sf
    info = sf.info(path)
    total = info.frames
    sr = info.samplerate
    s0 = 0 if start_sec is None else max(0, min(total, int(round(start_sec * sr))))
    s1 = total if end_sec is None else max(s0, min(total, int(round(end_sec * sr))))
    data, _ = sf.read(path, start=s0, stop=s1, dtype="float32", always_2d=True)
    return data.mean(axis=1), sr, s0 / sr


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


def separate(wav, progress, stems_count=4):
    """{kanal: ses} döndürür. `stems_count=6` ise htdemucs_6s (Gitar + Piyano dahil) kullanır."""
    import torch
    from demucs.api import Separator

    dev = device()
    six = int(stems_count) == 6
    names = STEMS_6 if six else STEMS_4
    model_key = "demucs_6s" if six else "demucs"
    model_name = "htdemucs_6s" if six else ("htdemucs_ft" if dev == "cuda" else "htdemucs")
    sep = _model(model_key, lambda: Separator(model_name, device=dev))

    def callback(info):
        done = (info["model_idx_in_bag"] + min(1, info["segment_offset"] / info["audio_length"])) / info["models"]
        progress(done)

    sep.update_parameter(callback=callback)
    try:
        _, out = sep.separate_tensor(torch.from_numpy(wav), SR)
    finally:
        if dev == "cuda":
            torch.cuda.empty_cache()
    return {name: out[name].cpu().numpy().astype(np.float32) for name in names}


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
    """Vuruşların çoğuna oturan sabit tempo: (aralık, başlangıç, oturanların oranı)."""
    usual, length = np.median(np.diff(beats)), np.ptp(beats)
    steps = np.arange(usual * 0.96, usual * 1.04, 0.005 * usual / length)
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
    """Vuruş numarasını saniyeye çeviren kırık çizgi: points = [[vuruş, saniye], ...]. 0. vuruş bir ölçü başıdır."""
    if len(beats) < 8:
        return {"points": [[0, 0.0], [1, 0.5]], "steady": True, "found": False}
    slope, start, share = steady_line(beats)
    steady = share > 0.75
    if steady:
        exact = 60 / max(1, round(60 / slope))
        if abs(exact / slope - 1) * np.ptp(beats) / 2 < 0.012:
            index = np.round((beats - start) / slope)
            good = np.abs(beats - start - slope * index) < 0.03
            slope, start = exact, float(np.median((beats - exact * index)[good]))
        index, times = np.round((beats - start) / slope).astype(int), beats
    else:
        index, times = number_beats(beats)

    phase = 0
    if len(downbeats):
        near = index[np.abs(times[None] - downbeats[:, None]).argmin(1)]
        phase = int(np.bincount(near % 4, minlength=4).argmax())

    if steady:
        zero = phase + 4 * int(np.ceil((-start / slope - phase) / 4 - 0.02))
        first = start + slope * zero
        points = [[0, first], [1, first + slope]]
    else:
        zero = phase
        every = np.arange(index[0], index[-1] + 1)
        smooth = []
        for k in every:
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
    """Izgarayı davulun gerçek vuruş anlarına kaydırır."""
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
    profile = rise[at[:, None] + np.arange(-reach, reach + 1)].mean(0)
    if profile.max() < 4 * np.median(profile) + 1e-3:
        return grid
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


def sec_at(grid, beats):
    """Vuruş -> saniye."""
    k, t = np.array(grid["points"], float).T
    b = np.asarray(beats, float)
    out = np.interp(b, k, t)
    out = np.where(b < k[0], t[0] + (b - k[0]) * (t[1] - t[0]) / (k[1] - k[0]), out)
    return np.where(b > k[-1], t[-1] + (b - k[-1]) * (t[-1] - t[-2]) / (k[-1] - k[-2]), out)


# ---------- Ton, ses yüksekliği, vokal girişi ----------

MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
MAJOR_SCALE = {0, 2, 4, 5, 7, 9, 11}
MINOR_SCALE = {0, 2, 3, 5, 7, 8, 10}


def detect_key(stems):
    """(ton 0=Do, "maj"|"min", güven 0..1, akort farkı sent). Davul tonu bulandırdığı için dışarıda kalır."""
    import librosa
    mono = sum(v for k, v in stems.items() if k != "drums").mean(0)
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
    ahead = np.convolve(active, np.ones(40), "full")[39:39 + n] / 40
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
    """Kanalı, vuruşları `bpm` hızındaki düz ızgaraya oturacak biçimde esnetir ve tonunu kaydırır."""
    k, t = np.array(grid["points"], float).T
    rates = np.diff(t) / (np.diff(k) * mult * 60 / bpm)
    pitch = 1.0 if stem == "drums" else 2 ** (semitones / 12)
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


# ---------- Ayrılmış kanalları notalara dönüştürme ----------

def _quantize_notes(notes, quantize, drum=False):
    """Notayı isteğe bağlı olarak vuruş ızgarasına oturtur ve çakışmaları temizler."""
    if not notes:
        return []
    out = []
    if quantize and quantize > 0:
        for n in notes:
            b = round(n["b"] / quantize) * quantize
            d = quantize if drum else max(quantize, round(n["d"] / quantize) * quantize)
            out.append({"p": int(n["p"]), "b": round(float(b), 4), "d": round(float(d), 4), "v": round(float(n["v"]), 3)})
    else:
        for n in notes:
            out.append({"p": int(n["p"]), "b": round(float(n["b"]), 4), "d": round(float(max(0.06, n["d"])), 4), "v": round(float(n["v"]), 3)})

    out.sort(key=lambda x: (x["b"], x["p"], -x["v"]))

    if drum:
        dedup = []
        min_gap = max(0.08, (quantize or 0.125) * 0.5)
        last_by_p = {}
        for n in out:
            prev = last_by_p.get(n["p"])
            if prev is not None and n["b"] - prev["b"] < min_gap:
                if n["v"] > prev["v"]:
                    prev["v"] = n["v"]
                continue
            dedup.append(n)
            last_by_p[n["p"]] = n
        return dedup

    # Aynı perdede üst üste binen notaları kısalt veya birleştir
    cleaned = []
    active = {}
    for n in out:
        prev = active.get(n["p"])
        if prev is not None:
            if abs(n["b"] - prev["b"]) < 1e-4:
                prev["d"] = max(prev["d"], n["d"])
                prev["v"] = max(prev["v"], n["v"])
                continue
            if prev["b"] + prev["d"] > n["b"]:
                prev["d"] = round(max(0.05, n["b"] - prev["b"]), 4)
        cleaned.append(n)
        active[n["p"]] = n
    return cleaned


def _transcribe_mono(mono, sr, offset_sec, stem, song, *, sensitivity=0.55):
    """Tek sesli kanallar (bas, vokal) için hızlı pYIN + atak tabanlı nota çıkarımı.

    Döndürür: [(onset_sec, offset_sec, midi_pitch, velocity), ...]
    """
    import librosa
    from scipy.ndimage import median_filter

    if stem == "bass":
        target_sr, frame_len, hop = 8000, 2048, 256  # 32 ms adım, bas için yüksek frekans çözünürlüğü
        fmin, fmax = 32.7, 440.0  # C1 .. A4
        min_dur = 0.06
    else:  # vocals
        target_sr, frame_len, hop = 16000, 2048, 512  # 32 ms adım
        fmin, fmax = 73.4, 1174.7  # D2 .. D6
        min_dur = 0.06

    y = librosa.resample(mono, orig_sr=sr, target_sr=target_sr, res_type="soxr_mq")
    rms_all = float(np.sqrt(np.mean(y ** 2)))
    if rms_all < 1e-4:
        return []

    # resolution=0.25 (çeyrek yarım ses) varsayılan 0.1'e göre 5-7 kat hızlıdır, perde doğruluğu korunur.
    f0, voiced_flag, voiced_prob = librosa.pyin(
        y, fmin=fmin, fmax=fmax, sr=target_sr,
        frame_length=frame_len, hop_length=hop,
        resolution=0.25, n_thresholds=40, fill_na=np.nan,
    )
    rms = librosa.feature.rms(y=y, frame_length=frame_len, hop_length=hop)[0]
    n_frames = min(len(f0), len(rms))
    f0, voiced_prob, rms = f0[:n_frames], voiced_prob[:n_frames], rms[:n_frames]

    ref_rms = float(np.percentile(rms[rms > 1e-5], 95)) if np.any(rms > 1e-5) else float(rms.max())
    if ref_rms < 1e-5:
        return []

    sens = float(np.clip(sensitivity, 0.0, 1.0))
    rms_thresh = ref_rms * (0.20 - 0.14 * sens)
    prob_thresh = 0.42 - 0.28 * sens

    cents = float(song.get("cents") or 0.0)
    with np.errstate(divide="ignore", invalid="ignore"):
        midi = 69.0 + 12.0 * np.log2(f0 / 440.0) - cents / 100.0

    active = np.isfinite(midi) & (voiced_prob >= prob_thresh) & (rms >= rms_thresh)
    if not np.any(active):
        return []

    for i in range(1, n_frames - 1):
        if not active[i] and active[i - 1] and active[i + 1]:
            if abs(midi[i - 1] - midi[i + 1]) < 0.7:
                active[i] = True
                midi[i] = 0.5 * (midi[i - 1] + midi[i + 1])

    smooth = midi.copy()
    valid = np.flatnonzero(active)
    if len(valid) >= 5:
        splits = np.where(np.diff(valid) > 1)[0] + 1
        for run in np.split(valid, splits):
            if len(run) >= 5:
                smooth[run] = median_filter(midi[run], size=5, mode="nearest")

    onset_env = librosa.onset.onset_strength(y=y, sr=target_sr, hop_length=hop)
    onset_frames = set(librosa.onset.onset_detect(
        onset_envelope=onset_env, sr=target_sr, hop_length=hop,
        delta=0.22 - 0.12 * sens, wait=max(2, int(round(0.08 * target_sr / hop))),
    ).tolist())

    frame_sec = hop / target_sr
    min_frames = max(2, int(round(min_dur / frame_sec)))
    reartic_min = max(3, int(round(0.09 / frame_sec)))

    raw_notes = []
    cur_start = None
    cur_pitches = []
    cur_rms = []
    pending_jump = 0

    def flush_note(end_idx):
        nonlocal cur_start, cur_pitches, cur_rms, pending_jump
        if cur_start is not None and end_idx - cur_start >= min_frames and cur_pitches:
            pitch = int(round(float(np.median(cur_pitches))))
            peak_r = float(np.percentile(cur_rms, 85))
            vel = float(np.clip(0.25 + 0.75 * (peak_r / max(ref_rms, 1e-6)) ** 0.7, 0.2, 1.0))
            raw_notes.append((offset_sec + cur_start * frame_sec, offset_sec + end_idx * frame_sec, pitch, vel))
        cur_start = None
        cur_pitches = []
        cur_rms = []
        pending_jump = 0

    for i in range(n_frames):
        if not active[i]:
            flush_note(i)
            continue
        m = float(smooth[i])
        if cur_start is None:
            cur_start = i
            cur_pitches = [m]
            cur_rms = [float(rms[i])]
            pending_jump = 0
            continue

        cur_med = float(np.median(cur_pitches[-10:]))
        if abs(m - cur_med) >= 0.65:
            pending_jump += 1
            if pending_jump >= 2:
                split_at = max(cur_start + 1, i - 1)
                flush_note(split_at)
                cur_start = split_at
                cur_pitches = [float(smooth[k]) for k in range(split_at, i + 1) if active[k]]
                cur_rms = [float(rms[k]) for k in range(split_at, i + 1) if active[k]]
                pending_jump = 0
            continue
        pending_jump = 0

        if i in onset_frames and (i - cur_start) >= reartic_min:
            flush_note(i)
            cur_start = i
            cur_pitches = [m]
            cur_rms = [float(rms[i])]
            continue

        cur_pitches.append(m)
        cur_rms.append(float(rms[i]))

    flush_note(n_frames)
    return raw_notes


def _transcribe_poly(mono, sr, offset_sec, song, *, stem="other", sensitivity=0.55, max_poly=4):
    """Çok sesli çalgılar ('guitar', 'piano', 'other') için harmonik bastırmalı CQT çıkarımı.

    Döndürür: [(onset_sec, offset_sec, midi_pitch, velocity), ...]
    """
    import librosa
    from scipy.ndimage import median_filter, uniform_filter1d

    target_sr, hop = 22050, 512
    if stem == "guitar":
        base_midi, n_notes = 40, 48  # E2 .. D#6
    elif stem == "piano":
        base_midi, n_notes = 33, 64  # A1 .. C7
    else:
        base_midi, n_notes = 36, 60  # C2 .. B6
    bins_per_semi = 3

    y = librosa.resample(mono, orig_sr=sr, target_sr=target_sr, res_type="soxr_mq")
    if float(np.sqrt(np.mean(y ** 2))) < 0.003 or float(np.percentile(np.abs(y), 99.5)) < 0.012:
        return []

    y_harm = librosa.effects.harmonic(y, margin=1.5)
    tuning = float(song.get("cents") or 0.0) / 100.0
    C = np.abs(librosa.cqt(
        y_harm, sr=target_sr, hop_length=hop,
        fmin=librosa.midi_to_hz(base_midi),
        n_bins=n_notes * bins_per_semi,
        bins_per_octave=12 * bins_per_semi,
        tuning=tuning,
    )).astype(np.float32)

    C3 = C.reshape(n_notes, bins_per_semi, -1)
    M = np.maximum(C3[:, 1, :], 0.78 * np.maximum(C3[:, 0, :], C3[:, 2, :]))

    bg = median_filter(M, size=(13, 1))
    M = np.maximum(0.0, M - 0.65 * bg)
    M = uniform_filter1d(M, size=3, axis=1)

    nonzero = M[M > 1e-5]
    if nonzero.size == 0:
        return []
    ref = float(np.percentile(nonzero, 98.5))
    if ref < 1e-5:
        return []
    M /= ref

    key_boost = np.ones((n_notes, 1), dtype=np.float32)
    if (song.get("keySure") or 0.0) >= 0.45 and song.get("key") is not None:
        scale = MINOR_SCALE if song.get("mode") == "min" else MAJOR_SCALE
        tonic = int(song["key"]) % 12
        in_key = {(tonic + d) % 12 for d in scale}
        for p in range(n_notes):
            if (base_midi + p) % 12 in in_key:
                key_boost[p, 0] = 1.10

    sens = float(np.clip(sensitivity, 0.0, 1.0))
    start_thresh = 0.42 - 0.24 * sens  # sens=0.55 -> ~0.288 (temiz, gereksiz kalabalık yapmaz)
    keep_thresh = start_thresh * 0.55
    n_poly = int(np.clip(max_poly, 1, 8))

    H_SAL = ((0, 1.0), (12, 0.45), (19, 0.28), (24, 0.20), (28, 0.14))
    H_SUB = ((0, 1.0), (12, 0.82), (19, 0.60), (24, 0.48), (28, 0.35), (31, 0.26), (36, 0.20))

    T = M.shape[1]
    R = M.copy()
    picked = np.zeros_like(M)
    t_idx = np.arange(T)

    for _ in range(n_poly):
        sal = R.copy()
        for off, w in H_SAL[1:]:
            if off < n_notes:
                sal[:-off] += w * np.minimum(R[off:], R[:-off])
        sal *= key_boost
        best_p = np.argmax(sal, axis=0)
        best_amp = R[best_p, t_idx]
        valid = best_amp >= keep_thresh
        if not np.any(valid):
            break
        vt = t_idx[valid]
        vp = best_p[valid]
        va = best_amp[valid]
        picked[vp, vt] = np.maximum(picked[vp, vt], va)

        for off, w in H_SUB:
            tp = vp + off
            mask = tp < n_notes
            if not np.any(mask):
                continue
            p_sub, t_sub, a_sub = tp[mask], vt[mask], va[mask]
            R[p_sub, t_sub] = np.maximum(0.0, R[p_sub, t_sub] - w * a_sub)
            if off == 0:
                # Komşu ±1 yarım sese CQT pencere sızıntısını bastır (tek nota iki komşu perdeye bölünmesin)
                for d in (-1, 1):
                    np_ = p_sub + d
                    m2 = (np_ >= 0) & (np_ < n_notes)
                    R[np_[m2], t_sub[m2]] = np.maximum(0.0, R[np_[m2], t_sub[m2]] - 0.72 * a_sub[m2])

    frame_sec = hop / target_sr
    min_frames = max(3, int(round(0.085 / frame_sec)))
    reartic_min = max(4, int(round(0.11 / frame_sec)))
    flux = np.maximum(0.0, np.diff(M, axis=1, prepend=0.0))

    raw_notes = []
    for p in range(n_notes):
        row = picked[p]
        if row.max() < start_thresh:
            continue
        on = row >= keep_thresh
        for i in range(1, T - 1):
            if not on[i] and on[i - 1] and on[i + 1]:
                on[i] = True

        in_note = False
        s_idx = 0
        peak_a = 0.0
        for i in range(T):
            a = float(row[i])
            if not in_note:
                if a >= start_thresh:
                    in_note = True
                    s_idx = i
                    peak_a = a
            else:
                if not on[i]:
                    if i - s_idx >= min_frames:
                        vel = float(np.clip(0.25 + 0.75 * min(1.0, peak_a) ** 0.75, 0.2, 1.0))
                        raw_notes.append((offset_sec + s_idx * frame_sec, offset_sec + i * frame_sec, base_midi + p, vel))
                    in_note = False
                else:
                    if (i - s_idx) >= reartic_min and flux[p, i] >= start_thresh * 0.85 and a >= start_thresh:
                        vel = float(np.clip(0.25 + 0.75 * min(1.0, peak_a) ** 0.75, 0.2, 1.0))
                        raw_notes.append((offset_sec + s_idx * frame_sec, offset_sec + i * frame_sec, base_midi + p, vel))
                        s_idx = i
                        peak_a = a
                    elif a > peak_a:
                        peak_a = a
        if in_note and T - s_idx >= min_frames:
            vel = float(np.clip(0.25 + 0.75 * min(1.0, peak_a) ** 0.75, 0.2, 1.0))
            raw_notes.append((offset_sec + s_idx * frame_sec, offset_sec + T * frame_sec, base_midi + p, vel))

    return raw_notes


def _transcribe_drums(mono, sr, offset_sec, *, sensitivity=0.55):
    """Davul kanalını tek STFT üzerinde çoklu frekans bantlarında analiz ederek Synt'in 8 davuluna (0..7) ayırır.

    0=Kick, 1=Snare, 2=Hi-hat, 3=Açık hi-hat, 4=Alkış, 5=Tom, 6=Crash, 7=Marakas.
    Döndürür: [(onset_sec, offset_sec, drum_idx, velocity), ...]
    """
    import librosa
    from scipy.signal import find_peaks

    target_sr, n_fft, hop = 22050, 1024, 256  # 11.6 ms adım
    y = librosa.resample(mono, orig_sr=sr, target_sr=target_sr, res_type="soxr_mq")
    if float(np.sqrt(np.mean(y ** 2))) < 0.003 or float(np.percentile(np.abs(y), 99.5)) < 0.012:
        return []

    S = np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop)).astype(np.float32)
    freqs = librosa.fft_frequencies(sr=target_sr, n_fft=n_fft)
    T = S.shape[1]
    frame_sec = hop / target_sr

    def band_energy(lo, hi):
        mask = (freqs >= lo) & (freqs <= hi)
        return np.sqrt(np.mean(S[mask] ** 2, axis=0))

    def band_flux(lo, hi):
        mask = (freqs >= lo) & (freqs <= hi)
        log_b = np.log1p(10.0 * S[mask])
        df = np.maximum(0.0, np.diff(log_b, axis=1, prepend=log_b[:, :1]))
        return df.mean(axis=0)

    e_sub = band_energy(35, 110)       # Kick gövdesi
    e_tom = band_energy(110, 260)      # Tom / Snare alt gövde
    e_snare = band_energy(260, 1000)   # Snare gövde
    e_clap = band_energy(1000, 3500)   # Alkış / Snare tel
    e_cym = band_energy(3500, 6500)    # Crash / Zil gövdesi
    e_hi = band_energy(6500, 10800)    # Hi-hat / Marakas

    # Üç bağımsız atak zarfı: eşzamanlı Kick + Snare + Hi-hat vuruşlarını ayrı ayrı yakalar
    f_low = band_flux(35, 150)
    f_mid = band_flux(500, 3600)
    f_hi = band_flux(6500, 10800)

    sens = float(np.clip(sensitivity, 0.0, 1.0))
    min_dist = max(4, int(round(0.060 / frame_sec)))  # en az 60 ms ara

    def pick_onsets(flux, energy, prom_base, min_e_ratio):
        ref_f = float(np.percentile(flux, 98))
        ref_e = float(np.percentile(energy, 98))
        if ref_f < 1e-5 or ref_e < 1e-5:
            return np.array([], dtype=int), ref_e
        prom = ref_f * prom_base * (1.45 - 0.90 * sens)
        h_min = ref_f * (prom_base * 0.85) * (1.45 - 0.90 * sens)
        peaks, _ = find_peaks(flux, distance=min_dist, prominence=prom, height=h_min)
        e_floor = ref_e * min_e_ratio * (1.35 - 0.75 * sens)
        peaks = peaks[energy[peaks] >= e_floor]
        return peaks, ref_e

    low_p, ref_sub = pick_onsets(f_low, np.maximum(e_sub, e_tom), 0.24, 0.20)
    mid_p, ref_mid = pick_onsets(f_mid, np.maximum(e_clap, e_snare), 0.24, 0.20)
    hi_p, ref_hi = pick_onsets(f_hi, e_hi, 0.22, 0.16)

    def peak_win(arr, idx, before=0, after=3):
        a, b = max(0, idx - before), min(T, idx + after + 1)
        return float(arr[a:b].max()) if b > a else 0.0

    def mean_win(arr, a, b):
        a, b = max(0, a), min(T, b)
        return float(arr[a:b].mean()) if b > a else 0.0

    ref_sub_e = float(np.percentile(e_sub, 98)) + 1e-6
    ref_tom_e = float(np.percentile(e_tom, 98)) + 1e-6
    ref_sn_e = float(np.percentile(e_snare, 98)) + 1e-6
    ref_cl_e = float(np.percentile(e_clap, 98)) + 1e-6
    ref_cym_e = float(np.percentile(e_cym, 98)) + 1e-6
    ref_hi_e = float(np.percentile(e_hi, 98)) + 1e-6

    hits = []
    # 1) Alt bant -> Kick (0) veya Tom (5)
    for idx in low_p:
        v_sub = peak_win(e_sub, idx, 0, 2)
        v_tom = peak_win(e_tom, idx, 0, 2)
        n_sub, n_tom = v_sub / ref_sub_e, v_tom / ref_tom_e
        n_cl = peak_win(e_clap, idx, 0, 2) / ref_cl_e
        # Kick her zaman 35-110 Hz alt bas ağırlıklıdır; Tom alt bassız 110-260 Hz rezonansıdır.
        drum = 5 if (n_tom > n_sub * 1.7 and v_tom > v_sub * 1.4 and n_cl < 0.45) else 0
        vel = float(np.clip(0.32 + 0.68 * min(1.0, max(n_sub, n_tom)) ** 0.65, 0.2, 1.0))
        t = offset_sec + idx * frame_sec
        hits.append((t, t + 0.1, drum, vel))

    # 2) Orta bant (500-3600 Hz) -> Snare (1), Alkış (4) veya Tom (5)
    for idx in mid_p:
        v_sub = peak_win(e_sub, idx, 0, 2)
        v_tom = peak_win(e_tom, idx, 0, 2)
        v_sn = peak_win(e_snare, idx, 0, 2)
        v_cl = peak_win(e_clap, idx, 0, 2)
        n_sub, n_tom = v_sub / ref_sub_e, v_tom / ref_tom_e
        n_sn, n_cl = v_sn / ref_sn_e, v_cl / ref_cl_e
        n_hi = peak_win(e_hi, idx, 0, 2) / ref_hi_e
        # Sadece güçlü Kick'in zayıf tıklamasıysa atla
        if n_sub > 0.65 and n_cl < 0.28 and n_sn < 0.35:
            continue
        if n_tom > max(n_cl, n_sn) * 1.65 and n_hi < 0.22:
            drum = 5  # Tom
        elif n_cl > n_sn * 1.30 and n_tom < 0.45:
            drum = 4  # Alkış
        else:
            drum = 1  # Snare
        vel = float(np.clip(0.30 + 0.70 * min(1.0, max(n_cl, n_sn)) ** 0.65, 0.2, 1.0))
        t = offset_sec + idx * frame_sec
        hits.append((t, t + 0.1, drum, vel))

    # 3) Tiz bant (6500-10800 Hz) -> Hi-hat (2), Açık hi-hat (3), Crash (6), Marakas (7)
    mid_set = mid_p
    for idx in hi_p:
        v_head = peak_win(e_hi, idx, 0, 2)
        v_cym = peak_win(e_cym, idx, 0, 3)
        n_hi, n_cym = v_head / ref_hi_e, v_cym / ref_cym_e
        v_tail = mean_win(e_hi, idx + 5, idx + 11)
        v_long = mean_win(e_cym, idx + 14, idx + 28)
        decay = v_tail / max(v_head, 1e-6)
        long_decay = v_long / max(v_cym, 1e-6)

        near_snare = mid_set.size > 0 and np.min(np.abs(mid_set - idx)) <= 1
        if near_snare and n_hi < 0.35 and long_decay < 0.40:
            continue

        soft_rise = idx + 2 < T and e_hi[idx + 1] > e_hi[idx] * 1.18 and n_hi < 0.45
        if long_decay > 0.52 and n_cym > 0.65 and n_cym > n_hi * 0.9:
            drum = 6  # Crash
        elif decay > 0.46:
            drum = 3  # Açık hi-hat
        elif soft_rise:
            drum = 7  # Marakas
        else:
            drum = 2  # Kapalı hi-hat

        vel = float(np.clip(0.28 + 0.72 * min(1.0, n_hi) ** 0.65, 0.2, 1.0))
        t = offset_sec + idx * frame_sec
        hits.append((t, t + 0.08, drum, vel))

    return hits


def transcribe_stem(song, stem_path, stem, *, mult=1.0, semi=0.0, start_sec=None, end_sec=None,
                    quantize=0.25, sensitivity=0.55, max_poly=4):
    """Ayrılmış bir kanalı Synt notalarına dönüştürür.

    Döndürülen notalarda `b` değeri, şarkının 0. vuruşundan itibaren `mult` ile ölçeklenmiş vuruştur
    (yani çizelgedeki konum = clip.at + n.b).
    """
    if stem not in ALL_STEMS:
        raise AudioError("Geçersiz kanal.")

    duration = float(song.get("duration") or 0.0)
    req_start = 0.0 if start_sec is None else max(0.0, float(start_sec))
    req_end = duration if end_sec is None else min(duration, float(end_sec))
    if req_end <= req_start + 0.05:
        return {"stem": stem, "trackType": "drum" if stem == "drums" else "synth",
                "suggestedPreset": SUGGESTED_PRESET[stem], "notes": []}

    pad = 0.15
    mono, sr, actual_start = read_stem_slice(stem_path, max(0.0, req_start - pad), min(duration, req_end + pad))
    if len(mono) < sr * 0.05:
        return {"stem": stem, "trackType": "drum" if stem == "drums" else "synth",
                "suggestedPreset": SUGGESTED_PRESET[stem], "notes": []}

    drum = stem == "drums"
    if drum:
        raw = _transcribe_drums(mono, sr, actual_start, sensitivity=sensitivity)
    elif stem in ("vocals", "bass"):
        raw = _transcribe_mono(mono, sr, actual_start, stem, song, sensitivity=sensitivity)
    else:
        raw = _transcribe_poly(mono, sr, actual_start, song, stem=stem, sensitivity=sensitivity, max_poly=max_poly)

    grid = song["grid"]
    semi_shift = 0 if drum else int(round(semi))
    notes = []
    for t0, t1, p, v in raw:
        if t1 <= req_start + 0.01 or t0 >= req_end - 0.01:
            continue
        t0_c = max(req_start, t0)
        t1_c = min(req_end, t1)
        b0 = float(beat_at(grid, t0_c)) * float(mult)
        b1 = float(beat_at(grid, t1_c)) * float(mult)
        d = max(0.06, b1 - b0)
        pitch = int(p) if drum else int(np.clip(p + semi_shift, PITCH_MIN, PITCH_MAX))
        notes.append({"p": pitch, "b": b0, "d": d, "v": float(v)})

    notes = _quantize_notes(notes, quantize, drum=drum)
    return {
        "stem": stem,
        "trackType": "drum" if drum else "synth",
        "suggestedPreset": SUGGESTED_PRESET[stem],
        "notes": notes,
    }


def check_tools():
    """Eksik araç varsa kullanıcıya gösterilecek cümle, her şey tamamsa None."""
    try:
        filters = ffmpeg("-filters").stdout
    except AudioError as err:
        return str(err)
    return None if b"rubberband" in filters else "Kurulu ffmpeg hız değiştirmeyi (rubberband) desteklemiyor. gyan.dev'deki “full” sürümünü kur."
