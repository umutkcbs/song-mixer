// Mix durumu, geri alma, tarayıcıda saklama ve şarkı kitaplığının sunucudaki karşılığı.
import { DECKS, EXTRA, MAIN, autoMix, isEdited, matchKeys, newDeck, remapDeck, setMult, soloMix, syncMult, upgradeDeck } from './model.js';

/* ---------- Olaylar ---------- */

const listeners = {};
export const on = (events, fn) => events.split(' ').forEach((e) => (listeners[e] ??= []).push(fn));
export const emit = (event, data) => (listeners[event] || []).forEach((fn) => fn(data));

/* ---------- Durum ---------- */

const KEY = 'mikser.mix';
const blank = () => ({ tempo: 120, mode: 'ab', master: 1, a: null, b: null });
export const songs = new Map();
export const peaks = new Map(); // şarkı -> { vokal, davul... : Uint8Array, max }
export const state = { mix: blank(), offline: false };

export const deckSong = (d) => songs.get(state.mix[d]?.id);
/** Çalınabilir durumdaki { d, deck, song } listesi. */
export const readyDecks = () => DECKS.map((d) => ({ d, deck: state.mix[d], song: deckSong(d) }))
  .filter((x) => x.song?.status === 'ready' && !x.deck.fresh);
/** Ek satırlar dışındaki iki şarkı. */
export const mainDecks = () => readyDecks().filter((x) => MAIN.includes(x.d));

const undoStack = [], redoStack = [];
let before = null;
/** Sürükleme gibi uzun değişiklikler: beginEdit ... commitEdit. Tek adımlık işler: edit(fn). */
export const beginEdit = () => { before ??= JSON.stringify(state.mix); };
export function commitEdit() {
  if (before == null) return;
  const prev = before;
  before = null;
  for (const d of EXTRA) if (state.mix[d] && !state.mix[d].clips.length) state.mix[d] = null; // parçası kalmayan ek satır kapanır
  if (prev === JSON.stringify(state.mix)) return;
  undoStack.push(prev);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  changed();
}
export function edit(fn) { beginEdit(); fn(state.mix); commitEdit(); }
function travel(from, to) {
  if (before != null || !from.length) return;
  to.push(JSON.stringify(state.mix));
  state.mix = JSON.parse(from.pop());
  for (const d of DECKS) if (state.mix[d] && !songs.has(state.mix[d].id)) state.mix[d] = null; // bu arada silinmiş
  changed();
}
export const undo = () => travel(undoStack, redoStack);
export const redo = () => travel(redoStack, undoStack);
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

function changed() {
  try { localStorage.setItem(KEY, JSON.stringify(state.mix)); } catch { /* gizli pencere */ }
  emit('change');
}

/* ---------- Sunucu ---------- */

export async function api(path, options = {}) {
  let res;
  try { res = await fetch(`/api/${path}`, options); } catch { throw new Error('Mikser’e ulaşılamıyor. Açtığın siyah pencere kapandıysa baslat.bat ile yeniden aç.'); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Beklenmedik bir hata oldu.');
  return res;
}
const json = async (path, options) => (await api(path, options)).json();
const busy = (s) => s.status !== 'ready' && s.status !== 'error';

let timer;
/** Kitaplığı yeniler; işlenen şarkı varsa bitene kadar sürer. */
export async function refresh() {
  clearTimeout(timer);
  let list;
  try { list = await json('songs'); state.offline = false; } catch (err) {
    if (!state.offline) emit('toast', err.message);
    state.offline = true;
    timer = setTimeout(refresh, 3000);
    return;
  }
  songs.clear();
  for (const s of list) songs.set(s.id, s);
  for (const d of DECKS) if (state.mix[d] && !songs.has(state.mix[d].id)) state.mix[d] = null;
  await Promise.all([...new Set(DECKS.map((d) => deckSong(d)))].filter((s) => s?.status === 'ready' && !peaks.has(s.id)).map(loadPeaks));
  settle();
  emit('songs');
  if (list.some(busy)) timer = setTimeout(refresh, 700);
}

async function loadPeaks(song) {
  const all = new Uint8Array(await (await api(`songs/${song.id}/peaks`)).arrayBuffer());
  const n = all.length / 4;
  const set = Object.fromEntries(['vocals', 'drums', 'bass', 'other'].map((s, i) => [s, all.subarray(i * n, (i + 1) * n)]));
  set.max = Math.max(1, all.reduce((m, v) => Math.max(m, v), 0));
  peaks.set(song.id, set);
}

/** Yeni konan şarkı hazır olduysa mix'e yerleştirir: tekse baştan çalar, ikisi de varsa eşler. */
function settle() {
  const main = MAIN.filter((d) => deckSong(d)?.status === 'ready' && peaks.has(state.mix[d].id));
  if (!main.some((d) => state.mix[d].fresh)) return;
  edit((mix) => arrange(mix, main, mix.mode, true));
  emit('placed');
}
/** Ek satırın ayrıldığı şarkı hâlâ yerindeyse onun ayarları. */
const parentOf = (mix, d) => { const p = mix[mix[d].from]; return p?.id === mix[d].id ? p : null; };
/** `main` şarkılarını eşler. `keep`: kesilmiş şarkıların parçaları ve ek satırlar kalır, yoksa hepsi sıfırlanır. */
function arrange(mix, main, mode, keep) {
  const kept = keep ? main.filter((d) => isEdited(mix[d])).map((d) => [d, mix[d].clips, mix[d].mult]) : [];
  if (main.length === 2) autoMix(mix, songs, mode); else soloMix(mix, songs, main[0]);
  for (const [d, clips, was] of kept) {
    const { mult } = mix[d];
    Object.assign(mix[d], { clips, mult: was });
    setMult(songs.get(mix[d].id), mix[d], mult);
  }
  for (const d of EXTRA) if (mix[d]) {
    if (!keep) { mix[d] = null; continue; }
    const song = songs.get(mix[d].id), parent = parentOf(mix, d);
    setMult(song, mix[d], parent?.mult ?? syncMult(song, mix.tempo));
    if (parent) Object.assign(mix[d], { semi: parent.semi, cents: parent.cents });
  }
}

export async function setSong(d, id) {
  edit((mix) => { mix[d] = newDeck(id); });
  await refresh();
}
export async function upload(d, file) {
  emit('toast', `“${file.name}” alınıyor…`);
  const song = await json(`songs?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
  await setSong(d, song.id);
}
export async function removeSong(id) {
  await api(`songs/${id}`, { method: 'DELETE' });
  peaks.delete(id);
  await refresh();
  changed();
}
/** Vuruş ızgarası değişti: mix'teki ve geri alma geçmişindeki parçalar yeni sayıma çevrilir. */
function regrid(was, now) {
  songs.set(now.id, now);
  const fix = (mix) => { for (const d of DECKS) if (mix[d]?.id === now.id) remapDeck(was, now, mix[d]); return mix; };
  fix(state.mix);
  for (const stack of [undoStack, redoStack]) stack.forEach((text, i) => { stack[i] = JSON.stringify(fix(JSON.parse(text))); });
  emit('regrid');
}
export async function fixSong(id, body) {
  const was = songs.get(id), song = await json(`songs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
  if (body.bpm) regrid(was, song); else songs.set(id, song);
}
/** Vuruşları ve tonu ayrılmış kanallardan yeniden bulur; elle yapılan düzeltmeler silinir. */
export async function detectSong(id) {
  const was = songs.get(id);
  regrid(was, await json(`songs/${id}/detect`, { method: 'POST' }));
}
/** Baştan eşler. `keep`: kesilip düzenlenmiş şarkının parçaları olduğu gibi kalır, yalnızca tempo, ton ve ses eşlenir. */
export function match(mode = state.mix.mode, keep = false) {
  const main = mainDecks().map((x) => x.d);
  if (!main.length) return;
  edit((mix) => arrange(mix, main, mode, keep));
  emit('placed');
}

/** Şarkının tonu elle düzeltildi: yalnızca tonlar yeniden eşlenir, hız ve yer değişmez. */
export function retune() {
  if (mainDecks().length === 2) edit((mix) => {
    matchKeys(mix, songs);
    for (const d of EXTRA) if (mix[d]) { const p = parentOf(mix, d); if (p) Object.assign(mix[d], { semi: p.semi, cents: p.cents }); }
  });
  emit('change');
}

export async function start() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved) state.mix = { ...blank(), ...saved, a: upgradeDeck(saved.a), b: upgradeDeck(saved.b) };
  } catch { /* bozuk kayıt: boş başla */ }
  await refresh();
}
