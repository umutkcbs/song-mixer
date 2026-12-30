// Birleşik uygulama durumu, geri alma, IndexedDB proje deposu ve sunucu şarkı kitaplığı.
import {
  ALL_STEMS, CUE_COLORS, DECKS, EXTRA, MAIN, autoMix, findNoteClip, findTrack, isEdited, matchKeys,
  newDeck, newProject, normalizeProject, remapDeck, setMult, soloMix, stemsOf, syncDeckToMix, syncMult, uid,
} from './model.js';

/* ---------- Olaylar ---------- */

const listeners = {};
export const on = (events, fn) => events.split(' ').forEach((e) => (listeners[e] ??= []).push(fn));
export const emit = (event, data) => (listeners[event] || []).forEach((fn) => fn(data));

/* ---------- Durum ---------- */

const LEGACY_MIX_KEY = 'mikser.mix';
const PREFS_KEY = 'synt.studio.prefs';
const LAST_KEY = 'synt.studio.last';

export const songs = new Map();
export const peaks = new Map();

export const state = {
  project: null,
  offline: false,
  focus: 'audio',       // 'audio' | 'synth'
  trackId: null,        // seçili synth/davul kanalı
  noteClips: new Set(), // seçili synth/davul blokları
  view: 'timeline',     // 'timeline' | 'clip'
  clipId: null,         // düzenlenen synth/davul bloğu
  notes: new Set(),     // piano roll'da seçili notalar
  saved: 'ok',          // 'ok' | 'pending' | 'error' | 'stale'
};

export const selectedTrack = () => (state.project ? findTrack(state.project, state.trackId) : null);
export const openClip = () => (state.view === 'clip' && state.project ? findNoteClip(state.project, state.clipId) : null);
export const deckSong = (d) => songs.get(state.project?.decks?.[d]?.id);
export const readyDecks = () => {
  if (!state.project) return [];
  return DECKS.map((d) => ({ d, deck: state.project.decks[d], song: deckSong(d) }))
    .filter((x) => x.deck && x.song?.status === 'ready' && !x.deck.fresh);
};
export const mainDecks = () => readyDecks().filter((x) => MAIN.includes(x.d));

export function setFocus(mode) {
  if (state.focus === mode) return;
  state.focus = mode;
  emit('focus');
}

export function selectTrack(id, { focus = true } = {}) {
  const changed = state.trackId !== id;
  state.trackId = id;
  if (focus && id) state.focus = 'synth';
  if (changed) emit('select');
  else if (focus && id) emit('focus');
}

function fixSelection() {
  const p = state.project;
  if (!p) return;
  if (!findTrack(p, state.trackId)) state.trackId = p.tracks[0]?.id ?? null;
  for (const id of state.noteClips) if (!findNoteClip(p, id)) state.noteClips.delete(id);
  const open = state.clipId && findNoteClip(p, state.clipId);
  if (state.view === 'clip' && !open) { state.view = 'timeline'; state.clipId = null; }
  const ids = new Set(open?.clip.notes.map((n) => n.id));
  for (const id of state.notes) if (!ids.has(id)) state.notes.delete(id);
}

/* ---------- Tercihler ---------- */

export const prefs = {
  metro: true, quant: true, names: 'tr', base: 48, knobs: true, instOpen: true, keyMode: 'auto',
  theme: 'xp-dark',
  stemsMode: 6, // yeni şarkılarda varsayılan 6 kanal (Gitar + Piyano dahil)
  scaleRoot: 0, scaleMode: 'off', scaleLock: false, scaleFollow: true,
  chordMode: 'off', arpMode: 'off', arpRate: 0.25,
};
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); } catch { /* varsayılanlar */ }
export function setPref(key, value) {
  prefs[key] = value;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* gizli pencere */ }
  emit('prefs');
}

/** Aktif gam ayarı: `scaleFollow` açıksa yüklü ilk şarkının (A, yoksa B) tonuna kilitlenir. */
export function activeScale() {
  if (prefs.scaleFollow) {
    const first = mainDecks()[0];
    if (first && first.song.key != null) {
      return {
        root: (((first.song.key + first.deck.semi) % 12) + 12) % 12,
        mode: first.song.mode === 'min' ? 'min' : 'maj',
        fromSong: true,
      };
    }
  }
  return { root: prefs.scaleRoot, mode: prefs.scaleMode, fromSong: false };
}

/* ---------- Yer imleri (Cue noktaları) ---------- */

export function addCue(beat, name = null) {
  const cues = state.project.cues || [];
  if (cues.length >= 8) { emit('toast', 'En fazla 8 yer imi (Cue) eklenebilir.'); return null; }
  const b = Math.max(0, Math.round(beat * 4) / 4);
  let made;
  edit((p) => {
    p.cues ??= [];
    const idx = p.cues.length;
    made = { id: uid(), beat: b, name: name || `Cue ${idx + 1}`, color: CUE_COLORS[idx % CUE_COLORS.length] };
    p.cues.push(made);
    p.cues.sort((x, y) => x.beat - y.beat);
  });
  return made;
}
export function removeCue(id) {
  edit((p) => { p.cues = (p.cues || []).filter((c) => c.id !== id); });
}
export function renameCue(id, name) {
  const v = name.trim().slice(0, 24);
  if (!v) return;
  edit((p) => { const c = (p.cues || []).find((x) => x.id === id); if (c) c.name = v; });
}

/* ---------- Değişiklik ve geri alma ---------- */

const undoStack = [], redoStack = [];
let before = null;

export function setDeckCollapsed(d, collapsed) {
  const deck = state.project?.decks?.[d];
  if (!deck) return;
  const next = !!collapsed;
  if (!!deck.collapsed === next) return;
  deck.collapsed = next;
  emit('change');
  scheduleSave();
}
export function setAllDecksCollapsed(collapsed) {
  const next = !!collapsed;
  let any = false;
  for (const { deck } of readyDecks()) {
    if (!!deck.collapsed !== next) { deck.collapsed = next; any = true; }
  }
  if (any) { emit('change'); scheduleSave(); }
}

export const beginEdit = () => { before ??= JSON.stringify(state.project); };
export function commitEdit() {
  if (before == null) return false;
  const prev = before;
  before = null;
  for (const d of EXTRA) if (state.project.decks[d] && !state.project.decks[d].clips.length) state.project.decks[d] = null;
  if (prev === JSON.stringify(state.project)) return false;
  undoStack.push(prev);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  changed();
  return true;
}
export function edit(fn) {
  commitEdit();
  beginEdit();
  const result = fn(state.project);
  commitEdit();
  return result;
}
function changed() {
  fixSelection();
  emit('change');
  scheduleSave();
}
function travel(from, to) {
  if (before != null || !from.length) return;
  to.push(JSON.stringify(state.project));
  state.project = JSON.parse(from.pop());
  for (const d of DECKS) if (state.project.decks[d] && !songs.has(state.project.decks[d].id)) state.project.decks[d] = null;
  changed();
}
export const undo = () => travel(undoStack, redoStack);
export const redo = () => travel(redoStack, undoStack);
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

/* ---------- Depo (Diskte .syntmix + IndexedDB yedeği) ---------- */

let dbPromise;
function db() {
  dbPromise ??= new Promise((ok, fail) => {
    const req = indexedDB.open('synt-studio', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('projects', { keyPath: 'id' });
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  dbPromise.catch(() => { dbPromise = undefined; });
  return dbPromise;
}
async function runIdb(mode, fn) {
  const tx = (await db()).transaction('projects', mode);
  const req = fn(tx.objectStore('projects'));
  return new Promise((ok, fail) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
}
const putIdb = (p) => runIdb('readwrite', (s) => s.put({ id: p.id, name: p.name, updatedAt: Date.now(), data: JSON.parse(JSON.stringify(p)) })).catch(() => {});

export async function listProjects() {
  let disk = { folder: '', lastId: null, projects: [] };
  try { disk = await json('projects'); } catch { /* çevrimdışı */ }
  let local = [];
  try { local = await runIdb('readonly', (s) => s.getAll()); } catch { /* yok */ }
  const byId = new Map();
  for (const row of local) {
    byId.set(row.id, {
      id: row.id, name: row.name, updatedAt: row.updatedAt || 0,
      bpm: row.data?.bpm || 120,
      songCount: Object.values(row.data?.decks || {}).filter(Boolean).length,
      songNames: [],
      trackCount: row.data?.tracks?.length || 0,
    });
  }
  for (const item of disk.projects || []) byId.set(item.id, item);
  return {
    folder: disk.folder || '',
    lastId: disk.lastId,
    projects: [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
  };
}

export async function loadProject(id) {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
    if (res.ok) {
      const payload = await res.json();
      return normalizeProject(payload?.data ?? payload);
    }
  } catch { /* çevrimdışı */ }
  try {
    const row = await runIdb('readonly', (s) => s.get(id));
    return row ? normalizeProject(row.data) : null;
  } catch { return null; }
}

export async function deleteProject(id) {
  try { await api(`projects/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch { /* yok */ }
  try { await runIdb('readwrite', (s) => s.delete(id)); } catch { /* yok */ }
}

async function putDisk(p, { keepalive = false } = {}) {
  const res = await fetch(`/api/projects/${encodeURIComponent(p.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p),
    keepalive,
  });
  if (!res.ok) throw new Error('Proje diske kaydedilemedi.');
  return res.json();
}

let saveTimer = null, dirty = false, askedPersist = false;
const setSaved = (s) => { if (state.saved !== s) { state.saved = s; emit('saved'); } };

function scheduleSave() {
  dirty = true;
  if (state.saved === 'stale') return;
  setSaved('pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
}

/** Değişiklik olsun olmasın projeyi hemen diske (.syntmix) ve tarayıcıya kaydeder. */
export async function saveProjectNow() {
  if (!state.project) return false;
  clearTimeout(saveTimer);
  dirty = false;
  setSaved('pending');
  const p = state.project;
  try {
    await putDisk(p);
    await putIdb(p);
    channel?.postMessage({ id: p.id, tab: TAB });
    try { localStorage.setItem(LAST_KEY, p.id); } catch { /* gizli pencere */ }
    if (!askedPersist) { askedPersist = true; navigator.storage?.persist?.(); }
    if (!dirty) setSaved('ok');
    return true;
  } catch (err) {
    console.error('Diske kaydedilemedi, tarayıcı yedeği deneniyor', err);
    try {
      await putIdb(p);
      setSaved('ok');
      return true;
    } catch {
      dirty = true;
      setSaved('error');
      return false;
    }
  }
}

export async function flush({ keepalive = false } = {}) {
  clearTimeout(saveTimer);
  if (!dirty || !state.project || state.saved === 'stale') return;
  dirty = false;
  const p = state.project;
  try {
    if (keepalive) {
      fetch(`/api/projects/${encodeURIComponent(p.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(p),
        keepalive: true,
      }).catch(() => {});
      putIdb(p);
      try { localStorage.setItem(LAST_KEY, p.id); } catch { /* yok */ }
      return;
    }
    await putDisk(p);
    await putIdb(p);
    channel?.postMessage({ id: p.id, tab: TAB });
    try { localStorage.setItem(LAST_KEY, p.id); } catch { /* gizli pencere */ }
    if (!askedPersist) { askedPersist = true; navigator.storage?.persist?.(); }
    if (!dirty && state.saved === 'pending') setSaved('ok');
  } catch (err) {
    console.error('Kaydedilemedi', err);
    try { await putIdb(p); if (!dirty && state.saved === 'pending') setSaved('ok'); }
    catch { dirty = true; setSaved('error'); }
  }
}
addEventListener('pagehide', () => flush({ keepalive: true }));
document.addEventListener('visibilitychange', () => { if (document.hidden) flush({ keepalive: true }); });

const TAB = uid();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('synt-studio') : null;
if (channel) channel.onmessage = ({ data }) => {
  if (data.tab !== TAB && data.id === state.project?.id && state.saved !== 'stale') { clearTimeout(saveTimer); setSaved('stale'); }
};

export async function openProject(project, { store = false } = {}) {
  await flush();
  before = null;
  undoStack.length = redoStack.length = 0;
  dirty = false;
  let missingSongs = 0;
  if (songs.size) {
    for (const d of DECKS) {
      if (project.decks[d] && !songs.has(project.decks[d].id)) {
        project.decks[d] = null;
        missingSongs++;
      }
    }
  }
  state.project = project;
  Object.assign(state, {
    trackId: project.tracks[0]?.id ?? null,
    view: 'timeline',
    clipId: null,
    focus: DECKS.some((d) => project.decks[d]) ? 'audio' : 'synth',
  });
  state.noteClips.clear(); state.notes.clear();
  setSaved('ok');
  emit('project');
  if (store) {
    await saveProjectNow();
  } else {
    try { localStorage.setItem(LAST_KEY, project.id); } catch { /* gizli pencere */ }
    fetch(`/api/projects/${encodeURIComponent(project.id)}/select`, { method: 'POST' }).catch(() => {});
  }
  await refresh();
  if (missingSongs) {
    emit('toast', `Projedeki ${missingSongs} şarkı kitaplıkta bulunamadı; mevcut şarkılar ve Synthesizer kanalları yüklendi.`);
  }
}
export const lastProjectId = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };

/* ---------- Sunucu ve şarkı kitaplığı ---------- */

export async function api(path, options = {}) {
  let res;
  try { res = await fetch(`/api/${path}`, options); } catch { throw new Error('Sunucuya ulaşılamıyor. Açtığın pencere kapandıysa baslat.bat ile yeniden aç.'); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Beklenmedik bir hata oldu.');
  return res;
}
const json = async (path, options) => (await api(path, options)).json();
const busy = (s) => s.status !== 'ready' && s.status !== 'error';

let pollTimer;
export async function refresh() {
  clearTimeout(pollTimer);
  let list;
  try { list = await json('songs'); state.offline = false; } catch (err) {
    if (!state.offline) emit('toast', err.message);
    state.offline = true;
    pollTimer = setTimeout(refresh, 3000);
    return;
  }
  songs.clear();
  for (const s of list) songs.set(s.id, s);
  if (state.project) {
    for (const d of DECKS) if (state.project.decks[d] && !songs.has(state.project.decks[d].id)) state.project.decks[d] = null;
    // Şarkı 6 kanala yükseldiyse peaks verisini yeniden çek
    await Promise.all([...new Set(DECKS.map((d) => deckSong(d)))].filter((s) => {
      if (s?.status !== 'ready') return false;
      const cached = peaks.get(s.id);
      return !cached || cached._rev !== s.rev || cached._count !== stemsOf(s).length;
    }).map(loadPeaks));
    settle();
  }
  emit('songs');
  if (list.some(busy)) pollTimer = setTimeout(refresh, 700);
}

async function loadPeaks(song) {
  const stemList = stemsOf(song);
  const all = new Uint8Array(await (await api(`songs/${song.id}/peaks?v=${song.rev || 1}`)).arrayBuffer());
  const n = Math.floor(all.length / stemList.length);
  const set = Object.fromEntries(stemList.map(([s], i) => [s, all.subarray(i * n, (i + 1) * n)]));
  set.max = Math.max(1, all.reduce((m, v) => Math.max(m, v), 0));
  set._rev = song.rev;
  set._count = stemList.length;
  peaks.set(song.id, set);
}

function settle() {
  const p = state.project;
  const main = MAIN.filter((d) => deckSong(d)?.status === 'ready' && peaks.has(p.decks[d].id));
  const freshOnes = main.filter((d) => p.decks[d].fresh);
  if (!freshOnes.length) return;
  const settled = main.filter((d) => !p.decks[d].fresh);
  if (settled.length >= 2) {
    // 3., 4., ... şarkı eklendi: mevcut mixe dokunmadan yeni şarkıyı ortak tempo ve tona eşle!
    edit((proj) => {
      for (const d of freshOnes) syncDeckToMix(proj, songs, d, settled[0]);
    });
  } else {
    edit((proj) => arrange(proj, main, true));
  }
  emit('placed');
}

const parentOf = (proj, d) => { const p = proj.decks[proj.decks[d].from]; return p?.id === proj.decks[d].id ? p : null; };
function arrange(proj, main, keep) {
  const kept = keep ? main.filter((d) => !proj.decks[d].fresh).map((d) => [d, proj.decks[d].clips, proj.decks[d].mult, proj.decks[d].stems, isEdited(proj.decks[d])]) : [];
  if (main.length >= 2) autoMix(proj, songs, main); else soloMix(proj, songs, main[0]);
  for (const [d, clips, was, stems, edited] of kept) {
    const { mult } = proj.decks[d];
    proj.decks[d].stems = stems;
    if (edited) {
      Object.assign(proj.decks[d], { clips, mult: was });
      setMult(songs.get(proj.decks[d].id), proj.decks[d], mult);
    }
  }
  for (const d of EXTRA) if (proj.decks[d]) {
    if (!keep) { proj.decks[d] = null; continue; }
    const song = songs.get(proj.decks[d].id), parent = parentOf(proj, d);
    setMult(song, proj.decks[d], parent?.mult ?? syncMult(song, proj.bpm));
    if (parent) Object.assign(proj.decks[d], { semi: parent.semi, cents: parent.cents });
  }
}

export async function setSong(d, id) {
  state.focus = 'audio';
  edit((p) => { p.decks[d] = newDeck(id); });
  await refresh();
}
export async function upload(d, file, stemsCount = prefs.stemsMode) {
  const mode = stemsCount === 6 ? 6 : 4;
  emit('toast', `“${file.name}” alınıyor (${mode} kanal)…`);
  const song = await json(`songs?name=${encodeURIComponent(file.name)}&stems=${mode}`, {
    method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
  });
  await setSong(d, song.id);
}
export async function upgradeSongTo6(id) {
  const song = await json(`songs/${id}/upgrade6`, { method: 'POST' });
  peaks.delete(id);
  songs.set(id, song);
  emit('songs');
  await refresh();
}
export async function removeSong(id) {
  await api(`songs/${id}`, { method: 'DELETE' });
  peaks.delete(id);
  await refresh();
  changed();
}

function regrid(was, now) {
  songs.set(now.id, now);
  const fix = (proj) => { for (const d of DECKS) if (proj.decks[d]?.id === now.id) remapDeck(was, now, proj.decks[d]); return proj; };
  fix(state.project);
  for (const stack of [undoStack, redoStack]) stack.forEach((text, i) => { stack[i] = JSON.stringify(fix(JSON.parse(text))); });
  emit('regrid');
}
export async function fixSong(id, body) {
  const was = songs.get(id), song = await json(`songs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
  if (body.bpm) regrid(was, song); else songs.set(id, song);
}
export async function detectSong(id) {
  const was = songs.get(id);
  regrid(was, await json(`songs/${id}/detect`, { method: 'POST' }));
}
export async function transcribeStem(songId, params) {
  return json(`songs/${songId}/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export function match(keep = false) {
  const main = mainDecks().map((x) => x.d);
  if (!main.length) return;
  edit((p) => arrange(p, main, keep));
  emit('placed');
}
export function retune() {
  const main = mainDecks().map((x) => x.d);
  if (main.length >= 2) edit((p) => {
    matchKeys(p, songs, main);
    for (const d of EXTRA) if (p.decks[d]) { const par = parentOf(p, d); if (par) Object.assign(p.decks[d], { semi: par.semi, cents: par.cents }); }
  });
  emit('change');
}

export async function bootStore() {
  // Önce şarkı kitaplığını al ki proje açılırken şarkılar hazır olsun.
  await refresh();
  let project = null;
  let migrated = false;

  // 1) Diskteki son açılan/kaydedilen proje (.syntmix)
  try {
    const res = await fetch('/api/projects/last');
    if (res.ok) {
      const payload = await res.json();
      if (payload?.data) project = normalizeProject(payload.data);
    }
  } catch { /* diskte henüz proje yok */ }

  // 2) Diskte yoksa tarayıcı IndexedDB'deki son projeyi diske taşı
  if (!project) {
    const last = lastProjectId();
    if (last) {
      try {
        const row = await runIdb('readonly', (s) => s.get(last));
        if (row) { project = normalizeProject(row.data); migrated = true; }
      } catch (err) { console.error(err); }
    }
  }

  // 3) Eski Mikser kaydı varsa diske taşı
  if (!project) {
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_MIX_KEY));
      if (legacy && (legacy.a || legacy.b)) {
        project = normalizeProject(legacy);
        project.name = 'Mevcut mix';
        migrated = true;
      }
    } catch { /* yok */ }
  }

  await openProject(project || newProject(), { store: migrated });
}
