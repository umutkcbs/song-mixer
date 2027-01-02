// Ses parçası düzenleme: seçim, pano ve komutlar (böl, kes, kopyala, yapıştır, sil, satıra ayır).
import { EXTRA, carve, mapCurves, newAudioClip, removeClips, setMult, shiftAfter, spansOf, splitDeck } from './model.js';
import { state, on, emit, edit, readyDecks } from './store.js';
import { heardBeat } from './player.js';

const SNAP_KEY = 'mikser.snap';
export const snap = { size: 0 };
try { snap.size = +localStorage.getItem(SNAP_KEY) || 0; } catch { /* gizli pencere */ }
export function setSnap(size) {
  snap.size = size;
  try { localStorage.setItem(SNAP_KEY, size); } catch { /* gizli pencere */ }
}
export const snapTo = (beat, free = false) => (snap.size && !free ? Math.round(beat / snap.size) * snap.size : beat);

/* ---------- Seçim ---------- */

export const selection = new Set();
const allSpans = () => readyDecks().flatMap((x) => spansOf(x.song, x.deck).map((s) => ({ ...x, ...s })));
export const selected = () => allSpans().filter((s) => selection.has(s.clip.id));
export function select(ids, add = false) {
  if (!add) selection.clear();
  for (const id of ids) if (add && selection.has(id)) selection.delete(id); else selection.add(id);
  if (selection.size) {
    state.noteClips.clear();
    state.focus = 'audio';
  }
  emit('select');
}
export const selectAll = () => select(allSpans().map((s) => s.clip.id));
on('change songs project', () => {
  const alive = new Set(allSpans().map((s) => s.clip.id));
  for (const id of selection) if (!alive.has(id)) selection.delete(id);
  emit('select');
});

/* ---------- Pano ---------- */

export let board = null;
on('regrid project', () => { board = null; });
export const pasteBeat = () => board?.at ?? snapTo(heardBeat());
export function clearPasteSpot() { if (board) board.at = null; }

const tell = (text) => emit('toast', text);
export function copy(quiet = false) {
  const spans = selected();
  if (!spans.length) { tell('Önce bir parçaya tıklayıp seç.'); return false; }
  const start = Math.min(...spans.map((s) => s.start)), end = Math.max(...spans.map((s) => s.end));
  board = { length: end - start, at: end, items: spans.map(({ d, song, deck, clip, start: s, end: e }) => (
    { d, song: song.id, mult: deck.mult, in: s - clip.at, out: e - clip.at, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, curves: mapCurves(clip.curves), offset: s - start })) };
  if (!quiet) tell('Kopyalandı. Yapıştırınca hemen arkasına gelir. Başka yere koymak için önce oraya tıkla.');
  emit('select');
  return true;
}
export function cut() {
  const spans = selected();
  if (!copy(true)) return;
  board.at = Math.min(...spans.map((s) => s.start));
  remove();
}
export function paste({ insert = false, at = pasteBeat() } = {}) {
  if (!board) { tell('Pano boş. Önce bir parça kopyala.'); return; }
  const ready = readyDecks();
  const jobs = board.items.map((item) => ({ item, x: ready.find((r) => r.d === item.d && r.song.id === item.song) ?? ready.find((r) => r.song.id === item.song) })).filter((j) => j.x);
  if (!jobs.length) { tell('Kopyaladığın şarkı artık mix’te değil.'); return; }
  const ratio = ({ item, x }) => x.deck.mult / item.mult, length = board.length * Math.max(...jobs.map(ratio));
  const made = new Set();
  edit(() => {
    const decks = new Set(jobs.map((j) => j.x));
    if (insert) for (const { song, deck } of decks) { splitDeck(song, deck, at); shiftAfter(song, deck, at, length); }
    for (const job of jobs) {
      const { item, x: { deck } } = job, r = ratio(job);
      const clip = { ...newAudioClip(at + (item.offset - item.in) * r), in: item.in * r, out: item.out * r, fadeIn: item.fadeIn * r, fadeOut: item.fadeOut * r, curves: mapCurves(item.curves, (b) => b * r) };
      deck.clips.push(clip);
      made.add(clip.id);
    }
    for (const { song, deck } of decks) carve(song, deck, made);
  });
  board.at = at + length;
  select(made);
}
export function duplicate() { if (copy(true)) paste(); }

export function remove(close = false) {
  const spans = selected();
  if (!spans.length) { tell('Önce silmek istediğin parçaya tıkla.'); return; }
  const ids = new Set(spans.map((s) => s.clip.id));
  edit(() => { for (const { song, deck } of readyDecks()) removeClips(song, deck, ids, close); });
}

export function split(at = snapTo(heardBeat())) {
  const under = allSpans().filter((s) => at > s.start + 0.02 && at < s.end - 0.02);
  if (!under.length) { tell('Bölmek istediğin yere tıkla, sonra Böl’e bas.'); return false; }
  const chosen = under.filter((s) => selection.has(s.clip.id)), only = new Set((chosen.length ? chosen : under).map((s) => s.clip.id));
  const made = [];
  edit(() => { for (const { song, deck } of readyDecks()) made.push(...splitDeck(song, deck, at, only)); });
  select(made);
  return true;
}

export function limitMove(spans, by) {
  const least = Math.max(...spans.map((s) => (s.clip.in == null ? 1 - s.end : -s.start)));
  return by >= least ? by : snap.size ? Math.ceil(least / snap.size - 1e-6) * snap.size : least;
}
export function moveBy(d, by, whole = false) {
  const x = readyDecks().find((r) => r.d === d);
  if (!x) return;
  const all = spansOf(x.song, x.deck), picked = all.filter((s) => selection.has(s.clip.id));
  const move = whole || !picked.length ? all : picked;
  if (!move.length) return;
  edit(() => {
    const step = limitMove(move, by);
    for (const { clip } of move) clip.at += step;
    carve(x.song, x.deck, new Set(move.map((s) => s.clip.id)));
  });
}

/* ---------- Fade ---------- */

export function setFade(sides, beats) {
  const spans = selected();
  if (!spans.length) { tell('Önce bir parçaya tıklayıp seç.'); return; }
  edit(() => {
    for (const { clip, start, end } of spans) {
      for (const side of sides) {
        const other = side === 'fadeIn' ? 'fadeOut' : 'fadeIn';
        clip[side] = Math.max(0, Math.min(beats, end - start - (sides.includes(other) ? 0 : clip[other])));
      }
    }
  });
}

/* ---------- Ek satırlar ---------- */

export function extract() {
  const spans = selected();
  if (!spans.length) { tell('Önce yeni satıra almak istediğin parçaya tıkla.'); return; }
  const groups = readyDecks().map((x) => ({ ...x, ids: new Set(spans.filter((s) => s.d === x.d).map((s) => s.clip.id)) }))
    .filter((x) => x.ids.size && x.ids.size < x.deck.clips.length);
  if (!groups.length) { tell('Bu satırda ayrılacak başka parça yok. Önce Böl ile kes, sonra bir parçayı seç.'); return; }
  const free = EXTRA.filter((d) => !state.project.decks[d]);
  if (free.length < groups.length) { tell(`En çok ${EXTRA.length} ek satır açılabilir.`); return; }
  const made = [];
  edit((p) => {
    for (const { d, deck, ids } of groups) {
      const { clips, ...rest } = deck, slot = free.shift();
      p.decks[slot] = { ...structuredClone(rest), from: deck.from ?? d, clips: clips.filter((c) => ids.has(c.id)) };
      deck.clips = clips.filter((c) => !ids.has(c.id));
      made.push(slot);
    }
  });
  emit('extracted', made);
}
export function homeOf(d) {
  const ready = readyDecks(), row = ready.find((x) => x.d === d);
  return row && ready.find((x) => x.d === row.deck.from && x.song.id === row.song.id);
}
export function mergeBack(d) {
  const home = homeOf(d);
  if (!home) return;
  edit((p) => {
    const row = p.decks[d];
    setMult(home.song, row, home.deck.mult);
    home.deck.clips.push(...row.clips);
    carve(home.song, home.deck, new Set(row.clips.map((c) => c.id)));
    p.decks[d] = null;
  });
}
