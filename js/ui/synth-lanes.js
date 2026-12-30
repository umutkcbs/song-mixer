// Birleşik zaman çizelgesindeki Synthesizer ve Davul kanalları + Filtre/Reverb/Ses otomasyon eğrisi düzenleyicisi.
import {
  BAR, STEM_LABEL, SYNTH_AUTO_PARAMS, TRACK_KINDS, autoAt, clamp, clipEnd, cloneNoteClip,
  findNoteClip, findTrack, firstFree, isFree, newNoteClip, newTrack, nextClipStart, splitNoteClip, uid,
} from '../model.js';
import { state, prefs, setPref, on, emit, edit, beginEdit, commitEdit, selectTrack, selectedTrack } from '../store.js';
import { player, heardBeat, seek, applyLevels } from '../player.js';
import { selection as audioSelection, snap, snapTo } from '../clips.js';
import { beatOf, view, redraw, getScroller } from '../view.js';
import { $, h, btn, menu, drag, toast, ask } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

const rowsBox = $('#synth-rows');
const recEl = h('div', { class: 's-clip recording' });
const miniSvg = () => { const t = document.createElement('template'); t.innerHTML = '<svg class="notes-svg" preserveAspectRatio="none" aria-hidden="true"><path/></svg>'; return t.content.firstChild; };
recEl.append(miniSvg());

const rowEls = new Map();
const clipEls = new Map();
let clipboard = null;

/* ---------- Synth Otomasyon Durumu ---------- */

const GAP = 0.02;
const AUTO_INSET = 6; // üst/alt pay (piksel)
export const synthAuto = { on: false, param: 'cut', kind: 'smooth', active: null }; // active: { clipId, param, index }
const autoParamMeta = (id) => SYNTH_AUTO_PARAMS.find((p) => p.id === id) || SYNTH_AUTO_PARAMS[0];
const autoTip = h('div', { class: 'auto-tip', hidden: true });
document.body.append(autoTip);

export function toggleSynthAuto(onVal = !synthAuto.on) {
  synthAuto.on = onVal;
  synthAuto.active = null;
  autoTip.hidden = true;
  rowsBox.classList.toggle('auto-mode', synthAuto.on);
  renderSynthLanes();
  emit('synth-auto');
  if (synthAuto.on) {
    const p = autoParamMeta(synthAuto.param);
    toast(`Synth otomasyonu (${p.name}): Bloğa tıklayıp nokta ekle, sürükle. Hazır yükseliş/iniş veya geçiş türü için sağ tıkla.`);
  }
}

export function setSynthAutoParam(paramId) {
  if (!SYNTH_AUTO_PARAMS.some((p) => p.id === paramId)) return;
  synthAuto.param = paramId;
  synthAuto.active = null;
  renderSynthLanes();
  emit('synth-auto');
}

function trackParamFor(track) {
  const meta = autoParamMeta(synthAuto.param);
  if (track.type === 'drum' && meta.synthOnly) return autoParamMeta('rev');
  return meta;
}

function defaultAutoVal(track, paramId) {
  if (paramId === 'cut') return track.synth?.cut ?? 1;
  if (paramId === 'rev') return track.type === 'drum' ? (track.drum?.rev ?? 0.1) : (track.synth?.rev ?? 0.15);
  return 1;
}

export function removeAutoPoint(spot = synthAuto.active) {
  if (!spot) { toast('Önce silmek istediğin otomasyon noktasına tıkla.'); return; }
  const hit = findNoteClip(state.project, spot.clipId);
  const pts = hit?.clip.auto?.[spot.param];
  if (!pts?.[spot.index]) { toast('Önce silmek istediğin noktaya tıkla.'); return; }
  edit(() => {
    pts.splice(spot.index, 1);
    if (!pts.length) {
      delete hit.clip.auto[spot.param];
      if (!Object.keys(hit.clip.auto).length) delete hit.clip.auto;
    }
  });
  synthAuto.active = null;
  emit('synth-auto');
}

function clearAutoCurve(clip, paramId) {
  if (!clip.auto?.[paramId]) return;
  edit(() => {
    delete clip.auto[paramId];
    if (!Object.keys(clip.auto).length) delete clip.auto;
  });
  synthAuto.active = null;
  emit('synth-auto');
}

function applyAutoPreset(clip, paramId, preset) {
  const len = clip.length;
  const shapes = {
    rise: [{ t: 0, v: 0.12, kind: 'smooth' }, { t: len, v: 1, kind: 'smooth' }],
    fall: [{ t: 0, v: 1, kind: 'smooth' }, { t: len, v: 0.12, kind: 'smooth' }],
    peak: [{ t: 0, v: 0.15, kind: 'smooth' }, { t: len / 2, v: 1, kind: 'smooth' }, { t: len, v: 0.15, kind: 'smooth' }],
    drop: [{ t: 0, v: 0.9, kind: 'smooth' }, { t: len * 0.75, v: 0.2, kind: 'step' }, { t: len, v: 1, kind: 'smooth' }],
  };
  edit(() => {
    clip.auto ??= {};
    clip.auto[paramId] = shapes[preset];
  });
}

/* ---------- Kanal işlemleri ---------- */

export function addSynthMenu(anchor) {
  menu(anchor, TRACK_KINDS.map((k) => ({
    label: k.name,
    hint: k.drum ? 'ritim' : 'synthesizer',
    action: () => addSynthTrack(k.id),
  })));
}

export function addSynthTrack(kind, opts = {}) {
  let id;
  edit((p) => { const t = newTrack(kind, p.tracks, opts); p.tracks.push(t); id = t.id; });
  if (!prefs.instOpen) setPref('instOpen', true);
  selectTrack(id);
  return id;
}

async function removeTrack(track) {
  if (track.clips.length && !(await ask('Kanal silinsin mi?', `“${track.name}” kanalı ${track.clips.length} blokla birlikte silinecek. Geri al ile geri getirebilirsin.`, 'Kanalı sil'))) return;
  edit((p) => { p.tracks = p.tracks.filter((t) => t.id !== track.id); });
}

function copyTrack(track) {
  let id;
  edit((p) => {
    const t = JSON.parse(JSON.stringify(track));
    t.id = id = uid(); t.name = `${track.name} kopya`; t.solo = false; t.clips = track.clips.map(cloneNoteClip);
    p.tracks.splice(p.tracks.findIndex((x) => x.id === track.id) + 1, 0, t);
  });
  selectTrack(id);
}

function moveTrack(track, dir) {
  edit((p) => {
    const i = p.tracks.findIndex((t) => t.id === track.id), j = i + dir;
    if (j >= 0 && j < p.tracks.length) [p.tracks[i], p.tracks[j]] = [p.tracks[j], p.tracks[i]];
  });
}

function makeRow(id) {
  const get = () => findTrack(state.project, id);
  const name = h('input', { class: 'track-name', type: 'text', maxlength: 60, readonly: true, spellcheck: 'false', 'aria-label': 'Kanal adı', title: 'Adını değiştirmek için çift tıkla' });
  const rename = () => { name.readOnly = false; name.focus(); name.select(); };
  name.addEventListener('dblclick', rename);
  name.addEventListener('blur', () => {
    if (name.readOnly) return;
    name.readOnly = true;
    const v = name.value.trim(), t = get();
    if (t && v && v !== t.name) edit(() => { t.name = v; }); else name.value = t?.name ?? '';
  });
  name.addEventListener('keydown', (e) => {
    if (name.readOnly) return;
    if (e.key === 'Escape') name.value = get().name;
    if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); name.blur(); }
  });
  const flag = (key) => { edit(() => { const t = get(); t[key] = !t[key]; }); applyLevels(); };
  const mute = h('button', { type: 'button', class: 'flag mute', title: 'Sessize al', 'aria-label': 'Sessize al', onclick: () => flag('mute') }, 'Sustur');
  const solo = h('button', { type: 'button', class: 'flag solo', title: 'Yalnızca bu kanalı çal (diğer kanallar ve şarkılar susar)', 'aria-label': 'Solo', onclick: () => flag('solo') }, 'Solo');
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.01, 'aria-label': 'Kanal ses seviyesi', title: 'Kanal ses seviyesi' });
  vol.addEventListener('input', () => { beginEdit(); get().volume = +vol.value; emit('live-edit'); });
  vol.addEventListener('change', () => { commitEdit(); vol.blur(); });
  const badge = h('span', { class: 'src-tag', hidden: true });
  const autoTag = h('span', { class: 'auto-badge', hidden: true });
  const more = btn({ icon: 'dots', label: 'Kanal menüsü', cls: 'on-screen small', 'aria-haspopup': 'menu', onclick: (e) => {
    const t = get(), i = state.project.tracks.indexOf(t);
    menu(e.currentTarget, [
      { label: 'Adını değiştir', action: rename },
      { label: 'Kanalı çoğalt', action: () => copyTrack(t) },
      i > 0 && { label: 'Yukarı taşı', action: () => moveTrack(t, -1) },
      i < state.project.tracks.length - 1 && { label: 'Aşağı taşı', action: () => moveTrack(t, 1) },
      '-',
      { label: 'Kanalı sil', danger: true, action: () => removeTrack(t) },
    ]);
  } });
  const head = h('div', { class: 'synth-head' },
    h('div', { class: 'line' }, name, badge, autoTag, more),
    h('div', { class: 'line' }, mute, solo, vol));
  head.addEventListener('pointerdown', () => {
    if (!prefs.instOpen) setPref('instOpen', true);
    selectTrack(id);
  });
  const lane = h('div', { class: 'synth-lane', data: { id } });
  const el = h('div', { class: 'synth-row', data: { id } }, head, lane);
  Object.assign(el, {
    lane,
    update(t) {
      el.style.setProperty('--c', t.color);
      el.classList.toggle('selected', t.id === state.trackId);
      el.classList.toggle('auto-open', synthAuto.on);
      if (name.readOnly) name.value = t.name;
      mute.setAttribute('aria-pressed', String(t.mute));
      solo.setAttribute('aria-pressed', String(t.solo));
      if (document.activeElement !== vol) vol.value = t.volume;
      if (t.source?.stem) {
        badge.hidden = false;
        badge.textContent = STEM_LABEL[t.source.stem] || t.source.stem;
        badge.title = `Şarkıdan dönüştürüldü: ${t.source.songName || ''} (${badge.textContent})`;
      } else {
        badge.hidden = true;
      }
      if (synthAuto.on) {
        const pm = trackParamFor(t);
        autoTag.hidden = false;
        autoTag.textContent = pm.name;
        autoTag.style.setProperty('--ac', pm.color);
      } else {
        autoTag.hidden = true;
      }
    },
  });
  return el;
}

/* ---------- Mini nota önizlemesi + Otomasyon Eğrisi Çizimi ---------- */

function notesPath(notes, length, drum) {
  const vis = notes.filter((n) => n.t < length);
  if (!vis.length) return ['', 9];
  const ps = vis.map((n) => (drum ? 7 - n.p : n.p));
  let lo = drum ? 0 : Math.min(...ps), hi = drum ? 7 : Math.max(...ps);
  const pad = Math.max(1, (9 - (hi - lo)) / 2);
  if (!drum) { lo -= pad; hi += pad; }
  const d = vis.map((n, i) => {
    const w = drum ? Math.max(0.18, length / 200) : Math.max(0.1, Math.min(n.d, length - n.t) - 0.04);
    return `M${n.t} ${hi - ps[i]}h${w}v.8h${-w}z`;
  }).join('');
  return [d, hi - lo + 1];
}

function drawNotes(el, notes, length, drum) {
  const [d, height] = notesPath(notes, length, drum);
  const s = el.querySelector('.notes-svg');
  s.setAttribute('viewBox', `0 0 ${Math.max(0.25, length)} ${height}`);
  s.firstChild.setAttribute('d', d);
}

/** Blok üstündeki Filtre/Reverb/Ses otomasyon eğrisini SVG olarak çizer. */
function drawAutoOverlay(el, track, clip) {
  const box = el.querySelector('.auto-overlay');
  if (!box) return;
  const activeParam = trackParamFor(track);
  const activePts = clip.auto?.[activeParam.id] ?? [];
  const hasAny = clip.auto && Object.values(clip.auto).some((pts) => pts?.length);

  if (!synthAuto.on && !hasAny) {
    box.replaceChildren();
    return;
  }

  const len = Math.max(0.25, clip.length);
  const toY = (v) => 8 + (1 - clamp(v, 0, 1)) * 84; // viewBox 0..100 yükseklik (üst/alt %8 pay)

  const curvePath = (pts, fallback) => {
    const samples = Math.min(180, Math.max(24, Math.ceil(len * 8)));
    let d = '';
    for (let i = 0; i <= samples; i++) {
      const t = (len * i) / samples;
      const x = (t / len) * 100;
      const y = toY(autoAt(pts, t, fallback));
      d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
    }
    return d;
  };

  const svg = svgEl('svg', { class: 'auto-svg', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' });

  // Düzenleme kapalıyken var olan tüm eğrileri ince önizleme olarak çiz; açıkken seçili parametreyi vurgula.
  const list = synthAuto.on
    ? [activeParam]
    : SYNTH_AUTO_PARAMS.filter((p) => clip.auto?.[p.id]?.length);

  for (const pm of list) {
    const pts = clip.auto?.[pm.id] ?? [];
    const base = defaultAutoVal(track, pm.id);
    const d = curvePath(pts, base);
    if (synthAuto.on) {
      svg.append(svgEl('path', { d: `${d}L100 92L0 92Z`, fill: pm.color, 'fill-opacity': pts.length ? '0.22' : '0.08' }));
    }
    svg.append(svgEl('path', {
      d, fill: 'none', stroke: 'rgba(10,14,22,0.85)',
      'stroke-width': synthAuto.on ? '4.5' : '3', 'vector-effect': 'non-scaling-stroke',
    }));
    svg.append(svgEl('path', {
      d, fill: 'none', stroke: pm.color,
      'stroke-width': synthAuto.on ? '2.2' : '1.5',
      'stroke-dasharray': pts.length ? 'none' : '4 4',
      'vector-effect': 'non-scaling-stroke',
    }));
  }

  const kids = [svg];
  if (synthAuto.on) {
    activePts.forEach((p, index) => {
      const isAct = synthAuto.active?.clipId === clip.id && synthAuto.active?.param === activeParam.id && synthAuto.active?.index === index;
      kids.push(h('button', {
        type: 'button',
        class: `auto-dot${isAct ? ' active' : ''}`,
        style: {
          left: `${(clamp(p.t, 0, len) / len) * 100}%`,
          top: `${toY(p.v)}%`,
          '--ac': activeParam.color,
        },
        data: { clip: clip.id, param: activeParam.id, idx: index },
        title: `${activeParam.name}: ${activeParam.fmt(p.v)} (sürükle, çift tık: sil, sağ tık: menü)`,
      }));
    });
  }
  box.replaceChildren(...kids);
}

function placeClip(el, clip) {
  el.style.setProperty('--x', clip.start);
  el.style.setProperty('--w', clip.length);
}

function makeClip(id) {
  const el = h('div', { class: 's-clip', tabindex: 0, role: 'button', data: { clip: id } },
    miniSvg(),
    h('div', { class: 'auto-overlay' }),
    h('i', { class: 'grip', title: 'Uzat veya kısalt' }));
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !synthAuto.on) { e.preventDefault(); openEditor(id); } });
  el.addEventListener('focus', () => { if (!state.noteClips.has(id) && el.matches(':focus-visible')) selectNoteClips([id]); });
  return el;
}

export function renderSynthLanes() {
  const p = state.project;
  if (!p) return;
  rowsBox.classList.toggle('auto-mode', synthAuto.on);
  const live = new Set(), liveClips = new Set();
  p.tracks.forEach((t, i) => {
    live.add(t.id);
    let row = rowEls.get(t.id);
    if (!row) rowEls.set(t.id, (row = makeRow(t.id)));
    if (rowsBox.children[i] !== row) rowsBox.insertBefore(row, rowsBox.children[i] || null);
    row.update(t);
    for (const c of t.clips) {
      liveClips.add(c.id);
      let el = clipEls.get(c.id);
      if (!el) clipEls.set(c.id, (el = makeClip(c.id)));
      if (el.parentNode !== row.lane) row.lane.append(el);
      placeClip(el, c);
      drawNotes(el, c.notes, c.length, t.type === 'drum');
      drawAutoOverlay(el, t, c);
      el.classList.toggle('selected', state.noteClips.has(c.id));
      el.setAttribute('aria-label', `${t.name} bloğu, ${Math.floor(c.start / BAR) + 1}. ölçüden, ${c.notes.length} nota`);
    }
  });
  for (const [id, el] of rowEls) if (!live.has(id)) { el.remove(); rowEls.delete(id); }
  for (const [id, el] of clipEls) if (!liveClips.has(id)) { el.remove(); clipEls.delete(id); }
  paintRecClip();
}

export function paintRecClip() {
  const rec = player.rec;
  if (rec && state.view === 'timeline') {
    const lane = rowEls.get(rec.trackId)?.lane;
    if (lane && recEl.parentNode !== lane) lane.append(recEl);
    const beat = heardBeat();
    const length = Math.max(0.05, beat - rec.start);
    for (const n of rec.open.values()) n.d = Math.max(0.1, length - n.t);
    placeClip(recEl, { start: rec.start, length });
    drawNotes(recEl, rec.notes, length, findTrack(state.project, rec.trackId)?.type === 'drum');
  } else if (recEl.parentNode) {
    recEl.remove();
  }
}

/* ---------- Seçim ve blok işlemleri ---------- */

export function selectNoteClips(ids) {
  state.noteClips.clear();
  ids.forEach((id) => state.noteClips.add(id));
  if (state.noteClips.size) {
    audioSelection.clear();
    state.focus = 'synth';
  }
  emit('select');
}
const picked = () => [...state.noteClips].map((id) => findNoteClip(state.project, id)).filter(Boolean);

export function openEditor(id) {
  const hit = findNoteClip(state.project, id);
  if (!hit || player.rec) return;
  state.trackId = hit.track.id;
  state.focus = 'synth';
  audioSelection.clear();
  state.noteClips.clear(); state.noteClips.add(id);
  state.clipId = id; state.view = 'clip'; state.notes.clear();
  if (!prefs.instOpen) setPref('instOpen', true);
  if (!player.playing && (player.pos < hit.clip.start || player.pos >= clipEnd(hit.clip))) seek(hit.clip.start);
  emit('select');
}

export function closeEditor() {
  if (state.view === 'timeline') return;
  state.view = 'timeline';
  state.notes.clear();
  emit('select');
  redraw();
}

export function deleteNoteClips() {
  if (!state.noteClips.size) return;
  edit((p) => { for (const t of p.tracks) t.clips = t.clips.filter((c) => !state.noteClips.has(c.id)); });
}

function pasteAt(items, from, to) {
  let shift = to - from;
  for (let again = true, guard = 0; again && guard < 500; guard++) {
    again = false;
    for (const { trackId, clip } of items) {
      const at = firstFree(findTrack(state.project, trackId), clip.start + shift, clip.length);
      if (at > clip.start + shift + 1e-6) { shift = at - clip.start; again = true; }
    }
  }
  const ids = [];
  edit((p) => { for (const { trackId, clip } of items) { const c = cloneNoteClip(clip); c.start += shift; findTrack(p, trackId).clips.push(c); ids.push(c.id); } });
  selectNoteClips(ids);
}

export function duplicateNoteClips() {
  const list = picked();
  if (!list.length) return;
  const from = Math.min(...list.map((x) => x.clip.start)), to = Math.max(...list.map((x) => clipEnd(x.clip)));
  pasteAt(list.map((x) => ({ trackId: x.track.id, clip: x.clip })), from, to);
}

export function copyNoteClips() {
  const list = picked();
  if (!list.length) return false;
  clipboard = list.map((x) => ({ trackId: x.track.id, type: x.track.type, clip: JSON.parse(JSON.stringify(x.clip)) }));
  toast(list.length > 1 ? `${list.length} synth bloğu kopyalandı.` : 'Synth bloğu kopyalandı.');
  return true;
}

export function hasNoteClipboard() { return !!clipboard?.length; }

export function pasteNoteClips(atBeat = null) {
  if (!clipboard) return false;
  const sel = selectedTrack();
  const single = new Set(clipboard.map((x) => x.trackId)).size === 1;
  const items = clipboard.map((x) => ({ trackId: single && sel?.type === x.type ? sel.id : x.trackId, clip: x.clip })).filter((x) => findTrack(state.project, x.trackId));
  if (!items.length) { toast('Kopyalanan bloğun kanalı artık yok.'); return false; }
  const from = Math.min(...items.map((x) => x.clip.start));
  const target = atBeat ?? Math.floor(heardBeat() / BAR + 1e-6) * BAR;
  pasteAt(items, from, Math.max(0, target));
  return true;
}

export function selectAllNoteClips() {
  selectNoteClips(state.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
}

export function splitNoteClipsAt(beat = snapTo(heardBeat())) {
  const chosen = picked();
  const candidates = chosen.length
    ? chosen
    : state.project.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  const targets = candidates.filter(({ clip }) => beat > clip.start + 0.05 && beat < clipEnd(clip) - 0.05);
  if (!targets.length) return false;
  const made = [];
  edit((p) => {
    for (const { clip } of targets) {
      const hit = findNoteClip(p, clip.id);
      if (hit) made.push(splitNoteClip(hit.track, hit.clip, beat - hit.clip.start).id);
    }
  });
  selectNoteClips(made);
  return true;
}

export function toggleLoop() {
  edit((p) => {
    p.loop.on = !p.loop.on;
    const list = picked();
    if (p.loop.on && list.length) {
      p.loop.start = Math.min(...list.map((x) => x.clip.start));
      p.loop.end = Math.max(...list.map((x) => clipEnd(x.clip)));
    }
  });
}

/* ---------- Otomasyon Nokta Etkileşimi ---------- */

function showAutoTip(ev, pm, v) {
  autoTip.hidden = false;
  autoTip.textContent = `${pm.name}: ${pm.fmt(v)}`;
  autoTip.style.left = `${clamp(ev.clientX + 12, 8, innerWidth - 130)}px`;
  autoTip.style.top = `${Math.max(8, ev.clientY - 26)}px`;
}

function handleAutoPointerDown(e, clipEl, hit) {
  const { track, clip } = hit;
  const pm = trackParamFor(track);
  const dot = e.target.closest('.auto-dot');
  if (dot && e.detail >= 2) {
    e.preventDefault();
    removeAutoPoint({ clipId: clip.id, param: pm.id, index: +dot.dataset.idx });
    return;
  }

  const r = clipEl.getBoundingClientRect();
  const yToV = (clientY) => clamp(1 - (clientY - r.top - AUTO_INSET) / Math.max(12, r.height - AUTO_INSET * 2), 0, 1);
  const xToT = (clientX, free) => {
    const raw = clamp(((clientX - r.left) / Math.max(1, r.width)) * clip.length, 0, clip.length);
    return free || !snap.size ? raw : clamp(Math.round(raw / snap.size) * snap.size, 0, clip.length);
  };

  let index = dot ? +dot.dataset.idx : -1;
  const added = index < 0;
  let dirty = added;
  if (added) beginEdit();
  clip.auto ??= {};
  const pts = (clip.auto[pm.id] ??= []);

  if (added) {
    const t = xToT(e.clientX, e.altKey);
    const v = Math.round(yToV(e.clientY) * 100) / 100;
    const near = pts.findIndex((p) => Math.abs(p.t - t) < GAP);
    if (near >= 0) {
      index = near;
      pts[index].v = v;
    } else {
      index = pts.filter((p) => p.t < t).length;
      const between = index > 0 && index < pts.length;
      pts.splice(index, 0, { t, v, kind: between ? pts[index - 1].kind : synthAuto.kind });
    }
  }

  const pt = pts[index];
  const lo = index > 0 ? pts[index - 1].t + GAP : 0;
  const hi = index < pts.length - 1 ? pts[index + 1].t - GAP : clip.length;
  synthAuto.active = { clipId: clip.id, param: pm.id, index };
  selectTrack(track.id);
  if (added) {
    drawAutoOverlay(clipEl, track, clip);
  } else {
    for (const el of clipEl.querySelectorAll('.auto-dot')) el.classList.toggle('active', +el.dataset.idx === index);
  }
  showAutoTip(e, pm, pt.v);

  drag(e, {
    threshold: 2,
    move: (ev) => {
      if (!dirty) { beginEdit(); dirty = true; }
      pt.t = clamp(xToT(ev.clientX, ev.altKey), lo, hi);
      pt.v = Math.round(yToV(ev.clientY) * 100) / 100;
      drawAutoOverlay(clipEl, track, clip);
      showAutoTip(ev, pm, pt.v);
    },
    up: () => {
      autoTip.hidden = true;
      if (dirty) commitEdit();
      emit('synth-auto');
    },
  });
}

/* ---------- Fare etkileşimleri ---------- */

const beatFromLane = (lane, e) => beatOf(e.clientX - lane.getBoundingClientRect().left);
const synthSnap = (b, free = false) => {
  if (free) return Math.max(0, b);
  const g = snap.size || 1;
  return Math.max(0, Math.round(b / g) * g);
};
const rowIndexOf = (e) => {
  const r = rowsBox.getBoundingClientRect(), n = state.project.tracks.length;
  if (!n) return 0;
  return clamp(Math.floor((e.clientY - r.top) / (r.height / n)), 0, n - 1);
};

rowsBox.addEventListener('pointerdown', (e) => {
  if (e.button || e.target.closest('.synth-head')) return;
  const el = e.target.closest('.s-clip');
  if (el === recEl) return;
  if (el) {
    const hit = findNoteClip(state.project, el.dataset.clip);
    if (!hit) return;
    if (synthAuto.on && !e.target.closest('.grip')) {
      handleAutoPointerDown(e, el, hit);
      return;
    }
    if (e.target.closest('.grip')) resizeClip(e, hit); else grabClip(e, hit);
    return;
  }
  const lane = e.target.closest('.synth-lane');
  if (lane) {
    selectTrack(lane.dataset.id);
    if (state.noteClips.size) selectNoteClips([]);
    const beat = Math.max(0, snapTo(beatFromLane(lane, e), e.altKey));
    seek(beat);
  }
});

rowsBox.addEventListener('dblclick', (e) => {
  if (player.rec) return;
  const dot = e.target.closest('.auto-dot');
  if (synthAuto.on && dot) {
    e.stopPropagation();
    removeAutoPoint({ clipId: dot.dataset.clip, param: dot.dataset.param, index: +dot.dataset.idx });
    return;
  }
  if (synthAuto.on) return;
  const el = e.target.closest('.s-clip');
  if (el) { openEditor(el.dataset.clip); return; }
  const lane = e.target.closest('.synth-lane');
  if (!lane) return;
  const id = lane.dataset.id, track = findTrack(state.project, id);
  if (!track) return;
  const start = Math.max(0, Math.floor(beatFromLane(lane, e) / BAR) * BAR);
  const length = [BAR, 2, 1].find((l) => isFree(track, start, l));
  if (!length) { toast('Burada yeni blok için boş yer yok.'); return; }
  const clip = newNoteClip(start, length);
  edit((p) => findTrack(p, id).clips.push(clip));
  openEditor(clip.id);
});

rowsBox.addEventListener('contextmenu', (e) => {
  const lane = e.target.closest('.synth-lane');
  if (!lane) return;
  e.preventDefault();
  const el = e.target.closest('.s-clip');
  const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY - 6, bottom: e.clientY - 6 }), contains: () => false, setAttribute() {}, focus() {} };

  if (synthAuto.on && el) {
    const hit = findNoteClip(state.project, el.dataset.clip);
    if (!hit) return;
    const { track, clip } = hit;
    const pm = trackParamFor(track);
    const pts = clip.auto?.[pm.id] ?? [];
    const dot = e.target.closest('.auto-dot');
    const dotIdx = dot ? +dot.dataset.idx : -1;
    const r = el.getBoundingClientRect();
    const clickT = ((e.clientX - r.left) / Math.max(1, r.width)) * clip.length;
    const leftIdx = dotIdx >= 0 ? Math.min(dotIdx, pts.length - 2) : pts.filter((p) => p.t <= clickT).length - 1;
    const KINDS = [['smooth', 'Yumuşak geçiş'], ['line', 'Düz geçiş'], ['step', 'Keskin geçiş (aniden)']];
    menu(anchor, [
      ...(leftIdx >= 0 && leftIdx < pts.length - 1 ? KINDS.map(([k, lbl]) => ({
        label: lbl, checked: pts[leftIdx].kind === k,
        action: () => { synthAuto.kind = k; edit(() => { pts[leftIdx].kind = k; }); },
      })) : []),
      leftIdx >= 0 && leftIdx < pts.length - 1 && '-',
      { label: `Hazır: ${pm.name} yükselişi (↗)`, action: () => applyAutoPreset(clip, pm.id, 'rise') },
      { label: `Hazır: ${pm.name} inişi (↘)`, action: () => applyAutoPreset(clip, pm.id, 'fall') },
      { label: `Hazır: Tepe (açılıp kapanma ∧)`, action: () => applyAutoPreset(clip, pm.id, 'peak') },
      { label: `Hazır: Drop kırılımı`, action: () => applyAutoPreset(clip, pm.id, 'drop') },
      (dotIdx >= 0 || pts.length > 0) && '-',
      dotIdx >= 0 && { label: 'Noktayı sil', hint: 'Çift tık', danger: true, action: () => removeAutoPoint({ clipId: clip.id, param: pm.id, index: dotIdx }) },
      pts.length > 0 && { label: `${pm.name} eğrisini temizle`, danger: true, action: () => clearAutoCurve(clip, pm.id) },
    ]);
    return;
  }

  const at = Math.max(0, snapTo(beatFromLane(lane, e), e.altKey));
  if (el && !state.noteClips.has(el.dataset.clip)) {
    const hit = findNoteClip(state.project, el.dataset.clip);
    if (hit) { selectTrack(hit.track.id); selectNoteClips([el.dataset.clip]); }
  }
  menu(anchor, [
    el && { label: 'Notaları düzenle', hint: 'Çift tık', action: () => openEditor(el.dataset.clip) },
    el && { label: 'Filtre / Reverb otomasyonu çiz', action: () => toggleSynthAuto(true) },
    el && { label: 'Buradan böl', hint: 'S', action: () => splitNoteClipsAt(at) },
    el && '-',
    el && { label: 'Kopyala', hint: 'Ctrl+C', action: copyNoteClips },
    el && { label: 'Çoğalt', hint: 'Ctrl+D', action: duplicateNoteClips },
    hasNoteClipboard() && { label: 'Buraya yapıştır', hint: 'Ctrl+V', action: () => pasteNoteClips(at) },
    !el && { label: 'Burada yeni blok oluştur', action: () => {
      const track = findTrack(state.project, lane.dataset.id);
      const start = Math.max(0, Math.floor(at / BAR) * BAR);
      const length = [BAR, 2, 1].find((l) => isFree(track, start, l));
      if (!length) { toast('Burada boş yer yok.'); return; }
      const clip = newNoteClip(start, length);
      edit((p) => findTrack(p, lane.dataset.id).clips.push(clip));
      openEditor(clip.id);
    } },
    el && '-',
    el && { label: 'Sil', hint: 'Delete', danger: true, action: deleteNoteClips },
  ]);
});

function resizeClip(e, { track, clip }) {
  selectTrack(track.id);
  if (!state.noteClips.has(clip.id)) selectNoteClips([clip.id]);
  const lane = rowEls.get(track.id).lane;
  const max = nextClipStart(track, clip) - clip.start;
  drag(e, {
    move: (ev) => {
      beginEdit();
      const b = synthSnap(beatFromLane(lane, ev), ev.altKey);
      clip.length = clamp(b - clip.start, 0.5, max);
      placeClip(clipEls.get(clip.id), clip);
      drawNotes(clipEls.get(clip.id), clip.notes, clip.length, track.type === 'drum');
      drawAutoOverlay(clipEls.get(clip.id), track, clip);
    },
    up: commitEdit,
  });
}

function grabClip(e, { track, clip }) {
  selectTrack(track.id);
  const multi = e.shiftKey;
  if (multi) {
    if (state.noteClips.has(clip.id)) state.noteClips.delete(clip.id); else state.noteClips.add(clip.id);
    emit('select');
    return;
  }
  if (!state.noteClips.has(clip.id)) selectNoteClips([clip.id]);

  const tracks = state.project.tracks;
  const lane = rowEls.get(track.id).lane;
  const copy = e.altKey, from = beatFromLane(lane, e), row0 = tracks.indexOf(track);
  let items = picked().map((x) => ({ clip: x.clip, track: x.track, start: x.clip.start, row: tracks.indexOf(x.track) }));
  let placed = !copy;
  if (copy) items = items.map((x) => ({ ...x, clip: cloneNoteClip(x.clip) }));
  const main = items.find((x) => x.start === clip.start && x.track === track);
  const ignore = new Set(items.map((x) => x.clip.id));
  const first = Math.min(...items.map((x) => x.start));

  const nearestFit = (dr, raw, free) => {
    if (!items.every((x) => tracks[x.row + dr]?.type === x.track.type)) return undefined;
    const deltas = [synthSnap(main.start + raw, free) - main.start, -first, 0];
    for (const x of items) for (const c of tracks[x.row + dr].clips) {
      if (!ignore.has(c.id)) deltas.push(clipEnd(c) - x.start, c.start - x.clip.length - x.start);
    }
    return deltas.filter((d) => d >= -first - 1e-6).sort((a, b) => Math.abs(a - raw) - Math.abs(b - raw))
      .find((d) => items.every((x) => isFree(tracks[x.row + dr], x.start + d, x.clip.length, ignore)));
  };

  drag(e, {
    threshold: 4,
    move: (ev) => {
      if (player.rec) return;
      beginEdit();
      const sc = getScroller(), r = lane.getBoundingClientRect();
      if (ev.clientX > r.right - 28) sc.scrollLeft += 14;
      else if (ev.clientX < r.left + 16) sc.scrollLeft -= 14;
      const raw = beatFromLane(lane, ev) - from, dRow = rowIndexOf(ev) - row0;
      let dr = dRow, delta = nearestFit(dr, raw, ev.altKey);
      if (delta === undefined || (dr && Math.abs(delta - raw) > BAR)) { dr = 0; delta = nearestFit(0, raw, ev.altKey); }
      if (delta === undefined) return;
      for (const x of items) {
        const t = tracks[x.row + dr];
        if (!t.clips.includes(x.clip)) {
          for (const o of tracks) o.clips = o.clips.filter((c) => c !== x.clip);
          t.clips.push(x.clip);
        }
        x.clip.start = Math.max(0, x.start + delta);
      }
      if (!placed) { placed = true; state.noteClips.clear(); items.forEach((x) => state.noteClips.add(x.clip.id)); }
      state.trackId = tracks[row0 + dr].id;
      renderSynthLanes();
    },
    up: (ev, moved) => {
      if (moved) { commitEdit(); emit('select'); }
      else if (state.noteClips.size > 1) selectNoteClips([clip.id]);
    },
  });
}

on('project', () => { clipEls.forEach((el) => el.remove()); clipEls.clear(); synthAuto.active = null; });
on('project change select transport', renderSynthLanes);
