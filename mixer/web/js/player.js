// Çalma, ses yükleme ve dışa aktarma. Canlı çalma ile dosya üretimi aynı `startVoice` kodunu kullanır.
import { EDGE, STEMS, curveAt, envelope, extent, fileSec, playBpm, segmentsOf } from './model.js';
import { state, on, emit, readyDecks, api } from './store.js';

const RATE = 44100;
export const player = { playing: false, waiting: false, pos: 0, loading: 0, needed: 0 };

let ctx, master, analyser;
function audio() {
  if (ctx) return ctx;
  ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
  master = ctx.createGain();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  master.connect(analyser).connect(ctx.destination);
  return ctx;
}

/* ---------- Ses dosyaları ---------- */

const buffers = new Map(); // adres -> { buffer, error }
function urlOf({ deck, song }, stem) {
  const q = new URLSearchParams({ bpm: playBpm(deck, state.mix.tempo).toFixed(5), v: song.rev });
  const semi = deck.semi + deck.cents / 100;
  if (stem !== 'drums' && semi) q.set('semi', semi.toFixed(2));
  return `/api/songs/${song.id}/audio/${stem}?${q}`;
}
const bufferOf = (url) => buffers.get(url)?.buffer;

function load() {
  const current = new Set(), wanted = [];
  for (const x of readyDecks()) for (const [stem] of STEMS) {
    const url = urlOf(x, stem);
    current.add(url);
    if (x.deck.stems[stem].on) wanted.push(url);
  }
  for (const [url, entry] of buffers) if (!current.has(url)) { entry.abort.abort(); buffers.delete(url); }
  for (const url of wanted) if (!buffers.has(url)) fetchBuffer(url);
  count(wanted);
}
function count(wanted) {
  player.needed = wanted.length;
  player.loading = wanted.filter((u) => !bufferOf(u) && !buffers.get(u)?.error).length;
  emit('loading');
}
// Tarayıcı sunucuya 6 bağlantı açar; hepsini ses doldurursa diğer istekler dakikalarca bekler.
let slots = 4;
const line = [];
async function fetchBuffer(url) {
  const entry = { abort: new AbortController() };
  buffers.set(url, entry);
  if (slots > 0) slots--; else await new Promise((go) => line.push(go));
  try {
    entry.abort.signal.throwIfAborted();
    const res = await api(url.slice(5), { signal: entry.abort.signal });
    const buffer = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await res.arrayBuffer());
    entry.buffer = buffer;
  } catch (err) {
    if (entry.abort.signal.aborted) return;
    entry.error = true;
    emit('toast', err.message);
  } finally {
    if (line.length) line.shift()(); else slots++;
  }
  if (buffers.get(url) === entry) sync();
}

/* ---------- Sesler ---------- */

const voices = new Map(); // "a/vocals" -> { url, place, curve, song, level, recurve, stop }

const whole = (sec) => Math.round(sec * RATE) / RATE;
/** Ses eğrisini `from` vuruşundan sonrası için sıraya koyar. O andaki değeri çağıran verir. */
function automate(gain, seg, points, from, at) {
  for (let i = 0; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1], end = seg.at + q.b, start = Math.max(seg.at + p.b, from);
    if (end <= from) continue;
    if (start >= seg.end) break;
    const begin = p.kind === 'step' ? Math.max(start, end - EDGE) : start; // keskin geçiş de çıt demesin
    gain.setValueAtTime(curveAt(points, begin - seg.at), at(begin));
    const steps = p.kind === 'smooth' ? 24 : 1;
    for (let k = 1; k <= steps; k++) {
      const b = begin + ((end - begin) * k) / steps;
      gain.linearRampToValueAtTime(k === steps ? q.v : curveAt(points, b - seg.at), at(b));
    }
  }
}
/** Bir kanalın bütün parçalarını sıraya koyar; `beat` anı `time` saniyesine denk gelir. */
function startVoice(out, x, stem, buffer, time, beat, tempo) {
  const c = out.context, spb = 60 / tempo, at = (b) => time + (b - beat) * spb;
  const level = c.createGain(), parts = [];
  level.gain.value = levelOf(x.deck, stem);
  level.connect(out);
  for (const [n, seg] of segmentsOf(x.song, x.deck).entries()) {
    const lead = seg.fadeIn ? 0 : EDGE; // keskin girişte yumuşatma parçadan hemen önce biter
    const from = Math.max(beat, seg.start - lead, seg.at + extent(x.song, x.deck)[0]);
    if (from >= seg.end - 1e-6) continue;
    const src = c.createBufferSource(), env = c.createGain(), vol = c.createGain(), points = seg.curves?.[stem] ?? [];
    src.buffer = buffer;
    src.connect(env).connect(vol).connect(level);
    // Tam örneğe yuvarlanır: yarım örnekten başlayan sesi tarayıcı ara değerle okur, tizler söner.
    src.start(whole(at(from)), whole(Math.max(0, fileSec(x.song, x.deck, seg.at, tempo, from))), (seg.end - from) * spb);
    env.gain.setValueAtTime(envelope(seg, from), at(from));
    for (const [a, b] of [[seg.start - lead, seg.start + seg.fadeIn], [seg.end - (seg.fadeOut || EDGE), seg.end]]) {
      if (b <= from) continue;
      const s = Math.max(a, from), steps = b - s > 0.1 ? 32 : 6;
      env.gain.setValueAtTime(envelope(seg, s), at(s));
      for (let i = 1; i <= steps; i++) { const k = s + ((b - s) * i) / steps; env.gain.linearRampToValueAtTime(envelope(seg, k), at(k)); }
    }
    if (points.length) { vol.gain.setValueAtTime(curveAt(points, from - seg.at), at(from)); automate(vol.gain, seg, points, from, at); }
    parts.push({ src, vol, points, n, from });
  }
  /** Eğri çalarken değişti: ses kesilmeden yeni eğriye geçer. */
  function recurve(time2, beat2) {
    const at2 = (b) => time2 + (b - beat2) * spb, segs = segmentsOf(x.song, x.deck);
    for (const part of parts) {
      const seg = segs[part.n], next = seg.curves?.[stem] ?? [], start = Math.max(beat2, part.from), settled = start + 0.02 / spb, { gain } = part.vol;
      if (start >= seg.end) continue;
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(at2(start)); else gain.cancelScheduledValues(at2(start));
      gain.setValueAtTime(curveAt(part.points, start - seg.at), at2(start));
      gain.linearRampToValueAtTime(curveAt(next, settled - seg.at), at2(settled));
      automate(gain, seg, next, settled, at2);
      part.points = next;
    }
  }
  return { level, recurve, stop() {
    level.gain.setTargetAtTime(0, c.currentTime, 0.004);
    for (const { src } of parts) try { src.stop(c.currentTime + 0.03); } catch { /* zaten bitmiş */ }
  } };
}
const levelOf = (deck, stem) => (deck.stems[stem].on ? deck.stems[stem].gain * deck.gain : 0);

const placeOf = ({ deck, song }) => JSON.stringify([deck.id, song.rev, deck.mult, state.mix.tempo, segmentsOf(song, deck).map(({ curves, ...seg }) => seg)]);
const curveOf = ({ deck, song }, stem) => JSON.stringify(segmentsOf(song, deck).map((seg) => seg.curves?.[stem] ?? []));

/** Sesleri mix ile uyumlu hale getirir: değişmeyen çalmaya devam eder, yeri değişen yeniden başlar. */
function sync() {
  load();
  if (ctx) master.gain.setTargetAtTime(state.mix.master, ctx.currentTime, 0.01);
  if (player.waiting && !player.loading) { player.waiting = false; begin(); return; }
  if (!player.playing || player.waiting) return;
  if (state.mix.tempo !== anchor.tempo) { hold(); return; }
  const seen = new Set();
  const time = ctx.currentTime + 0.03, beat = beatNow(time);
  for (const x of readyDecks()) for (const [stem] of STEMS) {
    const key = `${x.d}/${stem}`, url = urlOf(x, stem), place = placeOf(x), curve = curveOf(x, stem), old = voices.get(key);
    seen.add(key);
    const buffer = bufferOf(url);
    // Yeni tonu ya da hızı hazırlanırken eskisi sürer, şarkı susmaz.
    if (old && (old.url === url ? old.place === place : !buffer && old.song === x.deck.id)) {
      old.level.gain.setTargetAtTime(levelOf(x.deck, stem), ctx.currentTime, 0.01);
      if (old.url === url && old.curve !== curve) { old.recurve(time, beat); old.curve = curve; }
      continue;
    }
    old?.stop();
    voices.delete(key);
    if (!buffer) continue;
    voices.set(key, { ...startVoice(master, x, stem, buffer, time, beat, state.mix.tempo), url, place, curve, song: x.deck.id });
  }
  for (const [key, v] of voices) if (!seen.has(key)) { v.stop(); voices.delete(key); }
}

/* ---------- Taşıma ---------- */

let anchor = { time: 0, beat: 0, tempo: 120 };
const beatNow = (time) => anchor.beat + ((time - anchor.time) * anchor.tempo) / 60;
export const mixEnd = () => Math.max(0, ...readyDecks().flatMap((x) => segmentsOf(x.song, x.deck).map((s) => s.end)));
export function heardBeat() {
  if (!player.playing || player.waiting) return player.pos;
  const late = ctx.outputLatency || ctx.baseLatency || 0;
  return Math.max(anchor.beat, beatNow(ctx.currentTime - late));
}
function begin() {
  anchor = { time: ctx.currentTime + 0.06, beat: player.pos, tempo: state.mix.tempo };
  sync();
  emit('transport');
}
function silence() { for (const v of voices.values()) v.stop(); voices.clear(); }
/** Tempo değişti: yeni sesler hazır olana kadar aynı yerde bekle. */
function hold() {
  player.pos = heardBeat();
  silence();
  player.waiting = true;
  emit('transport');
  sync();
}
export async function play() {
  if (player.playing || !mixEnd()) return;
  await audio().resume();
  if (player.pos >= mixEnd() - 0.1) player.pos = 0;
  player.playing = player.waiting = true;
  for (const [url, e] of buffers) if (e.error) buffers.delete(url); // yüklenemeyeni yeniden dene
  sync();
  emit('transport');
}
export function pause() {
  if (!player.playing) return;
  player.pos = heardBeat();
  player.playing = player.waiting = false;
  silence();
  emit('transport');
}
export const toggle = () => (player.playing ? pause() : play());
export function seek(beat) {
  player.pos = Math.max(0, beat);
  if (player.playing && !player.waiting) { silence(); begin(); }
  emit('transport');
}
/** Ekran döngüsü çağırır: mix bittiyse durur. */
export function checkEnd() { if (player.playing && !player.waiting && heardBeat() >= mixEnd()) { pause(); player.pos = 0; emit('transport'); } }

const wave = new Float32Array(2048);
export function level() {
  if (!analyser || !player.playing) return 0;
  analyser.getFloatTimeDomainData(wave);
  let peak = 0;
  for (const v of wave) peak = Math.max(peak, Math.abs(v));
  return peak;
}

let timer;
on('change songs', () => {
  clearTimeout(timer);
  timer = setTimeout(sync, 250); // art arda basışlarda her ara değeri üretme
});
/** Yalnızca ses düzeyi değiştiyse beklemeden uygula. */
export function applyLevels() {
  if (!ctx) return;
  master.gain.setTargetAtTime(state.mix.master, ctx.currentTime, 0.01);
  for (const x of readyDecks()) for (const [stem] of STEMS) voices.get(`${x.d}/${stem}`)?.level.gain.setTargetAtTime(levelOf(x.deck, stem), ctx.currentTime, 0.01);
}

/* ---------- Dışa aktarma ---------- */

export async function renderMix() {
  const list = readyDecks().filter((x) => x.deck.clips.length && STEMS.some(([s]) => levelOf(x.deck, s) > 0));
  if (!list.length) throw new Error('Kaydedilecek ses yok: bütün kanallar kapalı ya da parçalar silinmiş.');
  const clips = list.flatMap((x) => segmentsOf(x.song, x.deck)), tempo = state.mix.tempo;
  const from = Math.min(...clips.map((c) => c.start)), to = Math.max(...clips.map((c) => c.end));
  const c = new OfflineAudioContext(2, Math.ceil((((to - from) * 60) / tempo) * RATE), RATE);
  const out = c.createGain();
  out.gain.value = state.mix.master;
  out.connect(c.destination);
  for (const x of list) for (const [stem] of STEMS) {
    if (!levelOf(x.deck, stem)) continue;
    const buffer = bufferOf(urlOf(x, stem));
    if (!buffer) throw new Error('Ses hâlâ hazırlanıyor. Birkaç saniye sonra yeniden dene.');
    startVoice(out, x, stem, buffer, 0, from, tempo);
  }
  return encodeWav(await c.startRendering());
}

/** 16 bit WAV. Tepe 0 dB'yi aşıyorsa tamamı kısılır; `cut` kaç dB kısıldığıdır. */
function encodeWav(audioBuffer) {
  const l = audioBuffer.getChannelData(0), r = audioBuffer.getChannelData(1);
  let peak = 0;
  for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  const scale = peak > 0.98 ? 0.98 / peak : 1;
  const view = new DataView(new ArrayBuffer(44 + l.length * 4));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + l.length * 4, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, l.length * 4, true);
  for (let i = 0, at = 44; i < l.length; i++, at += 4) {
    view.setInt16(at, Math.round(l[i] * scale * 32767), true);
    view.setInt16(at + 2, Math.round(r[i] * scale * 32767), true);
  }
  return { blob: new Blob([view], { type: 'audio/wav' }), cut: scale < 1 ? -20 * Math.log10(scale) : 0 };
}
export async function toMp3(blob) {
  return (await api('mp3', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } })).blob();
}
