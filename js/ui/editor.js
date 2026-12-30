// Blok düzenleyici: synthesizer kanalında piano roll, davul kanalında (uzun bloklarda sayfalı) 16 adımlı ızgara.
import {
  BAR, DRUMS, PIANO_KEYS, PITCH_MIN, PITCH_MAX, clamp, clipEnd, inScale, isBlack,
  newNote, nextClipStart, noteName, octaveOf, quantize, snapToScale, uid,
} from '../model.js';
import { state, prefs, activeScale, on, emit, edit, beginEdit, commitEdit, openClip } from '../store.js';
import { player, heardBeat, seek, preview, live, applyLevels } from '../player.js';
import { $, h, btn, menu, drag, edgeScroll, follower } from './dom.js';
import { closeEditor } from './synth-lanes.js';

const KEYW = 104, ROW = 18;
const GRIDS = [[1, '1/4'], [0.5, '1/8'], [0.25, '1/16'], [0.125, '1/32'], [0, 'Serbest']];
const DRUM_PAGE_BARS = 8; // uzun davul bloklarında sayfa başına ölçü sayısı (en fazla 128 adım = hızlı DOM)
const STEP = 0.25;

let ppb = 72, grid = 0.25, lastLen = 1;
let clipboard = null;
let builtFor = null;
let drumPage = 0;

/* ---------- Düzenleyici üst çubuğu ---------- */

function transposeNotes(semi) {
  const { track, clip } = openClip();
  if (track.type === 'drum' || !clip.notes.length) return;
  const targets = state.notes.size ? clip.notes.filter((n) => state.notes.has(n.id)) : clip.notes;
  if (!targets.length) return;
  edit(() => {
    for (const n of targets) n.p = clamp(n.p + semi, PITCH_MIN, PITCH_MAX);
  });
  preview(track, targets[0].p);
}

function loopThisClip() {
  const { clip } = openClip();
  edit((p) => {
    const same = p.loop.on && Math.abs(p.loop.start - clip.start) < 1e-4 && Math.abs(p.loop.end - clipEnd(clip)) < 1e-4;
    if (same) { p.loop.on = false; return; }
    p.loop.on = true;
    p.loop.start = clip.start;
    p.loop.end = clipEnd(clip);
  });
}

function renderBar() {
  const open = openClip();
  if (!open) return;
  const { track, clip } = open;
  const drum = track.type === 'drum', bars = clip.length / BAR, n = state.notes.size;
  const max = nextClipStart(track, clip) - clip.start;
  const totalPages = drum ? Math.max(1, Math.ceil(clip.length / (DRUM_PAGE_BARS * BAR) - 1e-6)) : 1;
  drumPage = clamp(drumPage, 0, totalPages - 1);
  const loopActive = state.project.loop.on && Math.abs(state.project.loop.start - clip.start) < 1e-4 && Math.abs(state.project.loop.end - clipEnd(clip)) < 1e-4;

  const resize = (d) => edit(() => {
    const c = openClip().clip;
    c.length = clamp(d > 0 ? Math.floor(c.length / BAR) * BAR + BAR : Math.ceil(c.length / BAR) * BAR - BAR, Math.min(BAR, c.length), max);
  });
  const sel = h('select', { 'aria-label': 'Izgara', title: 'Notalar bu aralıklara oturur', onchange: () => { grid = +sel.value; sel.blur(); paintGrid(); } }, GRIDS.map(([v, t]) => h('option', { value: v, selected: v === grid }, t)));

  const pageFrom = drumPage * DRUM_PAGE_BARS + 1;
  const pageTo = Math.min(Math.ceil(bars), (drumPage + 1) * DRUM_PAGE_BARS);

  $('#editor-bar').replaceChildren(...[
    btn({ icon: 'back', text: 'Çizelgeye dön', label: 'Zaman çizelgesine dön (Esc)', cls: 'on-screen strong', onclick: closeEditor }),
    h('strong', { class: 'crumb', style: { '--c': track.color } }, `${track.name} · ${Math.floor(clip.start / BAR) + 1}. ölçü (${clip.notes.length} nota)`),
    btn({ text: 'Solo', label: 'Yalnızca bu kanalı dinle', cls: 'on-screen', 'aria-pressed': String(track.solo), onclick: () => { edit(() => { openClip().track.solo = !openClip().track.solo; }); applyLevels(); } }),
    btn({ icon: 'loop', text: 'Bloğu döndür', label: 'Döngüyü bu bloğa ayarla', cls: 'on-screen', 'aria-pressed': String(loopActive), onclick: loopThisClip }),
    !drum && h('div', { class: 'cluster' },
      btn({ icon: 'magnet', text: 'Hizala', label: n ? 'Seçili notaları ızgaraya oturt' : 'Bütün notaları ızgaraya oturt', cls: 'on-screen', disabled: !clip.notes.length || !grid, onclick: alignNotes }),
      btn({ text: 'Ton', icon: 'down', cls: 'on-screen', disabled: !clip.notes.length, label: 'Notaları transpoze et (oktav veya yarım ses kaydır)', onclick: (e) => menu(e.currentTarget, [
        { label: '+1 oktav (+12)', action: () => transposeNotes(12) },
        { label: '+1 yarım ses', action: () => transposeNotes(1) },
        { label: '−1 yarım ses', action: () => transposeNotes(-1) },
        { label: '−1 oktav (−12)', action: () => transposeNotes(-12) },
      ]) }),
      btn({ icon: 'trash', text: 'Sil', label: 'Seçili notaları sil (⌫)', cls: 'on-screen', disabled: !n, onclick: deleteNotes })),
    drum && totalPages > 1 && h('div', { class: 'cluster', role: 'group', 'aria-label': 'Ölçü sayfası' },
      btn({ icon: 'left', label: 'Önceki ölçüler', cls: 'on-screen', disabled: drumPage <= 0, onclick: () => { drumPage--; renderSteps(true); renderBar(); } }),
      h('output', { class: 'num' }, `${pageFrom}–${pageTo}. ölçü`),
      btn({ icon: 'right', label: 'Sonraki ölçüler', cls: 'on-screen', disabled: drumPage >= totalPages - 1, onclick: () => { drumPage++; renderSteps(true); renderBar(); } })),
    h('span', { class: 'spacer' }),
    h('div', { class: 'cluster', role: 'group', 'aria-label': 'Blok uzunluğu' },
      btn({ icon: 'minus', label: 'Bloğu bir ölçü kısalt', cls: 'on-screen', disabled: clip.length <= BAR, onclick: () => resize(-1) }),
      h('output', { class: 'num' }, `${String(+bars.toFixed(2)).replace('.', ',')} ölçü`),
      btn({ icon: 'plus', label: max <= clip.length ? 'Uzatmak için sağda boş yer yok' : 'Bloğu bir ölçü uzat', cls: 'on-screen', disabled: max <= clip.length, onclick: () => resize(1) })),
    !drum && h('label', { class: 'cluster' }, 'Izgara', sel),
    !drum && h('div', { class: 'cluster' },
      btn({ icon: 'minus', label: 'Uzaklaş', cls: 'on-screen', onclick: () => zoom(1 / 1.35) }),
      btn({ icon: 'plus', label: 'Yakınlaş', cls: 'on-screen', onclick: () => zoom(1.35) })),
  ].filter(Boolean));
}

/* ---------- Piano roll ---------- */

const editorView = $('#editor-view');
const roll = $('#roll');
const ruler = h('div', { class: 'ruler' });
const keyCol = h('div', { class: 'roll-keys' });
const area = h('div', { class: 'roll-area' });
const head = h('div', { class: 'playhead' });
const arrow = h('div', { class: 'arrow' });
const marquee = h('div', { class: 'marquee', hidden: true });
const inner = h('div', { class: 'roll-inner', style: { '--head': `${KEYW}px`, '--rowh': `${ROW}px` } },
  h('div', { class: 'ruler-row' }, h('div', { class: 'corner' }), ruler), h('div', { class: 'roll-body' }, keyCol, area), head);
area.append(marquee);
roll.append(inner);
const noteEls = new Map(), rowKeys = new Map();

area.style.setProperty('--stripes', `linear-gradient(to bottom, ${Array.from({ length: 12 }, (_, i) => {
  const p = PITCH_MAX - i, c = isBlack(p) ? 'var(--row-dark)' : 'var(--row-light)';
  return `${c} ${i * ROW}px ${(i + 1) * ROW - 1}px, ${p % 12 === 0 ? 'var(--row-c)' : 'var(--row-line)'} ${(i + 1) * ROW - 1}px ${(i + 1) * ROW}px`;
}).join(',')})`);
area.style.setProperty('--octave', `${ROW * 12}px`);

function buildRollKeys() {
  rowKeys.clear();
  const sc = activeScale(), hasScale = sc.mode !== 'off';
  keyCol.replaceChildren(...Array.from({ length: PITCH_MAX - PITCH_MIN + 1 }, (_, i) => {
    const p = PITCH_MAX - i, key = PIANO_KEYS.find((k) => prefs.base + k.offset === p);
    const inSc = hasScale && inScale(p, sc.root, sc.mode);
    const tonic = hasScale && (((p - sc.root) % 12) + 12) % 12 === 0;
    const cls = `rk ${isBlack(p) ? 'sharp' : 'natural'}${inSc ? ' in-scale' : ''}${tonic ? ' tonic' : ''}${hasScale && !inSc ? ' out-scale' : ''}`;
    const el = h('div', { class: cls, data: { p } }, h('span', {}, noteName(p, prefs.names), p % 12 === 0 && ` ${octaveOf(p)}`), key && h('kbd', {}, key.label));
    rowKeys.set(p, el);
    return el;
  }));
}

function paintGrid() {
  const open = openClip();
  if (!open) return;
  const { clip } = open;
  inner.style.setProperty('--ppb', `${ppb}px`);
  inner.style.setProperty('--beats', clip.length);
  inner.style.setProperty('--off', -(clip.start % BAR));
  let g = grid || 0.25;
  while (g * ppb < 9) g *= 2;
  inner.style.setProperty('--grid', g);
}

function placeNote(el, n, length) {
  el.style.setProperty('--x', n.t);
  el.style.setProperty('--w', Math.min(n.d, length - n.t));
  el.style.setProperty('--row', PITCH_MAX - n.p);
  if (el._p !== n.p || el._lang !== prefs.names) { el.firstChild.textContent = noteName(n.p, prefs.names); el._p = n.p; el._lang = prefs.names; }
}

function renderRoll() {
  const { clip } = openClip();
  paintGrid();
  const bars = Math.ceil((clip.start % BAR + clip.length) / BAR), first = Math.floor(clip.start / BAR);
  const barEvery = ppb * BAR < 34 ? Math.ceil(34 / (ppb * BAR)) : 1;
  const marks = [];
  for (let i = 0; i < bars; i += barEvery) marks.push(h('span', { style: { '--i': (first + i) * BAR - clip.start } }, String(first + i + 1)));
  ruler.replaceChildren(...marks, arrow);
  const alive = new Set();
  for (const n of clip.notes) {
    if (n.t >= clip.length) continue;
    alive.add(n.id);
    let el = noteEls.get(n.id);
    if (!el) { el = h('div', { class: 'note', data: { note: n.id } }, h('span'), h('i')); noteEls.set(n.id, el); area.append(el); }
    placeNote(el, n, clip.length);
    el.classList.toggle('selected', state.notes.has(n.id));
  }
  for (const [id, el] of noteEls) if (!alive.has(id)) { el.remove(); noteEls.delete(id); }
}

function scrollToNotes() {
  const { clip } = openClip();
  const vis = clip.notes.filter((n) => n.t < clip.length);
  const ps = vis.map((n) => n.p);
  const mid = ps.length ? (Math.min(...ps) + Math.max(...ps)) / 2 : prefs.base + 14;
  roll.scrollTop = (PITCH_MAX - mid) * ROW - (roll.clientHeight - 24) / 2;
  const firstT = vis.length ? Math.min(...vis.map((n) => n.t)) : 0;
  roll.scrollLeft = Math.max(0, firstT * ppb - 32);
}

function fitZoom() { ppb = clamp((roll.clientWidth - KEYW - 40) / openClip().clip.length, 44, 160); }

function zoom(f, atClientX) {
  const box = roll.getBoundingClientRect(), x = (atClientX ?? box.left + KEYW) - box.left - KEYW, beat = (roll.scrollLeft + x) / ppb;
  ppb = clamp(ppb * f, 12, 400);
  paintGrid();
  roll.scrollLeft = beat * ppb - x;
}
roll.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  zoom(Math.exp(-e.deltaY * 0.01), e.clientX);
}, { passive: false });

const beatOf = (e) => (e.clientX - area.getBoundingClientRect().left) / ppb;
const pitchOf = (e) => {
  const raw = clamp(PITCH_MAX - Math.floor((e.clientY - area.getBoundingClientRect().top) / ROW), PITCH_MIN, PITCH_MAX);
  const sc = activeScale();
  return prefs.scaleLock && sc.mode !== 'off' ? snapToScale(raw, sc.root, sc.mode) : raw;
};
const snap = (b) => (grid ? Math.round(b / grid) * grid : b);
const minLen = () => grid || 0.05;
const setNotes = (ids) => { state.notes.clear(); ids.forEach((id) => state.notes.add(id)); emit('select'); };
const pickedNotes = () => openClip().clip.notes.filter((n) => state.notes.has(n.id));

roll.addEventListener('contextmenu', (e) => e.preventDefault());
ruler.addEventListener('pointerdown', (e) => {
  const go = (ev) => { const { clip } = openClip(); seek(clip.start + clamp(snap(beatOf(ev)), 0, clip.length - 0.01)); };
  go(e);
  drag(e, { move: go });
});
keyCol.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.rk');
  if (el) { e.preventDefault(); preview(openClip().track, +el.dataset.p); }
});

area.addEventListener('pointerdown', (e) => {
  const { track, clip } = openClip();
  const el = e.target.closest('.note'), note = el && clip.notes.find((n) => n.id === el.dataset.note);
  if (e.button === 2 || (e.button === 0 && e.ctrlKey)) { erase(e, clip); return; }
  if (e.button) return;
  if (!note && e.shiftKey) { lasso(e); return; }
  if (!note) { addNote(e, track, clip); return; }
  if (e.shiftKey) { if (state.notes.has(note.id)) state.notes.delete(note.id); else state.notes.add(note.id); emit('select'); return; }
  if (!state.notes.has(note.id)) setNotes([note.id]);
  const items = pickedNotes().map((n) => ({ n, t: n.t, d: n.d, p: n.p }));
  const main = items.find((x) => x.n === note), from = beatOf(e), row = pitchOf(e);
  const place = () => { for (const { n } of items) placeNote(noteEls.get(n.id), n, clip.length); };

  if (e.target.tagName === 'I') {
    drag(e, {
      move: (ev) => {
        beginEdit(); edgeScroll(roll, ev, KEYW);
        const dd = Math.max(minLen(), snap(main.t + main.d + beatOf(ev) - from) - main.t) - main.d;
        for (const x of items) x.n.d = clamp(x.d + dd, Math.min(minLen(), clip.length - x.t), clip.length - x.t);
        lastLen = main.n.d;
        place();
      },
      up: commitEdit,
    });
    return;
  }
  preview(track, note.p);
  drag(e, {
    move: (ev) => {
      beginEdit(); edgeScroll(roll, ev, KEYW);
      const dt = clamp(snap(main.t + beatOf(ev) - from) - main.t, -Math.min(...items.map((x) => x.t)), Math.min(...items.map((x) => clip.length - x.t - Math.min(x.d, minLen()))));
      const dp = clamp(pitchOf(ev) - row, PITCH_MIN - Math.min(...items.map((x) => x.p)), PITCH_MAX - Math.max(...items.map((x) => x.p)));
      const was = note.p;
      for (const x of items) { x.n.t = x.t + dt; x.n.p = x.p + dp; }
      if (note.p !== was) preview(track, note.p);
      place();
    },
    up: (ev, moved) => { if (moved) commitEdit(); else { lastLen = note.d; if (items.length > 1) setNotes([note.id]); } },
  });
});

function addNote(e, track, clip) {
  const g = grid || 0.0001;
  const t = Math.floor(beatOf(e) / g + 1e-6) * g;
  if (t < 0 || t >= clip.length) return;
  const n = newNote(pitchOf(e), t, Math.min(lastLen, clip.length - t));
  beginEdit();
  clip.notes.push(n);
  state.notes.clear(); state.notes.add(n.id);
  preview(track, n.p);
  renderRoll();
  drag(e, {
    threshold: 5,
    move: (ev) => {
      beginEdit(); edgeScroll(roll, ev, KEYW);
      const x = beatOf(ev), end = grid ? Math.ceil(x / grid) * grid : x;
      n.d = clamp(end - t, Math.min(minLen(), clip.length - t), clip.length - t);
      lastLen = n.d;
      placeNote(noteEls.get(n.id), n, clip.length);
    },
    up: commitEdit,
  });
}

function erase(e, clip) {
  const hit = (ev) => {
    const id = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.note')?.dataset.note;
    if (!id) return;
    beginEdit();
    clip.notes = clip.notes.filter((n) => n.id !== id);
    renderRoll();
  };
  hit(e);
  drag(e, { move: hit, up: commitEdit });
}

function lasso(e) {
  const base = () => area.getBoundingClientRect();
  const x0 = e.clientX - base().left, y0 = e.clientY - base().top, keep = new Set(state.notes);
  drag(e, {
    move: (ev) => {
      edgeScroll(roll, ev, KEYW);
      const x1 = ev.clientX - base().left, y1 = ev.clientY - base().top;
      marquee.hidden = false;
      Object.assign(marquee.style, { left: `${Math.min(x0, x1)}px`, top: `${Math.min(y0, y1)}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
      const m = marquee.getBoundingClientRect(), ids = new Set(keep);
      for (const [id, el] of noteEls) { const r = el.getBoundingClientRect(); if (r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top) ids.add(id); }
      setNotes(ids);
    },
    up: () => { marquee.hidden = true; },
  });
}

/* ---------- Klavye komutları ---------- */

export function deleteNotes() {
  if (!state.notes.size) return;
  edit(() => { const { clip } = openClip(); clip.notes = clip.notes.filter((n) => !state.notes.has(n.id)); });
}
function alignNotes() {
  edit(() => {
    const { clip } = openClip(), all = !state.notes.size;
    clip.notes = clip.notes.map((n) => {
      if (!all && !state.notes.has(n.id)) return n;
      const q = quantize([n], grid)[0];
      q.t = Math.min(q.t, clip.length - minLen());
      return q;
    });
  });
}
export function nudge(dt, dp) {
  if (state.view !== 'clip' || !state.notes.size || openClip().track.type === 'drum') return false;
  const { track, clip } = openClip(), list = pickedNotes(), step = grid || 0.25;
  if (list.some((n) => n.t + dt * step < 0 || n.t + dt * step >= clip.length || n.p + dp < PITCH_MIN || n.p + dp > PITCH_MAX)) return true;
  edit(() => { for (const n of list) { n.t += dt * step; n.p += dp; } });
  if (dp) preview(track, list[0].p);
  return true;
}
export function selectAllNotes() { if (openClip().track.type !== 'drum') setNotes(openClip().clip.notes.map((n) => n.id)); }
export function copyNotes() {
  const list = pickedNotes();
  if (list.length) clipboard = list.map((n) => ({ ...n }));
}
export function pasteNotes(list = clipboard, at = null) {
  const { track, clip } = openClip();
  if (!list?.length || track.type === 'drum') return;
  const from = Math.min(...list.map((n) => n.t));
  const g = grid || 0.25;
  const to = at ?? clamp(Math.floor((player.pos - clip.start) / g + 1e-6) * g, 0, clip.length);
  const fresh = list.map((n) => ({ ...n, id: uid(), t: n.t - from + to })).filter((n) => n.t < clip.length);
  if (!fresh.length) { emit('toast', 'Blokta yer kalmadı. Yukarıdan ölçü ekleyerek uzatabilirsin.'); return; }
  edit(() => { openClip().clip.notes.push(...fresh.map((n) => ({ ...n, d: Math.min(n.d, clip.length - n.t) }))); });
  setNotes(fresh.map((n) => n.id));
}
export function duplicateNotes() {
  const list = pickedNotes();
  if (!list.length) return;
  const g = grid || 0.25, from = Math.min(...list.map((n) => n.t)), end = Math.max(...list.map((n) => n.t + n.d));
  pasteNotes(list, from + Math.ceil((end - from) / g - 1e-6) * g);
}

/* ---------- Davul adımları (uzun bloklarda sayfalı) ---------- */

const steps = $('#steps');
let cells = [];
let stepNow = -1;
let builtPageKey = '';

const pageOffsetSteps = () => drumPage * DRUM_PAGE_BARS * 16;

function buildSteps(startStep, count, clipStartBar) {
  cells = DRUMS.map(() => []);
  steps.replaceChildren(h('div', { class: 'steps-inner', style: { '--count': count } },
    h('div', { class: 'step-row marks' }, h('div', { class: 'step-name' }), Array.from({ length: count }, (_, i) => {
      const abs = startStep + i;
      const barNum = clipStartBar + Math.floor(abs / 16) + 1;
      const el = h('span', { class: abs % 4 ? '' : 'beat', title: 'Bu vuruşa git' }, abs % 16 === 0 ? `${barNum}. ölçü` : abs % 4 === 0 ? String((abs % 16) / 4 + 1) : '');
      el.addEventListener('pointerdown', () => { const open = openClip(); if (open) seek(open.clip.start + abs * STEP); });
      return el;
    })),
    DRUMS.map((d, row) => h('div', { class: 'step-row' },
      h('button', { type: 'button', class: 'step-name', title: `${d.name} sesini dinle`, onclick: () => preview(openClip().track, row) }, h('kbd', {}, d.label), d.name),
      Array.from({ length: count }, (_, i) => {
        const abs = startStep + i;
        const el = h('button', { type: 'button', class: `step ${i % 8 < 4 ? 'a' : 'b'} ${i % 4 ? '' : 'beat'}`, 'aria-label': `${d.name}, adım ${abs + 1}`, data: { row, step: i, abs } });
        cells[row][i] = el;
        return el;
      })))));
}

function renderSteps(force = false) {
  const { clip } = openClip();
  const totalSteps = Math.max(1, Math.ceil(clip.length / STEP - 1e-6));
  const startStep = Math.min(pageOffsetSteps(), Math.max(0, totalSteps - 1));
  const count = Math.min(DRUM_PAGE_BARS * 16, totalSteps - startStep);
  const clipStartBar = Math.floor(clip.start / BAR);
  const key = `${clip.id}/${startStep}/${count}/${clipStartBar}`;
  if (force || builtPageKey !== key || !steps.childElementCount) {
    builtPageKey = key;
    stepNow = -1;
    buildSteps(startStep, count, clipStartBar);
  }
  const onCells = new Set();
  for (const n of clip.notes) {
    if (n.t >= clip.length) continue;
    const abs = Math.min(totalSteps - 1, Math.round(n.t / STEP));
    if (abs >= startStep && abs < startStep + count) onCells.add(`${n.p}/${abs - startStep}`);
  }
  cells.forEach((r, row) => r.forEach((el, i) => el.setAttribute('aria-pressed', String(onCells.has(`${row}/${i}`)))));
}

function setStep(row, i, on) {
  const { track, clip } = openClip();
  const abs = pageOffsetSteps() + i;
  const totalSteps = Math.max(1, Math.ceil(clip.length / STEP - 1e-6));
  const has = clip.notes.some((n) => n.p === row && n.t < clip.length && Math.min(totalSteps - 1, Math.round(n.t / STEP)) === abs);
  if (has === on) return;
  beginEdit();
  if (on) { clip.notes.push(newNote(row, abs * STEP, STEP)); if (!player.playing) preview(track, row); }
  else clip.notes = clip.notes.filter((n) => !(n.p === row && n.t < clip.length && Math.min(totalSteps - 1, Math.round(n.t / STEP)) === abs));
  cells[row][i].setAttribute('aria-pressed', String(on));
}

steps.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.step');
  if (!el || e.button) return;
  e.preventDefault();
  const on = el.getAttribute('aria-pressed') !== 'true';
  let row = +el.dataset.row, step = +el.dataset.step;
  setStep(row, step, on);
  drag(e, {
    move: (ev) => {
      const c = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.step');
      if (!c) return;
      const r = +c.dataset.row, to = +c.dataset.step;
      for (let i = r === row ? step : to; i !== to; i += Math.sign(to - i)) setStep(r, i, on);
      setStep(r, to, on);
      row = r; step = to;
    },
    up: commitEdit,
  });
});
steps.addEventListener('click', (e) => {
  const el = e.target.closest('.step');
  if (!el || e.detail) return;
  setStep(+el.dataset.row, +el.dataset.step, el.getAttribute('aria-pressed') !== 'true');
  commitEdit();
});

/* ---------- Çizim ---------- */

const follow = follower(roll, KEYW);
let litRows = new Set();
export function paintEditor() {
  if (state.view !== 'clip') return;
  const open = openClip();
  if (!open) return;
  const { track, clip } = open, beat = heardBeat() - clip.start, inside = beat >= 0 && beat < clip.length;
  if (track.type === 'drum') {
    const absStep = inside && player.playing ? Math.floor(beat / STEP) : -1;
    if (absStep >= 0) {
      const wantPage = Math.floor(absStep / (DRUM_PAGE_BARS * 16));
      if (wantPage !== drumPage) { drumPage = wantPage; renderSteps(true); renderBar(); }
    }
    const localStep = absStep >= 0 ? absStep - pageOffsetSteps() : -1;
    if (localStep !== stepNow) {
      cells.forEach((r) => { r[stepNow]?.classList.remove('now'); r[localStep]?.classList.add('now'); });
      stepNow = localStep;
    }
    return;
  }
  head.hidden = arrow.hidden = !inside;
  head.style.transform = arrow.style.transform = `translateX(${beat * ppb}px)`;
  if (inside) follow(beat * ppb, player.playing);
  const now = new Set([...live.values()].map((n) => n.p));
  for (const p of litRows) if (!now.has(p)) rowKeys.get(p)?.classList.remove('on');
  for (const p of now) rowKeys.get(p)?.classList.add('on');
  litRows = now;
}

function render() {
  const open = openClip(), drum = open?.track.type === 'drum';
  editorView.hidden = !open;
  $('#timeline-view').hidden = !!open;
  roll.hidden = !open || drum;
  steps.hidden = !open || !drum;
  if (!open) { builtFor = null; return; }
  const fresh = builtFor !== open.clip.id;
  builtFor = open.clip.id;
  if (drum) {
    if (fresh) {
      const firstNote = open.clip.notes.length ? Math.min(...open.clip.notes.map((n) => n.t)) : 0;
      drumPage = Math.floor(firstNote / (DRUM_PAGE_BARS * BAR));
      builtPageKey = '';
      stepNow = -1;
    }
    renderSteps();
  } else {
    if (!rowKeys.size) buildRollKeys();
    if (fresh) fitZoom();
    renderRoll();
    if (fresh) scrollToNotes();
  }
  renderBar();
  paintEditor();
}
on('project change select transport songs', () => { if (state.view === 'clip') buildRollKeys(); render(); });
on('prefs', () => { buildRollKeys(); render(); });
