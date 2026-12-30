# Synt Mikser

Çok kanallı yapay zekâ destekli şarkı mikseri ve yerleşik Web Audio Synthesizer / Piano Roll / Davul stüdyosu. Tamamen bu bilgisayarda yerel olarak çalışır; ses dosyaları dışarı gönderilmez.

## Başlatma

- **Windows:** `baslat.bat` dosyasına çift tıkla. İlk çalıştırmada `.venv` yoksa otomatik kurulur ve tarayıcıda `http://localhost:5179/` açılır.
- **macOS / Linux:** `baslat.command` veya `python server.py --open`.

## Özellikler

- **6 Şarkıya Kadar Mix (A–F) ve 6 Kanallı Ayırma:** Demucs (`htdemucs_6s` / `htdemucs_ft`) ile şarkıları Vokal, Davul, Bas, Gitar, Piyano ve Diğer kanallarına ayırır; Beat This!, Librosa ve Rubber Band ile tempo ve ton eşler.
- **Kompakt ve Sıkıştırılabilir (Collapse) Şarkı Satırları:** Her şarkı satırı tek tıkla sıkıştırılıp birleşik dalga formu ve hızlı kanal düğmeleriyle tek satırda görüntülenebilir.
- **Yerleşik Synthesizer, Piano Roll & Davul Izgarası:** Çok sesli Synth motoru, hazır sesler, Gam Kilidi (şarkı tonunu otomatik izler), Tek Tuş Akor, BPM’e kilitli Arpeggiator ve Sidechain (Pump).
- **Kanalları Notalara Dönüştürme (Audio → MIDI/Notaya):** Ayrılmış vokal, bas, gitar, piyano, davul veya diğer kanalları düzenlenebilir Synt nota bloklarına çevirir.
- **Synth Otomasyonu & Ses Eğrileri:** Synth bloklarında Filtre (Cut), Reverb ve Ses otomasyon eğrileri (hazır yükseliş/iniş rampalarıyla) + şarkı kanallarında ses eğrisi.
- **DJ Filtresi, 3 Bant EQ, Canlı FX Pedleri ve Yer İmleri (Cue):** Her şarkıda LPF/HPF DJ filtresi + Bas/Orta/Tiz EQ + Bas kes; üst panelde basılı tutmalı Tekrar, Drop Yükseliş, Yankı Fırlat, Dub Eko, Plak Durdur ve `1–8` kısayollu Cue noktaları.
- **Proje Kaydetme & Dışa Aktarma:** Diskte kalıcı `.syntmix` proje dosyaları (açılışta son projeyi otomatik yükler) ve yüksek kaliteli WAV / MP3 (320 kbps) dışa aktarma.
- **Tema Seçimi:** Varsayılan fütüristik 3D karanlık tema (**XP Dark**) ve tek tıkla geçilebilen **Klasik** tema.

## Gereksinimler

- Python 3.10
- `rubberband` destekli `ffmpeg` (Windows için gyan.dev "full" sürümü önerilir)
- Hızlı ayırma için CUDA destekli NVIDIA GPU önerilir (CPU ile de çalışır)
