// Mix verisi ve saf hesaplar: ızgara, ton, otomatik eşleme, kesit ve geçiş eğrileri.
// Zaman çizelgesinde birim "vuruş"tur; 1 ölçü = 4 vuruş. Şarkının kendi zamanı saniyedir.

export const BAR = 4;
export const MAIN = ['a', 'b']; // iki şarkı
export const EXTRA = ['c', 'd', 'e', 'f', 'g', 'h']; // şarkılardan ayrılan parçaların satırları; `from`: hangi şarkıdan
export const DECKS = [...MAIN, ...EXTRA];
export const STEMS = [['vocals', 'Vokal'], ['drums', 'Davul'], ['bass', 'Bas'], ['other', 'Diğer']];
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- Şarkı ızgarası: vuruş <-> saniye ---------- */

function follow(points, from, to, x) {
  let lo = 0, hi = points.length - 1; // uçların dışında ilk ve son aralığın eğimi sürer
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][from] <= x) lo = mid; else hi = mid; }
  const p = points[lo], q = points[hi];
  return p[to] + ((x - p[from]) * (q[to] - p[to])) / (q[from] - p[from]);
}
export const beatAt = (song, sec) => follow(song.grid.points, 1, 0, sec);
export const secAt = (song, beat) => follow(song.grid.points, 0, 1, beat);
export function bpmOf(song) {
  const p = song.grid.points;
  const steps = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0])).sort((x, y) => x - y);
  const mid = steps.length >> 1;
  return 60 / (steps.length % 2 ? steps[mid] : (steps[mid - 1] + steps[mid]) / 2);
}

/* ---------- Ton ---------- */

export const NOTES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
export const keyName = (key, mode, shift = 0) => `${NOTES[(((key + shift) % 12) + 12) % 12]} ${mode === 'min' ? 'minör' : 'majör'}`;
/** `from` şarkısını `to` ile aynı ya da ilgili (La minör = Do majör) tona getiren en küçük yarım ses sayısı. */
export function keyShift(from, to) {
  const scale = (s) => (s.mode === 'min' ? s.key + 3 : s.key);
  return ((scale(to) - scale(from) + 30) % 12) - 6;
}

/* ---------- Şarkı ve parçaları ---------- */

export const uid = () => Math.random().toString(36).slice(2, 10);
/** Şarkının bir parçası. `at`: şarkının 0. vuruşunun çizelgedeki yeri; `in`/`out`: şarkı içindeki sınırlar, null ise şarkının ucu. */
export const newClip = (at = 0) => ({ id: uid(), at, in: null, out: null, fadeIn: 0, fadeOut: 0 });
export function newDeck(id) {
  return { id, fresh: true, mult: 1, semi: 0, cents: 0, gain: 1, clips: [newClip()],
    stems: Object.fromEntries(STEMS.map(([s]) => [s, { on: true, gain: 1 }])) };
}
/** Parçalardan önceki sürümde kaydedilmiş mix'i yeni biçime çevirir. */
export function upgradeDeck(deck) {
  if (!deck || deck.clips) return deck;
  const { at, in: from, out, fadeIn, fadeOut, ...rest } = deck;
  return { ...rest, clips: [{ ...newClip(at), in: from, out, fadeIn, fadeOut }] };
}
/** Şarkının tamamı, şarkının 0. vuruşuna göre: [baş, son]. */
export const extent = (song, deck) => [beatAt(song, 0) * deck.mult, beatAt(song, song.duration) * deck.mult];
/** Parçanın zaman çizelgesindeki yeri. */
export function clipOf(song, deck, clip) {
  const [first, last] = extent(song, deck);
  return { start: Math.max(0, clip.at + (clip.in ?? first)), end: clip.at + (clip.out ?? last) };
}
/** Görünen parçalar, soldan sağa: [{ clip, start, end }]. */
export const spansOf = (song, deck) => deck.clips.map((clip) => ({ clip, ...clipOf(song, deck, clip) }))
  .filter((s) => s.end - s.start > 1e-6).sort((x, y) => x.start - y.start);
export const isEdited = (deck) => deck.clips.length !== 1 || deck.clips[0].in != null || deck.clips[0].out != null || !!deck.clips[0].curves;

/* ---------- Ses eğrisi: clip.curves = { vocals: [{ b, v, kind }], ... } ---------- */

/** Eğrinin tavanı. `b`: şarkının içindeki yer (clip.at'ten vuruş), `v`: 1 = %100, `kind`: sonraki noktaya geçiş (smooth | line | step). */
export const CURVE_MAX = 1.5;
export function curveAt(points, b) {
  if (!points?.length) return 1;
  if (b < points[0].b) return points[0].v;
  for (let i = 0; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1];
    if (b >= q.b) continue;
    if (p.kind === 'step') return p.v;
    const k = (b - p.b) / (q.b - p.b);
    return p.v + (q.v - p.v) * (p.kind === 'line' ? k : (1 - Math.cos(Math.PI * k)) / 2);
  }
  return points[points.length - 1].v;
}
/** Eğrilerin kopyası; noktaların yeri `move` ile değiştirilir. */
export const mapCurves = (curves, move = (b) => b) => curves
  && Object.fromEntries(Object.entries(curves).map(([stem, points]) => [stem, points.map((p) => ({ ...p, b: move(p.b) }))]));

const SAME = 1e-6;
/** Çalınacak bölümler. Bölünmüş ama yerinden oynamamış komşular tek ses olarak çalar, ek yeri duyulmaz. */
export function segmentsOf(song, deck) {
  const out = [];
  for (const { clip, start, end } of spansOf(song, deck)) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.end - start) < SAME && Math.abs(prev.at - clip.at) < SAME && !prev.fadeOut && !clip.fadeIn
      && JSON.stringify(prev.curves) === JSON.stringify(clip.curves)) { prev.end = end; prev.fadeOut = clip.fadeOut; }
    else out.push({ at: clip.at, start, end, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, curves: clip.curves });
  }
  return out;
}
/** Esnetilmiş ses dosyasında, zaman çizelgesindeki vuruşun saniyesi. `at` parçanın yeridir. */
export const fileSec = (song, deck, at, tempo, beat) => ((beat - at - extent(song, deck)[0]) * 60) / tempo;

/** Geçiş yoksa bile kesim çıt demesin diye bu kadar yumuşatılır (120 BPM'de 6 ms). Giriş, parçadan önce başlar: ilk vuruş ezilmez. */
export const EDGE = 0.012;
/** Giriş ve çıkış geçişi: eşit güç eğrisi, iki ses üst üste binerken düzey çökmez. */
export function envelope(seg, beat) {
  const rise = (x) => Math.sin((Math.PI / 2) * clamp(x, 0, 1));
  return rise(seg.fadeIn ? (beat - seg.start) / seg.fadeIn : (beat - seg.start) / EDGE + 1) * rise((seg.end - beat) / (seg.fadeOut || EDGE));
}

/* ---------- Parça işlemleri: verilen `deck`i değiştirir ---------- */

const TINY = 0.02;
/** Sınırları sayıya çevirir; şarkının başı çizelgenin soluna taşıyorsa taşan kısmı atar. */
function pin(song, deck, clip) {
  const { start, end } = clipOf(song, deck, clip);
  clip.in = start - clip.at;
  clip.out = end - clip.at;
}
function fitFades(song, deck, clip) {
  const { start, end } = clipOf(song, deck, clip);
  clip.fadeIn = Math.min(clip.fadeIn, end - start);
  clip.fadeOut = Math.min(clip.fadeOut, end - start - clip.fadeIn);
}
/** `beat`in içinden geçen parçaları ikiye böler, sağda kalan yeni parçaların kimliklerini döndürür. */
export function splitDeck(song, deck, beat, only = null) {
  const made = [];
  for (const { clip, start, end } of spansOf(song, deck)) {
    if (beat < start + TINY || beat > end - TINY || (only && !only.has(clip.id))) continue;
    const right = { ...clip, id: uid(), in: beat - clip.at, fadeIn: 0, curves: mapCurves(clip.curves) };
    clip.out = beat - clip.at;
    clip.fadeOut = 0;
    deck.clips.push(right);
    fitFades(song, deck, clip); fitFades(song, deck, right);
    made.push(right.id);
  }
  return made;
}
/** `keep` parçalarının altında kalan öbür parçaları kırpar: üste konan kazanır, aynı şarkı kendi üstüne binmez. */
export function carve(song, deck, keep) {
  for (const top of spansOf(song, deck).filter((s) => keep.has(s.clip.id))) {
    for (const { clip, start, end } of spansOf(song, deck)) {
      if (keep.has(clip.id) || end <= top.start + SAME || start >= top.end - SAME) continue;
      const left = top.start - start > TINY, right = end - top.end > TINY;
      if (left && right) splitDeck(song, deck, top.end, new Set([clip.id]));
      if (left) { clip.out = top.start - clip.at; clip.fadeOut = 0; }
      else if (right) { clip.in = top.end - clip.at; clip.fadeIn = 0; }
      else { deck.clips.splice(deck.clips.indexOf(clip), 1); continue; }
      fitFades(song, deck, clip);
    }
  }
}
/** `from` vuruşundan sonra başlayan parçaları `by` kadar kaydırır. */
export function shiftAfter(song, deck, from, by) {
  for (const { clip, start } of spansOf(song, deck)) if (start >= from - TINY) { pin(song, deck, clip); clip.at += by; }
}
export function removeClips(song, deck, ids, close = false) {
  const gone = spansOf(song, deck).filter((s) => ids.has(s.clip.id));
  deck.clips = deck.clips.filter((c) => !ids.has(c.id));
  if (close) for (const { start, end } of gone.reverse()) shiftAfter(song, deck, end, start - end);
}
/** Şarkının temposu yeniden bulununca parçalar aynı sesi göstermeyi sürdürsün, bitişikler bitişik kalsın. */
export function remapDeck(was, now, deck) {
  if (!isEdited(deck)) return;
  const exact = (b) => beatAt(now, secAt(was, b / deck.mult)) * deck.mult;
  const near = (b) => (Math.abs(b - Math.round(b)) < SAME ? Math.round(exact(b)) : exact(b)); // vuruşa denk kesim yine vuruşa denk gelir
  let oldEnd = null, newEnd = 0;
  for (const { clip, start, end } of spansOf(was, deck)) {
    let from = clip.in, out = clip.out;
    if (from != null) from = near(from);
    if (out != null) out = near(out);
    if (from != null && out != null && out - from < 0.25) { from = exact(clip.in); out = exact(clip.out); }
    if (from != null) clip.at += clip.in - from;
    clip.in = from; clip.out = out;
    clip.curves = mapCurves(clip.curves, exact);
    const gap = newEnd - clipOf(now, deck, clip).start;
    if (oldEnd != null && Math.abs(oldEnd - start) < SAME) clip.at += gap;
    else if (oldEnd != null && gap > 0) clip.at += Math.ceil(gap - SAME);
    oldEnd = end; newEnd = clipOf(now, deck, clip).end;
    fitFades(now, deck, clip);
  }
}
/* ---------- Hız: `mult`, şarkının bir vuruşunun çizelgede kaç vuruş sürdüğüdür ---------- */

const SYNC = [1, 2, 0.5]; // bu değerlerde iki şarkının vuruşları üst üste oturur
export const isSynced = (deck) => SYNC.some((m) => Math.abs(deck.mult / m - 1) < 1e-6);
/** Şarkıyı mix temposuna en az esneterek oturtan çarpan. */
export const syncMult = (song, tempo) => SYNC.reduce((best, m) => (Math.abs(Math.log(tempo / bpmOf(song) / m)) < Math.abs(Math.log(tempo / bpmOf(song) / best)) - 1e-9 ? m : best));
/** Şarkının kendi sayımıyla çalma hızı (BPM) ve bu hızı veren çarpan. */
export const playBpm = (deck, tempo) => tempo / deck.mult;
export const multFor = (bpm, tempo) => SYNC.find((m) => Math.abs(tempo / bpm / m - 1) < 5e-4) ?? tempo / bpm;
/** Yalnızca bu şarkıyı hızlandırır veya yavaşlatır. Başladığı yer sabit kalır, parçaları ve araları birlikte uzar ya da kısalır. */
export function setMult(song, deck, mult) {
  const [head] = spansOf(song, deck), ratio = mult / deck.mult;
  const pivot = !head ? 0 : head.clip.in == null && head.clip.at >= 0 ? head.clip.at : head.start;
  for (const c of deck.clips) {
    c.at = pivot + (c.at - pivot) * ratio;
    for (const f of ['in', 'out', 'fadeIn', 'fadeOut']) if (c[f] != null) c[f] *= ratio;
    c.curves = mapCurves(c.curves, (b) => b * ratio);
  }
  deck.mult = mult;
}

export const speed = (song, deck, tempo) => tempo / (bpmOf(song) * deck.mult);

/* ---------- Otomatik eşleme ---------- */

const LEVEL = -14; // iki şarkı da en çok bu ses yüksekliğine getirilir (LUFS)
const MAX_VOCAL_SHIFT = 3;
const MAX_STRETCH = Math.log(1.1);

const bars = (beat) => Math.ceil(beat / BAR - 0.01) * BAR;
const place = (song, deck) => Math.max(0, bars(-extent(song, deck)[0]));
/** Eşit duyulsunlar diye yüksek olanı kısar. Hiçbirini yükseltmez, yoksa ses patlar. */
const levelFor = (...list) => Math.min(LEVEL, ...list.map((s) => s.loudness));
function reset(song, deck, level, on) {
  const gain = clamp(10 ** ((level - song.loudness) / 20), 0.05, 1);
  Object.assign(deck, newDeck(deck.id), { fresh: false, gain: Math.round(gain * 100) / 100 });
  for (const [s] of STEMS) deck.stems[s].on = on(s);
  return deck;
}
/** Vokalin girdiği ölçünün başı; söz ölçüden az önce başlıyorsa sonraki ölçü sayılır. */
function entry(song, deck) {
  return song.vocalStart == null ? null : Math.round((beatAt(song, song.vocalStart) * deck.mult) / BAR) * BAR;
}

/** Tek şarkı: olduğu gibi, baştan. */
export function soloMix(mix, songs, d) {
  const song = songs.get(mix[d].id), deck = reset(song, mix[d], levelFor(song), () => true);
  deck.clips[0].at = place(song, deck);
  mix.tempo = bpmOf(song);
}

const roles = (mode) => (mode === 'ab' ? ['a', 'b'] : ['b', 'a']); // [vokali veren, altyapıyı veren]
/** Ton: vokal en çok 3 yarım ses kayar, kalanını altyapı üstlenir. Akort farkı da kapatılır. */
export function matchKeys(mix, songs) {
  if (mix.mode === 'seq') return;
  const [g, b] = roles(mix.mode).map((d) => mix[d]), gs = songs.get(g.id), bs = songs.get(b.id);
  const shift = keyShift(gs, bs), voice = clamp(shift, -MAX_VOCAL_SHIFT, MAX_VOCAL_SHIFT), cents = bs.cents - gs.cents;
  g.semi = voice;
  b.semi = voice - shift;
  g.cents = Math.abs(cents) < 5 ? 0 : cents;
}

/** mode: 'ab' A'nın vokali + B'nin altyapısı, 'ba' tersi, 'seq' A'dan B'ye geçiş. */
export function autoMix(mix, songs, mode) {
  const [guest, base] = roles(mode);
  const gs = songs.get(mix[guest].id), bs = songs.get(mix[base].id);
  const level = levelFor(gs, bs);
  const g = reset(gs, mix[guest], level, (s) => mode === 'seq' || s === 'vocals');
  const b = reset(bs, mix[base], level, (s) => mode === 'seq' || s !== 'vocals');
  mix.mode = mode;

  // Tempo: altyapı kendi hızında kalır. Fark %10'u aşarsa ikisi yarı yarıya paylaşır.
  const goal = bpmOf(bs), own = bpmOf(gs);
  g.mult = syncMult(gs, goal);
  const off = Math.log(goal / own / g.mult);
  mix.tempo = Math.abs(off) > MAX_STRETCH ? goal * Math.exp(-off / 2) : goal;

  const [guestClip] = g.clips, [baseClip] = b.clips;
  baseClip.at = place(bs, b);
  if (mode === 'seq') {
    const end = Math.floor(clipOf(bs, b, baseClip).end / BAR) * BAR, cross = Math.min(16, Math.max(BAR, end / 4));
    guestClip.at = bars(end - cross - extent(gs, g)[0]);
    baseClip.fadeOut = guestClip.fadeIn = cross;
    return;
  }

  matchKeys(mix, songs);

  // Yer: misafir vokal, altyapının kendi vokalinin girdiği ölçüde girsin.
  guestClip.at = baseClip.at + (entry(bs, b) ?? 4 * BAR) - (entry(gs, g) ?? 0);
}

/* ---------- Yazılar ---------- */

export const dec = (v, n = 1) => v.toFixed(n).replace('.', ',');
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');
