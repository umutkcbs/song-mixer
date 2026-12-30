// Birleşik stüdyo veri modeli: Mikser (şarkı ızgarası, ton, parça, ses eğrisi, otomatik eşleme)
// ve Synt (notalar, synthesizer parametreleri, davullar, bloklar).
// Zaman birimi her yerde "vuruş"tur (4/4 ölçüde 1 ölçü = 4 vuruş). Şarkının kendi zamanı saniyedir.

export const BAR = 4;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const uid = () => Math.random().toString(36).slice(2, 10);

export const dec = (v, n = 1) => v.toFixed(n).replace('.', ',');
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');

/* ---------- Notalar ve bilgisayar tuşları ---------- */

export const NOTE_NAMES = {
  tr: ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'],
  en: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
};
export const NOTES = NOTE_NAMES.tr;
export const isBlack = (p) => [1, 3, 6, 8, 10].includes(((p % 12) + 12) % 12);
export const noteName = (p, lang = 'tr') => NOTE_NAMES[lang][((p % 12) + 12) % 12];
export const octaveOf = (p) => Math.floor(p / 12) - 1;

export const PIANO_KEYS = [
  ['KeyZ', 'Z'], ['KeyS', 'S'], ['KeyX', 'X'], ['KeyD', 'D'], ['KeyC', 'C'], ['KeyV', 'V'],
  ['KeyG', 'G'], ['KeyB', 'B'], ['KeyH', 'H'], ['KeyN', 'N'], ['KeyJ', 'J'], ['KeyM', 'M'],
  ['KeyQ', 'Q'], ['Digit2', '2'], ['KeyW', 'W'], ['Digit3', '3'], ['KeyE', 'E'], ['KeyR', 'R'],
  ['Digit5', '5'], ['KeyT', 'T'], ['Digit6', '6'], ['KeyY', 'Y'], ['Digit7', '7'], ['KeyU', 'U'],
  ['KeyI', 'I'], ['Digit9', '9'], ['KeyO', 'O'], ['Digit0', '0'], ['KeyP', 'P'],
].map(([code, label], offset) => ({ code, label, offset }));

export const BASE_MIN = 24;
export const BASE_MAX = 72;
export const PITCH_MIN = 24;
export const PITCH_MAX = 108;

export const DRUMS = [
  { name: 'Kick', code: 'KeyZ', label: 'Z' },
  { name: 'Snare', code: 'KeyX', label: 'X' },
  { name: 'Hi-hat', code: 'KeyC', label: 'C' },
  { name: 'Açık hi-hat', code: 'KeyV', label: 'V' },
  { name: 'Alkış', code: 'KeyA', label: 'A' },
  { name: 'Tom', code: 'KeyS', label: 'S' },
  { name: 'Crash', code: 'KeyD', label: 'D' },
  { name: 'Marakas', code: 'KeyF', label: 'F' },
];

/* ---------- Synthesizer düğmeleri ve hazır sesler ---------- */

export const WAVES = ['sine', 'triangle', 'square', 'sawtooth'];
const WAVE_NAMES = ['Sinüs', 'Üçgen', 'Kare', 'Testere'];
const NOISE_NAMES = ['Beyaz', 'Pembe', 'Kahve'];

export const attackTime = (v) => 0.003 * Math.pow(2 / 0.003, v);
export const decayTime = (v) => 0.02 * Math.pow(3 / 0.02, v);
export const releaseTime = (v) => 0.02 * Math.pow(5 / 0.02, v);
export const cutoffHz = (v) => 60 * Math.pow(2, v * 8.3);
export const echoTime = (v) => 0.8 - 0.72 * v;

const pct = (v) => `%${Math.round(v * 100)}`;
const secs = (s) => (s < 1 ? `${Math.round(s * 1000)} ms` : `${dec(s)} sn`);
const hz = (f) => (f < 1000 ? `${Math.round(f)} Hz` : `${dec(f / 1000)} kHz`);
const signedNum = (v) => (v > 0 ? `+${v}` : `${v}`);

const wave = (k, def) => ({ k, label: 'Dalga', min: 0, max: 3, step: 1, def, cycle: true, fmt: (v) => WAVE_NAMES[v], tip: 'Sesin karakteri: sinüs yumuşak, testere parlak' });
const levelParam = (k, def, tip) => ({ k, label: 'Ses', min: 0, max: 1, def, fmt: pct, tip });

export const GROUPS = [
  { id: 'osc1', name: 'OSC 1', params: [
    wave('o1wave', 3),
    { k: 'o1oct', label: 'Oktav', min: -2, max: 2, step: 1, def: 0, fmt: signedNum, tip: 'OSC 1 kaç oktav kalın veya ince çalsın' },
    levelParam('o1vol', 0.7, 'OSC 1 ses seviyesi'),
    { k: 'o1det', label: 'İnce akort', min: -1, max: 1, def: 0, fmt: (v) => `${signedNum(Math.round(v * 50))} sent`, tip: 'İki osilatör arasında küçük fark sesi kalınlaştırır' },
  ] },
  { id: 'osc2', name: 'OSC 2', params: [wave('o2wave', 0), levelParam('o2vol', 0, 'OSC 2 ses seviyesi')] },
  { id: 'noise', name: 'Gürültü', params: [
    { k: 'nType', label: 'Tür', min: 0, max: 2, step: 1, def: 0, cycle: true, fmt: (v) => NOISE_NAMES[v], tip: 'Beyaz tiz, kahve pes bir hışırtı verir' },
    levelParam('nVol', 0, 'Gürültü ses seviyesi'),
  ] },
  { id: 'fx', name: 'Efektler', params: [
    { k: 'rev', label: 'Reverb', min: 0, max: 1, def: 0.15, fmt: pct, tip: 'Büyük bir salondaymış hissi' },
    { k: 'cho', label: 'Chorus', min: 0, max: 1, def: 0, fmt: pct, tip: 'Sesi çoğaltıp genişletir' },
    { k: 'eco', label: 'Eko', min: 0, max: 1, def: 0, fmt: pct, tip: 'Sesin tekrarlanma miktarı' },
    { k: 'ecoSpd', label: 'Eko hızı', min: 0, max: 1, def: 0.6, fmt: (v) => secs(echoTime(v)), tip: 'Tekrarlar arasındaki süre' },
    { k: 'pump', label: 'Sidechain', min: 0, max: 1, def: 0, fmt: pct, tip: 'Her vuruşta sesi ritmik olarak eğerek kulüp ritmi (pump) verir' },
  ] },
  { id: 'env', name: 'Zarf', params: [
    { k: 'a', label: 'Atak', min: 0, max: 1, def: 0, fmt: (v) => secs(attackTime(v)), tip: 'Tuşa basınca sesin tam açılma süresi' },
    { k: 'd', label: 'Düşüş', min: 0, max: 1, def: 0.5, fmt: (v) => secs(decayTime(v)), tip: 'Tepe noktasından sabit seviyeye inme süresi' },
    { k: 's', label: 'Sabit', min: 0, max: 1, def: 0.7, fmt: pct, tip: 'Tuş basılı kaldıkça süren seviye' },
    { k: 'r', label: 'Bırakış', min: 0, max: 1, def: 0.4, fmt: (v) => secs(releaseTime(v)), tip: 'Tuşu bırakınca sesin sönme süresi' },
  ] },
  { id: 'filter', name: 'Filtre', params: [
    { k: 'cut', label: 'Kesim', min: 0, max: 1, def: 1, fmt: (v) => hz(cutoffHz(v)), tip: 'Kıstıkça ses koyulaşır ve yumuşar' },
    { k: 'res', label: 'Rezonans', min: 0, max: 1, def: 0, fmt: pct, tip: 'Kesim noktasını keskinleştirir' },
  ] },
];
export const PARAMS = GROUPS.flatMap((g) => g.params);
export const DEFAULT_SYNTH = Object.fromEntries(PARAMS.map((p) => [p.k, p.def]));

export const PRESETS = [
  { id: 'lead', name: 'Lead', s: { o1vol: 0.6, o1det: 0.14, o2wave: 3, o2vol: 0.45, cut: 0.72, res: 0.15, s: 0.8, r: 0.35, eco: 0.2, ecoSpd: 0.55, rev: 0.2 } },
  { id: 'bass', name: 'Bas', s: { o1wave: 2, o1oct: -1, o1vol: 1, o2wave: 3, o2vol: 0.6, cut: 0.42, res: 0.3, s: 0.55, r: 0.2, rev: 0 } },
  { id: 'sub', name: 'Derin bas', s: { o1wave: 0, o1oct: -1, o1vol: 1, o2wave: 1, o2vol: 0.35, cut: 0.5, s: 0.9, r: 0.25, rev: 0 } },
  { id: 'epiano', name: 'Elektro piyano', s: { o1wave: 0, o1vol: 0.8, o2wave: 1, o2vol: 0.45, cut: 0.75, d: 0.85, s: 0.12, r: 0.45, cho: 0.35, rev: 0.2 } },
  { id: 'organ', name: 'Org', s: { o1wave: 2, o1oct: 1, o1vol: 0.25, o2wave: 0, o2vol: 0.85, cut: 0.68, s: 1, r: 0.15, a: 0.15, cho: 0.45, rev: 0.3 } },
  { id: 'strings', name: 'Yaylılar', s: { o1vol: 0.5, o1det: 0.18, o2wave: 3, o2vol: 0.5, cut: 0.62, a: 0.62, d: 0.6, s: 0.9, r: 0.65, cho: 0.6, rev: 0.45 } },
  { id: 'pad', name: 'Pad', s: { o1wave: 1, o1vol: 0.8, o1det: -0.16, o2wave: 3, o2vol: 0.35, cut: 0.52, res: 0.1, a: 0.72, d: 0.6, s: 0.9, r: 0.78, cho: 0.7, rev: 0.6 } },
  { id: 'pluck', name: 'Telli', s: { o1vol: 1, o1det: 0.08, o2wave: 2, o2vol: 0.6, cut: 0.66, res: 0.2, d: 0.7, s: 0, r: 0.5, eco: 0.25, rev: 0.25 } },
  { id: 'flute', name: 'Flüt', s: { o1wave: 0, o1vol: 0.85, o2wave: 1, o2vol: 0.25, nVol: 0.05, cut: 0.75, a: 0.48, s: 0.85, r: 0.4, rev: 0.35 } },
  { id: 'clarinet', name: 'Klarnet', s: { o1wave: 2, o1vol: 0.55, o2wave: 0, o2vol: 0.3, cut: 0.52, a: 0.4, s: 0.9, r: 0.3, rev: 0.25 } },
  { id: 'bell', name: 'Çan', s: { o1wave: 0, o1oct: 2, o1vol: 0.5, o2wave: 0, o2vol: 0.6, d: 1, s: 0, r: 0.75, rev: 0.45, eco: 0.1 } },
  { id: 'xylo', name: 'Ksilofon', s: { o1wave: 0, o1oct: 1, o1vol: 1, o2wave: 1, o2vol: 1, d: 0.6, s: 0, r: 0.4, rev: 0.2 } },
  { id: 'chip', name: '8-bit', s: { o1wave: 2, o1vol: 0.8, o2wave: 2, o2vol: 0.4, d: 0.4, s: 0.6, r: 0.1, rev: 0 } },
];
export const presetSynth = (id) => ({ ...DEFAULT_SYNTH, ...(PRESETS.find((p) => p.id === id)?.s) });

export function randomSynth() {
  const r = Math.random;
  const s = {};
  for (const p of PARAMS) s[p.k] = p.step ? p.min + Math.floor(r() * (p.max - p.min + 1)) : p.min + r() * (p.max - p.min);
  return { ...s, o1oct: Math.round(r() * 2 - 1), o1vol: 0.4 + r() * 0.5, o1det: (r() - 0.5) * 0.5, nVol: r() < 0.7 ? 0 : r() * 0.25,
    a: r() < 0.6 ? 0 : r() * 0.6, d: 0.35 + r() * 0.5, r: 0.2 + r() * 0.5, cut: 0.4 + r() * 0.6, res: r() * 0.5, rev: r() * 0.6, eco: r() < 0.5 ? 0 : r() * 0.5 };
}

/* ---------- Gam Kilidi, Tek Tuş Akor ve Arpeggiator ---------- */

export const SCALES = [
  { id: 'off', name: 'Kapalı (serbest)', steps: null },
  { id: 'min', name: 'Minör', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'maj', name: 'Majör', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'hmin', name: 'Armonik minör', steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'penta', name: 'Pentatonik minör', steps: [0, 3, 5, 7, 10] },
  { id: 'hijaz', name: 'Hicaz', steps: [0, 1, 4, 5, 7, 8, 10] },
  { id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
];
export const CHORD_MODES = [
  { id: 'off', name: 'Tek nota' },
  { id: 'triad', name: '3’lü akor' },
  { id: 'seventh', name: '7’li akor' },
  { id: 'power', name: 'Güç (1-5-8)' },
  { id: 'oct', name: 'Oktav' },
];
export const ARP_MODES = [
  { id: 'off', name: 'Kapalı' },
  { id: 'up', name: 'Yukarı ↑' },
  { id: 'down', name: 'Aşağı ↓' },
  { id: 'updown', name: 'Zikzak ↕' },
  { id: 'random', name: 'Rastgele' },
];
export const ARP_RATES = [
  { id: 0.5, name: '1/8' },
  { id: 0.25, name: '1/16' },
  { id: 1, name: '1/4' },
  { id: 0.3333, name: '1/8T' },
];

export function scaleSteps(scaleId) {
  return SCALES.find((s) => s.id === scaleId)?.steps || null;
}
export function inScale(p, root, scaleId) {
  const steps = scaleSteps(scaleId);
  if (!steps) return true;
  const rel = (((p - root) % 12) + 12) % 12;
  return steps.includes(rel);
}
export function snapToScale(p, root, scaleId) {
  const steps = scaleSteps(scaleId);
  if (!steps || inScale(p, root, scaleId)) return clamp(p, PITCH_MIN, PITCH_MAX);
  for (let d = 1; d <= 6; d++) {
    if (p + d <= PITCH_MAX && inScale(p + d, root, scaleId)) return p + d;
    if (p - d >= PITCH_MIN && inScale(p - d, root, scaleId)) return p - d;
  }
  return clamp(p, PITCH_MIN, PITCH_MAX);
}
export function chordNotes(basePitch, root, scaleId, chordMode) {
  const p0 = clamp(basePitch, PITCH_MIN, PITCH_MAX);
  if (!chordMode || chordMode === 'off') return [p0];
  if (chordMode === 'oct') return [p0, p0 + 12].filter((p) => p <= PITCH_MAX);
  if (chordMode === 'power') return [p0, p0 + 7, p0 + 12].filter((p) => p <= PITCH_MAX);
  const steps = scaleSteps(scaleId);
  if (!steps) {
    const ints = chordMode === 'seventh' ? [0, 3, 7, 10] : [0, 3, 7];
    return ints.map((d) => p0 + d).filter((p) => p <= PITCH_MAX);
  }
  // Gam içi diyatonik derece dizisi kur ve 1-3-5(-7) seslerini seç
  const pool = [];
  for (let m = PITCH_MIN; m <= PITCH_MAX; m++) if (inScale(m, root, scaleId)) pool.push(m);
  const snapped = snapToScale(p0, root, scaleId);
  const idx = pool.indexOf(snapped);
  if (idx < 0) return [p0];
  const offsets = chordMode === 'seventh' ? [0, 2, 4, 6] : [0, 2, 4];
  return offsets.map((o) => pool[idx + o]).filter((p) => p != null && p <= PITCH_MAX);
}

/* ---------- Mikser: şarkılar, ızgara, ton, parçalar, EQ/filtre, yer imleri ve ses eğrileri ---------- */

export const BASE_MAIN = ['a', 'b']; // her zaman görünen ilk iki şarkı yuvası
export const MAIN = ['a', 'b', 'c', 'd', 'e', 'f']; // en çok 6 bağımsız şarkı / ses katmanı
export const EXTRA = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6']; // parça ayırmayla açılan ek satırlar
export const DECKS = [...MAIN, ...EXTRA];
export const DECK_COLORS = { a: '#f2b134', b: '#62b6e8', c: '#66c7a0', d: '#f0725c', e: '#b79cf0', f: '#ee8fb8' };
export const DECK_NAMES = { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E', f: 'F' };
export const ALL_STEMS = [
  ['vocals', 'Vokal'],
  ['drums', 'Davul'],
  ['bass', 'Bas'],
  ['guitar', 'Gitar'],
  ['piano', 'Piyano'],
  ['other', 'Diğer'],
];
export const STEMS_4 = ALL_STEMS.filter(([k]) => k !== 'guitar' && k !== 'piano');
export const STEMS = ALL_STEMS;
export const STEM_LABEL = Object.fromEntries(ALL_STEMS);
export const CUE_COLORS = ['#f2b134', '#62b6e8', '#66c7a0', '#f0725c', '#b79cf0', '#ee8fb8', '#b7ce4f', '#ff9d7e'];

/** Bir şarkının sahip olduğu kanallar (4 kanallı veya 6 kanallı). */
export function stemsOf(song) {
  const list = song?.stems;
  if (!Array.isArray(list) || !list.length) return STEMS_4;
  return list.map((k) => [k, STEM_LABEL[k] || k]);
}

function follow(points, from, to, x) {
  let lo = 0, hi = points.length - 1;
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

export const keyName = (key, mode, shift = 0) => `${NOTES[(((key + shift) % 12) + 12) % 12]} ${mode === 'min' ? 'minör' : 'majör'}`;
export function keyShift(from, to) {
  const scale = (s) => (s.mode === 'min' ? s.key + 3 : s.key);
  return ((scale(to) - scale(from) + 30) % 12) - 6;
}

export const defaultDeckFx = () => ({ filter: 0, low: 0, mid: 0, high: 0, lowKill: false });
export const newAudioClip = (at = 0) => ({ id: uid(), at, in: null, out: null, fadeIn: 0, fadeOut: 0 });
export function newDeck(id) {
  return { id, fresh: true, collapsed: false, mult: 1, semi: 0, cents: 0, gain: 1, fx: defaultDeckFx(), clips: [newAudioClip()],
    stems: Object.fromEntries(ALL_STEMS.map(([s]) => [s, { on: true, gain: 1 }])) };
}
export function upgradeDeck(deck) {
  if (!deck || deck.clips) return deck;
  const { at, in: from, out, fadeIn, fadeOut, ...rest } = deck;
  return { ...rest, clips: [{ ...newAudioClip(at), in: from, out, fadeIn, fadeOut }] };
}
export const extent = (song, deck) => [beatAt(song, 0) * deck.mult, beatAt(song, song.duration) * deck.mult];
export function clipOf(song, deck, clip) {
  const [first, last] = extent(song, deck);
  return { start: Math.max(0, clip.at + (clip.in ?? first)), end: clip.at + (clip.out ?? last) };
}
export const spansOf = (song, deck) => deck.clips.map((clip) => ({ clip, ...clipOf(song, deck, clip) }))
  .filter((s) => s.end - s.start > 1e-6).sort((x, y) => x.start - y.start);
export const isEdited = (deck) => deck.clips.length !== 1 || deck.clips[0].in != null || deck.clips[0].out != null || !!deck.clips[0].curves;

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
export const mapCurves = (curves, move = (b) => b) => curves
  && Object.fromEntries(Object.entries(curves).map(([stem, points]) => [stem, points.map((p) => ({ ...p, b: move(p.b) }))]));

const SAME = 1e-6;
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
export const fileSec = (song, deck, at, tempo, beat) => ((beat - at - extent(song, deck)[0]) * 60) / tempo;

export const EDGE = 0.012;
export function envelope(seg, beat) {
  const rise = (x) => Math.sin((Math.PI / 2) * clamp(x, 0, 1));
  return rise(seg.fadeIn ? (beat - seg.start) / seg.fadeIn : (beat - seg.start) / EDGE + 1) * rise((seg.end - beat) / (seg.fadeOut || EDGE));
}

const TINY = 0.02;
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
export function shiftAfter(song, deck, from, by) {
  for (const { clip, start } of spansOf(song, deck)) if (start >= from - TINY) { pin(song, deck, clip); clip.at += by; }
}
export function removeClips(song, deck, ids, close = false) {
  const gone = spansOf(song, deck).filter((s) => ids.has(s.clip.id));
  deck.clips = deck.clips.filter((c) => !ids.has(c.id));
  if (close) for (const { start, end } of gone.reverse()) shiftAfter(song, deck, end, start - end);
}
export function remapDeck(was, now, deck) {
  if (!isEdited(deck)) return;
  const exact = (b) => beatAt(now, secAt(was, b / deck.mult)) * deck.mult;
  const near = (b) => (Math.abs(b - Math.round(b)) < SAME ? Math.round(exact(b)) : exact(b));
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

const SYNC = [1, 2, 0.5];
export const isSynced = (deck) => SYNC.some((m) => Math.abs(deck.mult / m - 1) < 1e-6);
export const syncMult = (song, tempo) => SYNC.reduce((best, m) => (Math.abs(Math.log(tempo / bpmOf(song) / m)) < Math.abs(Math.log(tempo / bpmOf(song) / best)) - 1e-9 ? m : best));
export const playBpm = (deck, tempo) => tempo / deck.mult;
export const multFor = (bpm, tempo) => SYNC.find((m) => Math.abs(tempo / bpm / m - 1) < 5e-4) ?? tempo / bpm;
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

const LEVEL = -14;
const MAX_SHIFT = 3;
const MAX_STRETCH = Math.log(1.1);
const barsCeil = (beat) => Math.ceil(beat / BAR - 0.01) * BAR;
const place = (song, deck) => Math.max(0, barsCeil(-extent(song, deck)[0]));
const levelFor = (...list) => Math.min(LEVEL, ...list.map((s) => s.loudness));
function resetDeck(song, deck, level) {
  const gain = clamp(10 ** ((level - song.loudness) / 20), 0.05, 1);
  const fx = deck.fx ? { ...defaultDeckFx(), ...deck.fx } : defaultDeckFx();
  const collapsed = !!deck.collapsed;
  Object.assign(deck, newDeck(deck.id), { fresh: false, collapsed, gain: Math.round(gain * 100) / 100, fx });
  for (const [s] of ALL_STEMS) deck.stems[s].on = true;
  return deck;
}

export function soloMix(project, songs, d) {
  const song = songs.get(project.decks[d].id), deck = resetDeck(song, project.decks[d], levelFor(song));
  deck.clips[0].at = place(song, deck);
  project.bpm = bpmOf(song);
}
export function matchKeys(project, songs, mainList = null) {
  const ready = (mainList || MAIN.filter((d) => project.decks[d] && songs.get(project.decks[d].id)?.status === 'ready'));
  if (ready.length < 2) return;
  const refDeck = project.decks[ready[0]], refSong = songs.get(refDeck.id);
  if (ready.length === 2) {
    const b = project.decks[ready[1]], bs = songs.get(b.id);
    const shift = keyShift(bs, refSong), bShift = clamp(shift, -MAX_SHIFT, MAX_SHIFT), cents = refSong.cents - bs.cents;
    b.semi = bShift;
    refDeck.semi = bShift - shift;
    b.cents = Math.abs(cents) < 5 ? 0 : cents;
    return;
  }
  const refKey = { key: (((refSong.key + refDeck.semi) % 12) + 12) % 12, mode: refSong.mode };
  for (const d of ready.slice(1)) {
    const deck = project.decks[d], s = songs.get(deck.id);
    const shift = keyShift(s, refKey);
    const cents = refSong.cents - s.cents;
    deck.semi = clamp(shift, -6, 6);
    deck.cents = Math.abs(cents) < 5 ? 0 : cents;
  }
}
/** Yeni eklenen bir şarkıyı (3., 4., ...) mevcut mix temposuna ve tonuna uyarlar; öbür şarkılara dokunmaz. */
export function syncDeckToMix(project, songs, d, refSlot) {
  const song = songs.get(project.decks[d].id);
  const refDeck = refSlot ? project.decks[refSlot] : null;
  const refSong = refDeck ? songs.get(refDeck.id) : null;
  const level = refSong ? levelFor(song, refSong) : levelFor(song);
  const deck = resetDeck(song, project.decks[d], level);
  deck.mult = syncMult(song, project.bpm);
  deck.clips[0].at = place(song, deck);
  if (refSong) {
    const refKey = { key: (((refSong.key + refDeck.semi) % 12) + 12) % 12, mode: refSong.mode };
    deck.semi = clamp(keyShift(song, refKey), -6, 6);
    const cents = refSong.cents - song.cents;
    deck.cents = Math.abs(cents) < 5 ? 0 : cents;
  }
}
export function autoMix(project, songs, mainList = null) {
  const ready = mainList || MAIN.filter((d) => project.decks[d] && songs.get(project.decks[d].id)?.status === 'ready');
  if (!ready.length) return;
  if (ready.length === 1) { soloMix(project, songs, ready[0]); return; }
  const songObjs = ready.map((d) => songs.get(project.decks[d].id));
  const level = levelFor(...songObjs);
  const decks = ready.map((d, i) => resetDeck(songObjs[i], project.decks[d], level));

  const goal = bpmOf(songObjs[0]), secondOwn = bpmOf(songObjs[1]);
  decks[1].mult = syncMult(songObjs[1], goal);
  const off = Math.log(goal / secondOwn / decks[1].mult);
  project.bpm = Math.abs(off) > MAX_STRETCH ? goal * Math.exp(-off / 2) : goal;

  for (let i = 0; i < ready.length; i++) {
    if (i >= 1) decks[i].mult = syncMult(songObjs[i], project.bpm);
    decks[i].clips[0].at = place(songObjs[i], decks[i]);
  }
  matchKeys(project, songs, ready);
}

/* ---------- Synthesizer kanalları ve nota blokları ---------- */

export const COLORS = ['#66c7a0', '#b79cf0', '#f0725c', '#b7ce4f', '#ee8fb8', '#f2b134', '#62b6e8', '#d9b48a'];

export const TRACK_KINDS = [
  { id: 'melody', name: 'Melodi', preset: 'lead' },
  { id: 'bass', name: 'Bas', preset: 'bass' },
  { id: 'chords', name: 'Akorlar', preset: 'epiano' },
  { id: 'drums', name: 'Davul', drum: true },
];

export function newTrack(kindId, existing = [], opts = {}) {
  const kind = TRACK_KINDS.find((k) => k.id === kindId) || TRACK_KINDS[0];
  const used = new Set(existing.map((t) => t.name));
  const baseName = opts.name || kind.name;
  let name = baseName;
  for (let i = 2; used.has(name); i++) name = `${baseName} ${i}`;
  const free = opts.color || COLORS.find((c) => !existing.some((t) => t.color === c)) || COLORS[existing.length % COLORS.length];
  const drum = opts.drum ?? !!kind.drum;
  const track = {
    id: uid(), name, type: drum ? 'drum' : 'synth', color: free,
    volume: opts.volume ?? 0.8, mute: false, solo: false, clips: [],
    ...(opts.source ? { source: opts.source } : {}),
  };
  if (drum) track.drum = { levels: DRUMS.map(() => 0.8), rev: 0.1 };
  else {
    const preset = opts.preset ?? kind.preset;
    Object.assign(track, { preset, synth: presetSynth(preset) });
  }
  return track;
}

/* ---------- Synth otomasyon eğrileri: clip.auto = { cut: [{ t, v, kind }], rev: [...], vol: [...] } ---------- */

export const SYNTH_AUTO_PARAMS = [
  { id: 'cut', name: 'Filtre', color: '#3cc6ff', synthOnly: true, fmt: (v) => { const f = cutoffHz(v); return f < 1000 ? `${Math.round(f)} Hz` : `${dec(f / 1000)} kHz`; } },
  { id: 'rev', name: 'Reverb', color: '#b79cf0', synthOnly: false, fmt: (v) => `%${Math.round(v * 100)}` },
  { id: 'vol', name: 'Ses', color: '#f2b134', synthOnly: false, fmt: (v) => `%${Math.round(v * 100)}` },
];

export function autoAt(points, t, fallback = 1) {
  if (!points?.length) return fallback;
  if (t <= points[0].t) return points[0].v;
  for (let i = 0; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1];
    if (t >= q.t) continue;
    if (p.kind === 'step') return p.v;
    const k = (t - p.t) / Math.max(1e-6, q.t - p.t);
    return p.v + (q.v - p.v) * (p.kind === 'line' ? k : (1 - Math.cos(Math.PI * k)) / 2);
  }
  return points[points.length - 1].v;
}

export const cloneAuto = (auto) => auto
  && Object.fromEntries(Object.entries(auto).map(([k, pts]) => [k, pts.map((p) => ({ ...p }))]));

function splitAuto(auto, at) {
  if (!auto) return [undefined, undefined];
  const left = {}, right = {};
  for (const [k, pts] of Object.entries(auto)) {
    if (!pts?.length) continue;
    const midV = autoAt(pts, at, pts[0].v);
    const prev = [...pts].reverse().find((p) => p.t < at - 1e-4);
    const lPts = pts.filter((p) => p.t < at - 1e-4).map((p) => ({ ...p }));
    lPts.push({ t: at, v: midV, kind: prev?.kind || 'smooth' });
    const rPts = pts.filter((p) => p.t > at + 1e-4).map((p) => ({ ...p, t: p.t - at }));
    rPts.unshift({ t: 0, v: midV, kind: prev?.kind || 'smooth' });
    if (lPts.length >= 2) left[k] = lPts;
    if (rPts.length >= 2) right[k] = rPts;
  }
  return [Object.keys(left).length ? left : undefined, Object.keys(right).length ? right : undefined];
}

export const newNoteClip = (start, length, notes = [], auto = undefined) => ({
  id: uid(), start, length, notes, ...(auto ? { auto } : {}),
});
export const newNote = (p, t, d, v = 0.8) => ({ id: uid(), p, t, d, v });
export const cloneNoteClip = (c) => ({
  ...c, id: uid(),
  notes: c.notes.map((n) => ({ ...n, id: uid() })),
  ...(c.auto ? { auto: cloneAuto(c.auto) } : {}),
});
export const clipEnd = (c) => c.start + c.length;
export const barCeil = (b) => Math.max(BAR, Math.ceil(b / BAR - 1e-6) * BAR);

export const synthEnd = (project) => {
  let end = 0;
  for (const t of project.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
};
export const findTrack = (project, id) => project.tracks.find((t) => t.id === id);
export function findNoteClip(project, id) {
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return { track, clip };
  }
  return null;
}

const EPS = 1e-6;
export const isFree = (track, start, length, ignore = new Set()) =>
  start >= -EPS && !track.clips.some((c) => !ignore.has(c.id) && c.start < start + length - EPS && clipEnd(c) > start + EPS);

export function firstFree(track, from, length) {
  let at = Math.max(0, from);
  for (const c of [...track.clips].sort((a, b) => a.start - b.start)) {
    if (c.start < at + length - EPS && clipEnd(c) > at + EPS) at = clipEnd(c);
  }
  return at;
}
export const nextClipStart = (track, clip) =>
  Math.min(Infinity, ...track.clips.filter((c) => c.id !== clip.id && c.start >= clip.start).map((c) => c.start));

export function splitNoteClip(track, clip, at) {
  const [lAuto, rAuto] = splitAuto(clip.auto, at);
  const right = newNoteClip(clip.start + at, clip.length - at,
    clip.notes.filter((n) => n.t >= at - EPS).map((n) => ({ ...n, t: Math.max(0, n.t - at) })), rAuto);
  clip.notes = clip.notes.filter((n) => n.t < at - EPS).map((n) => ({ ...n, d: Math.min(n.d, at - n.t) }));
  if (lAuto) clip.auto = lAuto; else delete clip.auto;
  clip.length = at;
  track.clips.push(right);
  return right;
}

export function placeRecording(track, start, notes) {
  const lastStart = Math.max(...notes.map((n) => n.t));
  const lastEnd = Math.max(...notes.map((n) => n.t + n.d));
  let length = barCeil(lastStart + 0.01);
  if (lastEnd > length + 0.5) length = barCeil(lastEnd);
  let clip = newNoteClip(start, length, notes.map((n) => ({ ...n, d: Math.min(n.d, length - n.t) })));
  const hit = track.clips.filter((c) => c.start < clipEnd(clip) - EPS && clipEnd(c) > start + EPS);
  if (hit.length) {
    const s = Math.min(start, ...hit.map((c) => c.start));
    const e = Math.max(clipEnd(clip), ...hit.map(clipEnd));
    const merged = [clip, ...hit].flatMap((c) =>
      c.notes.filter((n) => n.t < c.length - EPS).map((n) => ({ ...n, t: n.t + c.start - s, d: Math.min(n.d, c.length - n.t) })));
    track.clips = track.clips.filter((c) => !hit.includes(c));
    clip = newNoteClip(s, e - s, merged);
  }
  track.clips.push(clip);
  return clip;
}

export function quantize(notes, grid) {
  return notes.map((n) => ({ ...n, t: Math.round(n.t / grid) * grid, d: Math.max(grid, Math.round(n.d / grid) * grid) }));
}

/* ---------- Birleşik Proje ve Veri Temizleme ---------- */

export const emptyDecks = () => Object.fromEntries(DECKS.map((d) => [d, null]));

export function newProject(name = 'Yeni proje', { starter = true } = {}) {
  const tracks = [];
  if (starter) tracks.push(newTrack('melody', tracks));
  return {
    version: 2, id: uid(), name,
    bpm: 120, master: 1,
    loop: { on: false, start: 0, end: 16 },
    cues: [],
    decks: emptyDecks(),
    tracks,
  };
}

const num = (v, def, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : def);
const str = (v, def, max = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : def);

function normalizeDeck(raw, idFn) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
  const d = upgradeDeck(raw);
  const stems = {};
  for (const [s] of ALL_STEMS) {
    stems[s] = { on: d.stems?.[s]?.on !== false, gain: num(d.stems?.[s]?.gain, 1, 0, 2) };
  }
  const fx = {
    filter: num(d.fx?.filter, 0, -1, 1),
    low: num(d.fx?.low, 0, -18, 6),
    mid: num(d.fx?.mid, 0, -18, 6),
    high: num(d.fx?.high, 0, -18, 6),
    lowKill: d.fx?.lowKill === true,
  };
  const clips = [];
  for (const c of Array.isArray(d.clips) ? d.clips : []) {
    if (!c || typeof c !== 'object') continue;
    const clip = {
      id: idFn(c.id),
      at: num(c.at, 0, -1e5, 1e5),
      in: typeof c.in === 'number' && Number.isFinite(c.in) ? c.in : null,
      out: typeof c.out === 'number' && Number.isFinite(c.out) ? c.out : null,
      fadeIn: num(c.fadeIn, 0, 0, 1e4),
      fadeOut: num(c.fadeOut, 0, 0, 1e4),
    };
    if (c.curves && typeof c.curves === 'object') {
      const cleaned = {};
      for (const [stem] of ALL_STEMS) {
        if (!Array.isArray(c.curves[stem])) continue;
        const pts = c.curves[stem]
          .filter((p) => p && Number.isFinite(p.b) && Number.isFinite(p.v))
          .map((p) => ({ b: p.b, v: clamp(p.v, 0, CURVE_MAX), kind: ['smooth', 'line', 'step'].includes(p.kind) ? p.kind : 'smooth' }))
          .sort((a, b) => a.b - b.b);
        if (pts.length) cleaned[stem] = pts;
      }
      if (Object.keys(cleaned).length) clip.curves = cleaned;
    }
    clips.push(clip);
  }
  return {
    id: d.id,
    fresh: d.fresh === true,
    collapsed: d.collapsed === true,
    mult: num(d.mult, 1, 0.25, 4),
    semi: Math.round(num(d.semi, 0, -12, 12)),
    cents: Math.round(num(d.cents, 0, -100, 100)),
    gain: num(d.gain, 1, 0, 2),
    fx,
    ...(MAIN.includes(d.from) ? { from: d.from } : {}),
    clips: clips.length ? clips : [newAudioClip()],
    stems,
  };
}

export function normalizeTrackList(rawTracks, seen = new Set()) {
  const id = (v) => {
    const ok = typeof v === 'string' && /^[a-z0-9]{1,16}$/.test(v) && !seen.has(v);
    const out = ok ? v : uid();
    seen.add(out);
    return out;
  };
  const tracks = [];
  (Array.isArray(rawTracks) ? rawTracks : []).forEach((t, i) => {
    if (!t || typeof t !== 'object') return;
    const drum = t.type === 'drum';
    const track = {
      id: id(t.id), name: str(t.name, `Kanal ${i + 1}`), type: drum ? 'drum' : 'synth',
      color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : COLORS[i % COLORS.length],
      volume: num(t.volume, 0.8, 0, 1), mute: t.mute === true, solo: t.solo === true, clips: [],
    };
    if (t.source && typeof t.source === 'object' && typeof t.source.stem === 'string') {
      track.source = { songId: String(t.source.songId || ''), stem: t.source.stem, songName: str(t.source.songName, '', 80) };
    }
    if (drum) {
      track.drum = { levels: DRUMS.map((_, j) => num(t.drum?.levels?.[j], 0.8, 0, 1)), rev: num(t.drum?.rev, 0.1, 0, 1) };
    } else {
      track.preset = PRESETS.some((p) => p.id === t.preset) ? t.preset : null;
      track.synth = {};
      for (const p of PARAMS) {
        const v = num(t.synth?.[p.k], p.def, p.min, p.max);
        track.synth[p.k] = p.step ? Math.round(v) : v;
      }
    }
    const [lo, hi] = drum ? [0, DRUMS.length - 1] : [PITCH_MIN, PITCH_MAX];
    for (const c of Array.isArray(t.clips) ? t.clips : []) {
      if (!c || typeof c !== 'object') continue;
      const clip = newNoteClip(num(c.start, 0, 0, 1e5), num(c.length, BAR, 0.25, 16384));
      clip.id = id(c.id);
      for (const n of Array.isArray(c.notes) ? c.notes : []) {
        if (!n || !Number.isFinite(n.p) || !Number.isFinite(n.t) || n.t < 0) continue;
        clip.notes.push({ id: id(n.id), p: Math.round(clamp(n.p, lo, hi)), t: n.t, d: num(n.d, 0.25, 0.01, 16384), v: num(n.v, 0.8, 0.05, 1) });
      }
      if (c.auto && typeof c.auto === 'object') {
        const cleaned = {};
        for (const p of SYNTH_AUTO_PARAMS) {
          if (drum && p.synthOnly) continue;
          if (!Array.isArray(c.auto[p.id])) continue;
          const pts = c.auto[p.id]
            .filter((pt) => pt && Number.isFinite(pt.t) && Number.isFinite(pt.v))
            .map((pt) => ({ t: clamp(pt.t, 0, clip.length), v: clamp(pt.v, 0, 1), kind: ['smooth', 'line', 'step'].includes(pt.kind) ? pt.kind : 'smooth' }))
            .sort((a, b) => a.t - b.t);
          if (pts.length) cleaned[p.id] = pts;
        }
        if (Object.keys(cleaned).length) clip.auto = cleaned;
      }
      clip.start = firstFree(track, clip.start, clip.length);
      track.clips.push(clip);
    }
    tracks.push(track);
  });
  return tracks;
}

/** Hem eski .synt (v1) hem yeni .syntmix (v2) hem de eski mikser.mix kayıtlarını tek projeye çevirir. */
export function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Bu dosya bir Synt Mikser projesi değil.');
  const isSyntV1 = Array.isArray(raw.tracks) && !raw.decks && raw.tempo == null;
  const isLegacyMix = !Array.isArray(raw.tracks) && (raw.tempo != null || raw.a !== undefined || raw.b !== undefined);
  if (!isSyntV1 && !isLegacyMix && !Array.isArray(raw.tracks)) throw new Error('Bu dosya bir Synt Mikser projesi değil.');

  const seen = new Set();
  const id = (v) => {
    const ok = typeof v === 'string' && /^[a-z0-9]{1,16}$/.test(v) && !seen.has(v);
    const out = ok ? v : uid();
    seen.add(out);
    return out;
  };
  const decks = emptyDecks();
  const rawDecks = raw.decks && typeof raw.decks === 'object' ? raw.decks : (isLegacyMix ? raw : {});
  const freeExtra = [...EXTRA];
  for (const d of DECKS) {
    if (!rawDecks[d]) continue;
    const norm = normalizeDeck(rawDecks[d], id);
    if (!norm) continue;
    // Eski projelerde c..f içinde 'from' taşıyan ayrılmış satırlar vardı; onları x1..x6'ya taşı.
    if (MAIN.includes(d) && norm.from) {
      const slot = freeExtra.shift();
      if (slot) decks[slot] = norm;
    } else {
      decks[d] = norm;
    }
  }
  // Eski projelerdeki g, h ek satırlarını da koru
  for (const legacyKey of ['g', 'h']) {
    if (!rawDecks[legacyKey]) continue;
    const norm = normalizeDeck(rawDecks[legacyKey], id);
    const slot = freeExtra.shift();
    if (norm && slot) decks[slot] = norm;
  }
  const start = num(raw.loop?.start, 0, 0, 1e5);
  const cues = (Array.isArray(raw.cues) ? raw.cues : [])
    .filter((c) => c && Number.isFinite(c.beat) && c.beat >= 0)
    .slice(0, 8)
    .map((c, i) => ({
      id: id(c.id),
      beat: c.beat,
      name: str(c.name, `Nokta ${i + 1}`, 24),
      color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : CUE_COLORS[i % CUE_COLORS.length],
    }))
    .sort((a, b) => a.beat - b.beat);
  return {
    version: 2,
    id: id(raw.id),
    name: str(raw.name, isLegacyMix ? 'Mevcut mix' : 'Adsız proje'),
    bpm: num(raw.bpm ?? raw.tempo, 120, 30, 300),
    master: num(raw.master, 1, 0, 1.5),
    loop: {
      on: raw.loop?.on === true,
      start,
      end: num(raw.loop?.end, start + 16, start + 1, 1e5 + 16),
    },
    cues,
    decks,
    tracks: normalizeTrackList(raw.tracks, seen),
  };
}
