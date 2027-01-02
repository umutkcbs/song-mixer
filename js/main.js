// Birleşik Synt Mikser stüdyosu: üst çubuk, proje yönetimi, şarkı desteleri, kısayollar ve 60fps ekran döngüsü.
import {
  BAR, BASE_MAIN, DECKS, DECK_NAMES, DRUMS, EXTRA, MAIN, NOTES, PIANO_KEYS,
  bpmOf, clamp, clock, dec, defaultDeckFx, isEdited, isSynced, keyName, multFor,
  newAudioClip, newProject, normalizeProject, playBpm, setMult, signed, spansOf, speed, stemsOf, syncMult, uid,
} from './model.js';
import {
  state, prefs, setPref, songs, on, emit, edit, beginEdit, commitEdit,
  undo, redo, canUndo, canRedo, deckSong, readyDecks, mainDecks,
  setSong, upload, upgradeSongTo6, removeSong, fixSong, detectSong, match, retune, refresh,
  openProject, loadProject, listProjects, deleteProject, flush, saveProjectNow, bootStore, selectedTrack,
  addCue, removeCue, renameCue, setDeckCollapsed, setAllDecksCollapsed,
} from './store.js';
import {
  player, ensureAudio, heardBeat, mixEnd, toggle, stop, seek, record,
  live, noteOn, noteOff, allNotesOff, level, waveData, applyLevels, applyDeckFx,
  setLiveFxPad, isLiveFxActive, releaseAllLiveFx, renderMix, toMp3,
} from './player.js';
import { LIVE_FX_PADS } from './live-fx.js';
import { waves, colorOf, frame, redraw, zoom, fit, stepOf } from './view.js';
import { setFade,
  board, copy, cut, duplicate, extract, homeOf, mergeBack, moveBy, paste,
  remove, select, selectAll, selection, setSnap, snap, split,
} from './clips.js';
import { curves, clearCurve, removePoint, setKind, stretchOf, toggleCurves } from './curves.js';
import { $, h, icon, btn, menu, menuOpen, dialog, ask, toast, download } from './ui/dom.js';
import { paintKeys, shiftOctave, isMusicalTyping } from './ui/instrument.js';
import * as synthLanes from './ui/synth-lanes.js';
import * as editor from './ui/editor.js';
import { openTranscribeDialog } from './ui/transcribe.js';

on('toast', toast);
const guard = (fn) => async (...args) => { try { await fn(...args); } catch (err) { toast(err.message); } };
const NAME = DECK_NAMES;

/* ---------- Üst çubuk ---------- */

const nameInput = $('#project-name');
nameInput.addEventListener('change', () => {
  const v = nameInput.value.trim();
  if (v) edit((p) => { p.name = v; });
  nameInput.value = state.project.name;
});
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') {
    if (e.key === 'Escape') nameInput.value = state.project.name;
    nameInput.blur();
  }
});

const tempoInput = $('#tempo');
const setTempo = (v) => {
  const mults = readyDecks().map((x) => x.deck.mult);
  if (Number.isFinite(v)) {
    const lo = Math.max(40, ...mults.map((k) => 30 * k));
    const hi = Math.min(240, ...mults.map((k) => 300 * k));
    edit((p) => { p.bpm = clamp(v, lo, hi); });
  }
  renderTop();
};
tempoInput.title = 'Ortak tempo (BPM): hem şarkıları hem Synthesizer kanallarını birlikte hızlandırır veya yavaşlatır.';
tempoInput.addEventListener('change', () => setTempo(parseFloat(tempoInput.value.replace(',', '.'))));
tempoInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') renderTop(); tempoInput.blur(); }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setTempo(state.project.bpm + (e.key === 'ArrowUp' ? 1 : -1)); }
});

function slider(input, set) {
  input.addEventListener('input', () => { beginEdit(); set(+input.value); applyLevels(); });
  input.addEventListener('change', () => { commitEdit(); input.blur(); });
  input.addEventListener('dblclick', () => { edit(() => set(1)); applyLevels(); });
  return input;
}
slider($('#master'), (v) => { state.project.master = v; });

const eraseTimeline = (close = false) => {
  if (curves.on) { removePoint(); return; }
  if (synthLanes.synthAuto.on) { synthLanes.removeAutoPoint(); return; }
  if (state.noteClips.size) { synthLanes.deleteNoteClips(); return; }
  remove(close);
};

const act = {
  menu: () => menu($('[data-act=menu]'), [
    { label: 'Kayıtlı projelerim…', hint: 'Disk', action: projectList },
    { label: 'Projeyi şimdi kaydet', hint: 'Ctrl+S', action: saveNow },
    { label: 'Yeni proje', action: async () => { stop(); await openProject(newProject()); } },
    '-',
    { label: 'Proje dosyası aç…', hint: '.syntmix / .synt', action: openProjectFilePicker },
    { label: 'Farklı kaydet (dosya)…', hint: '.syntmix', action: exportProjectFile },
  ]),
  openProj: openProjectFilePicker,
  start: () => seek(state.project.loop.on ? state.project.loop.start : 0),
  play: () => {
    if (!player.playing && !mixEnd()) {
      toast('Proje henüz boş. Yukarıdan şarkı ekle ya da bir Synthesizer kanalına kayıt yap / çift tıkla.');
      return;
    }
    toggle();
  },
  record: () => {
    if (state.view === 'clip') synthLanes.closeEditor();
    if (!selectedTrack()) synthLanes.addSynthTrack('melody');
    record();
  },
  slower: () => setTempo(Math.ceil(state.project.bpm - 1.0001)),
  faster: () => setTempo(Math.floor(state.project.bpm + 1.0001)),
  loop: synthLanes.toggleLoop,
  metro: () => setPref('metro', !prefs.metro),
  quant: () => setPref('quant', !prefs.quant),
  undo, redo, help, fit,
  theme: () => {
    const next = prefs.theme === 'xp-dark' ? 'classic' : 'xp-dark';
    setPref('theme', next);
    applyTheme();
    toast(next === 'xp-dark' ? 'Tema: XP Fütüristik Karanlık' : 'Tema: Klasik (orijinal)');
  },
  zoomIn: () => zoom(1.5),
  zoomOut: () => zoom(1 / 1.5),
  split: () => {
    if (state.noteClips.size || (state.focus === 'synth' && !selection.size)) {
      if (!synthLanes.splitNoteClipsAt()) split();
    } else {
      if (!split()) synthLanes.splitNoteClipsAt();
    }
  },
  copy: () => { if (state.noteClips.size) synthLanes.copyNoteClips(); else copy(); },
  paste: () => {
    if (state.focus === 'synth' && synthLanes.hasNoteClipboard() && !board) synthLanes.pasteNoteClips();
    else if (board) paste();
    else if (synthLanes.hasNoteClipboard()) synthLanes.pasteNoteClips();
    else toast('Pano boş. Önce bir parça veya synth bloğu kopyala.');
  },
  remove: () => eraseTimeline(),
  extract,
  curve: () => { if (!curves.on && synthLanes.synthAuto.on) synthLanes.toggleSynthAuto(false); toggleCurves(); },
  synthAuto: () => { if (!synthLanes.synthAuto.on && curves.on) toggleCurves(false); synthLanes.toggleSynthAuto(); },
  liveFx: () => toggleFxDock(),
  addCue: () => {
    const c = addCue(heardBeat());
    if (c) { toast(`“${c.name}” yer imi eklendi. Cetvelden veya 1–8 tuşlarıyla zıplayabilirsin.`); redraw(); }
  },
  editNotes: () => { if (state.noteClips.size === 1) synthLanes.openEditor([...state.noteClips][0]); },
  addSong: () => {
    const free = MAIN.find((d) => !state.project.decks[d]);
    if (!free) { toast(`En fazla ${MAIN.length} şarkı katmanı (A–F) eklenebilir.`); return; }
    library(free);
  },
  addSynth: (e) => synthLanes.addSynthMenu(e.currentTarget),
  match: async () => {
    if (!(await mayReset())) return;
    match();
    toast('Tempo, ton ve ses düzeyi yeniden eşlendi. Beğenmezsen geri al.');
  },
  save: () => {
    const canExport = !!mixEnd();
    menu($('[data-act=save]'), [
      { label: 'Projeyi kaydet', hint: 'Ctrl+S', action: saveNow },
      { label: 'Proje dosyası kaydet (.syntmix)…', hint: 'Bilgisayara', action: exportProjectFile },
      '-',
      canExport && { label: 'MP3 olarak dışa aktar', hint: '320 kbps', action: () => exportMix('mp3') },
      canExport && { label: 'WAV olarak dışa aktar', hint: 'kayıpsız', action: () => exportMix('wav') },
      !canExport && { label: 'Ses dışa aktarma (proje boş)', action: () => toast('MP3/WAV almak için önce şarkı veya nota ekle.') },
    ]);
  },
};

const label = {
  start: 'Başa dön (Home)', slower: 'Tempoyu düşür', faster: 'Tempoyu artır',
  undo: 'Geri al (Ctrl+Z)', redo: 'Yinele (Ctrl+Shift+Z)', help: 'Kısayollar ve yardım',
  split: 'Çalma çizgisinin olduğu yerden böl (S)', copy: 'Seçiliyi kopyala (Ctrl+C)',
  paste: 'Yapıştır (Ctrl+V)', remove: 'Seçiliyi sil (Delete)', extract: 'Seçili ses parçasını yeni satıra ayır (Y)',
  curve: 'Ses eğrisi: şarkı kanallarının sesini noktalarla ayarla (E)',
  synthAuto: 'Synth otomasyonu: Synthesizer bloklarında Filtre (Cut), Reverb veya Ses eğrisi çiz',
  liveFx: 'Canlı DJ efekt pedleri (Tekrar, Drop, Yankı, Dub Eko, Plak Durdur) ve yer imleri',
  addCue: 'Çalma çizgisinin olduğu yere hızlı zıplama noktası (Cue) koy',
  editNotes: 'Seçili Synthesizer bloğunun notalarını aç',
  addSong: 'Mix’e yeni şarkı / ses katmanı ekle (A–F arası en çok 6 şarkı)',
  addSynth: 'Yeni Synthesizer veya Davul kanalı ekle',
  zoomIn: 'Yakınlaş', zoomOut: 'Uzaklaş', fit: 'Bütün projeyi sığdır',
};
for (const el of document.querySelectorAll('[data-act]')) {
  const { act: name, icon: ic } = el.dataset;
  if (ic) el.prepend(icon(ic));
  if (label[name]) { el.title = label[name]; el.setAttribute('aria-label', label[name]); }
  el.addEventListener('click', (e) => act[name](e));
}

const mayReset = async () => !readyDecks().some((x) => x.deck.from || isEdited(x.deck) || !isSynced(x.deck))
  || ask('Yaptığın düzenleme sıfırlansın mı?', 'Baştan eşleyince şarkılar kesilmemiş haline ve ortak tempoya döner, ses eğrileri ve ayrı satırlar silinir. Synthesizer kanalların korunur.', 'Baştan eşle');

const snapSelect = $('#snap');
snapSelect.value = String(snap.size);
snapSelect.addEventListener('change', () => { setSnap(+snapSelect.value); snapSelect.blur(); redraw(); });

const autoParamSel = $('#auto-param-sel');
autoParamSel.addEventListener('change', () => { synthLanes.setSynthAutoParam(autoParamSel.value); autoParamSel.blur(); });

function renderEdit() {
  const anyAudio = selection.size > 0;
  const anySynth = state.noteClips.size > 0;
  const hasDecks = readyDecks().length > 0;
  const hasSynthClips = state.project?.tracks.some((t) => t.clips.length);
  const hasAnyClips = hasDecks || hasSynthClips;
  const autoOn = synthLanes.synthAuto.on;
  $('[data-act=split]').disabled = !hasAnyClips || !!player.rec;
  $('[data-act=copy]').disabled = (!anyAudio && !anySynth) || !!player.rec;
  $('[data-act=paste]').disabled = (!board && !synthLanes.hasNoteClipboard()) || !!player.rec;
  $('[data-act=remove]').disabled = (curves.on ? !curves.active : autoOn ? !synthLanes.synthAuto.active : (!anyAudio && !anySynth)) || !!player.rec;
  $('[data-act=extract]').disabled = !anyAudio || !!player.rec;
  $('[data-act=curve]').disabled = !hasDecks;
  $('[data-act=curve]').setAttribute('aria-pressed', String(curves.on));
  $('[data-act=synthAuto]').disabled = !hasSynthClips;
  $('[data-act=synthAuto]').setAttribute('aria-pressed', String(autoOn));
  autoParamSel.hidden = !autoOn;
  if (autoOn) autoParamSel.value = synthLanes.synthAuto.param;
  $('[data-act=liveFx]').setAttribute('aria-pressed', String(fxDockOpen));
  $('[data-act=editNotes]').disabled = state.noteClips.size !== 1 || !!player.rec;
  $('[data-act=addSong]').disabled = MAIN.every((d) => !!state.project?.decks?.[d]);
}
on('select curves synth-auto project change transport', renderEdit);
on('synth-auto', () => { if (synthLanes.synthAuto.on && curves.on) toggleCurves(false); });
on('curves', () => { if (curves.on && synthLanes.synthAuto.on) synthLanes.toggleSynthAuto(false); });

/* ---------- Canlı DJ FX Pedleri ve Yer İmleri (Cue) Paneli ---------- */

let fxDockOpen = false;
const fxDock = $('#fx-dock');
const fxPadButtons = new Map();

function buildFxDock() {
  fxPadButtons.clear();
  const pads = LIVE_FX_PADS.map((p) => {
    const el = h('button', { type: 'button', class: 'btn on-screen fx-pad', title: p.tip, data: { fx: p.id } }, p.name);
    const down = (e) => { if (e.button) return; e.preventDefault(); el.setPointerCapture?.(e.pointerId); setLiveFxPad(p.id, true); };
    const up = () => setLiveFxPad(p.id, false);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    fxPadButtons.set(p.id, el);
    return el;
  });
  const cuesBox = h('div', { class: 'cue-pills', id: 'cue-pills' });
  fxDock.replaceChildren(
    h('span', { class: 'fx-label' }, 'Canlı FX'),
    h('div', { class: 'cluster fx-pads' }, pads),
    h('span', { class: 'spacer' }),
    h('span', { class: 'fx-label' }, 'Cue'),
    cuesBox,
  );
  renderCuePills();
}

function renderCuePills() {
  const box = $('#cue-pills');
  if (!box) return;
  const cues = state.project?.cues || [];
  if (!cues.length) {
    box.replaceChildren(h('span', { class: 'fx-empty' }, '+ Cue ile veya cetvele sağ tıklayıp yer imi koy'));
    return;
  }
  box.replaceChildren(...cues.map((c, i) => h('button', {
    type: 'button',
    class: 'btn on-screen cue-pill',
    style: { '--cc': c.color },
    title: `${c.name} · ${Math.floor(c.beat / BAR) + 1}. ölçü (tıkla: git, sağ tık: düzenle)`,
    onclick: () => seek(c.beat),
    oncontextmenu: (e) => { e.preventDefault(); emit('cue-menu', { x: e.clientX, y: e.clientY, cue: c }); },
  }, h('kbd', {}, String(i + 1)), h('span', {}, c.name))));
}

function toggleFxDock(open = !fxDockOpen) {
  fxDockOpen = open;
  fxDock.hidden = !fxDockOpen;
  if (fxDockOpen && !fxDock.childElementCount) buildFxDock();
  if (fxDockOpen) renderCuePills();
  renderEdit();
  redraw();
}

on('livefx', () => {
  for (const [id, el] of fxPadButtons) el.classList.toggle('active', isLiveFxActive(id));
});
on('project change', renderCuePills);
on('ruler-menu', ({ x, y, beat }) => {
  menu(pointAt(x, y), [
    { label: `Buraya yer imi ekle (${Math.floor(beat / BAR) + 1}. ölçü)`, action: () => { addCue(beat); redraw(); } },
    { label: 'Intro işaretçisi ekle', action: () => { addCue(beat, 'Intro'); redraw(); } },
    { label: 'Nakarat işaretçisi ekle', action: () => { addCue(beat, 'Nakarat'); redraw(); } },
    { label: 'Drop işaretçisi ekle', action: () => { addCue(beat, 'Drop'); redraw(); } },
  ]);
});
on('cue-menu', ({ x, y, cue }) => {
  menu(pointAt(x, y), [
    { label: 'Adını değiştir…', action: () => cueRenameDialog(cue) },
    { label: 'Yer imini sil', danger: true, action: () => { removeCue(cue.id); redraw(); } },
  ]);
});
function cueRenameDialog(cue) {
  const input = h('input', { type: 'text', maxlength: 24, value: cue.name, 'aria-label': 'Yer imi adı' });
  const box = dialog('Yer imini adlandır', h('div', {},
    h('div', { class: 'cluster' }, input),
    h('footer', {}, btn({ text: 'Kaydet', cls: 'primary', onclick: () => { renameCue(cue.id, input.value); box.close(); redraw(); } }))));
  input.focus(); input.select();
}

const pointAt = (x, y) => ({ getBoundingClientRect: () => ({ left: x, right: x, top: y - 6, bottom: y - 6 }), contains: () => false, setAttribute() {}, focus() {} });
const KINDS = [['smooth', 'Yumuşak geçiş'], ['line', 'Düz geçiş'], ['step', 'Keskin geçiş (aniden)']];
on('curve-menu', ({ x, y, spot }) => {
  const left = stretchOf(spot), items = [
    ...(left < 0 ? [] : KINDS.map(([kind, text]) => ({ label: text, checked: spot.points[left].kind === kind, action: () => setKind(spot, left, kind) }))),
    left >= 0 && '-',
    spot.index >= 0 && { label: 'Noktayı sil', hint: 'Delete', danger: true, action: () => removePoint({ clip: spot.clip.id, stem: spot.stem, index: spot.index }) },
    spot.points.length > 0 && { label: 'Bu satırdaki eğriyi sil', danger: true, action: () => clearCurve(spot) },
  ].filter(Boolean);
  if (items.length) menu(pointAt(x, y), items); else toast('Önce satıra tıklayıp nokta ekle.');
});
on('clip-menu', ({ x, y, at, onClip, d, span }) => {
  menu(pointAt(x, y), [
    onClip && { label: 'Buradan böl', hint: 'S', action: () => split(at) },
    onClip && { label: 'Bu parçayı notalara dönüştür…', hint: 'Synt', action: () => openTranscribeDialog(d, 'bass', { onlyClipId: span?.clip.id }) },
    onClip && '-',
    onClip && { label: 'Fade in (yavaşça açıl): 1 ölçü', action: () => setFade(['fadeIn'], BAR) },
    onClip && { label: 'Fade in (yavaşça açıl): 4 ölçü', action: () => setFade(['fadeIn'], BAR * 4) },
    onClip && { label: 'Fade out (yavaşça kısıl): 1 ölçü', action: () => setFade(['fadeOut'], BAR) },
    onClip && { label: 'Fade out (yavaşça kısıl): 4 ölçü', action: () => setFade(['fadeOut'], BAR * 4) },
    onClip && { label: 'Fade’leri kaldır', action: () => setFade(['fadeIn', 'fadeOut'], 0) },
    onClip && '-',
    onClip && { label: 'Kes', hint: 'Ctrl+X', action: cut },
    onClip && { label: 'Kopyala', hint: 'Ctrl+C', action: () => copy() },
    onClip && { label: 'Çoğalt', hint: 'Ctrl+D', action: duplicate },
    onClip && { label: 'Yeni satıra ayır', hint: 'Y', action: extract },
    onClip && { label: 'Ses eğrisini düzenle', hint: 'E', action: () => toggleCurves(true) },
    board && { label: 'Buraya yapıştır', hint: 'Ctrl+V', action: () => paste({ at }) },
    board && { label: 'Araya yapıştır, sonrasını ileri it', hint: 'Ctrl+Shift+V', action: () => paste({ at, insert: true }) },
    onClip && '-',
    onClip && { label: 'Sil', hint: 'Delete', danger: true, action: () => remove() },
    onClip && { label: 'Sil ve boşluğu kapat', hint: 'Shift+Delete', danger: true, action: () => remove(true) },
  ]);
});

let exporting = false, detecting = false;
async function exportMix(kind) {
  if (exporting) return;
  exporting = true;
  renderStatus();
  try {
    const { blob, cut: cutDb } = await renderMix();
    const deckNames = [...new Set(readyDecks().map((x) => x.song.name))];
    const baseName = deckNames.length ? deckNames.join(' × ') : state.project.name;
    download(kind === 'mp3' ? await toMp3(blob) : blob, `${baseName}.${kind}`);
    toast(cutDb > 0.1 ? `Ses indirildi. Patlamasın diye tamamı ${dec(cutDb)} dB kısıldı.` : 'Ses dosyası indirildi.');
  } catch (err) { toast(err.message); }
  exporting = false;
  renderStatus();
}

function setButton(name, ic, text) {
  const el = $(`[data-act=${name}]`);
  if (el.dataset.shown === ic + text) return;
  el.dataset.shown = ic + text;
  el.replaceChildren(icon(ic), h('span', {}, text));
}

function applyTheme() {
  const mode = prefs.theme === 'classic' ? 'classic' : 'xp-dark';
  document.body.dataset.theme = mode;
  const el = $('[data-act=theme] span');
  if (el) el.textContent = mode === 'xp-dark' ? 'XP Dark' : 'Klasik';
  redraw();
}

function renderTop() {
  const p = state.project;
  if (!p) return;
  if (document.activeElement !== nameInput) nameInput.value = p.name;
  if (document.activeElement !== tempoInput) tempoInput.value = dec(p.bpm);
  $('#master').value = p.master;
  document.title = `${p.name} · Synt Mikser`;
  const playingNormal = player.playing && !player.rec;
  setButton('play', playingNormal ? 'pause' : 'play', playingNormal ? (player.waiting ? 'Bekle…' : 'Duraklat') : 'Çal');
  setButton('record', player.rec ? 'stop' : 'rec', player.rec ? 'Bitir' : 'Kayıt');
  document.body.classList.toggle('is-recording', !!player.rec);
  $('[data-act=play]').disabled = !!player.rec;
  $('[data-act=undo]').disabled = !canUndo();
  $('[data-act=redo]').disabled = !canRedo();
  $('[data-act=save]').disabled = false;
  $('[data-act=match]').disabled = mainDecks().length < 2;
  for (const [name, v] of [['loop', p.loop.on], ['metro', prefs.metro], ['quant', prefs.quant]]) {
    $(`[data-act=${name}]`).setAttribute('aria-pressed', String(v));
  }
}

function renderStatus() {
  $('#status').textContent = exporting ? 'Kaydediliyor…' : detecting ? 'Tempo aranıyor…'
    : player.loading ? `Hazırlanıyor ${player.needed - player.loading}/${player.needed}` : '';
}
on('transport', () => { renderTop(); redraw(); });
on('loading', renderStatus);
on('prefs', renderTop);

on('saved project', () => {
  const s = state.saved;
  $('#saved').textContent = { ok: 'Kaydedildi', pending: 'Kaydediliyor…', error: 'Kaydedilemedi!', stale: 'Başka sekmede değişti' }[s];
  $('#saved').dataset.state = s;
  if (s === 'error') toast('Proje tarayıcıya kaydedilemedi. Proje menüsünden dosya olarak indir.');
  if (s === 'stale') staleDialog();
});

function staleDialog() {
  stop();
  const el = dialog('Bu proje başka bir sekmede değişti', h('div', {},
    h('p', {}, 'İki sekme birbirinin üzerine yazmasın diye kaydetme durduruldu. Son halini yükleyip devam edebilirsin.'),
    h('footer', {}, btn({ text: 'Son halini yükle', cls: 'primary', onclick: async () => {
      const p = await loadProject(state.project.id);
      if (p) await openProject(p);
      el.close();
    } }))));
}

/* ---------- Proje listesi ve dosya içe/dışa aktarma ---------- */

async function saveNow() {
  const ok = await saveProjectNow();
  if (ok) toast(`“${state.project.name}” kaydedildi. Uygulamayı kapatıp açınca kaldığın yerden devam edebilirsin.`);
}

async function openProjectFilePicker() {
  if ('showOpenFilePicker' in window) {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: 'Synt Mikser Projesi', accept: { 'application/json': ['.syntmix', '.synt', '.json'] } }],
      });
      await importProjectFile(await handle.getFile());
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  $('#proj-file').click();
}

async function projectList() {
  await flush();
  const box = h('div', { class: 'projects' });
  const folderHint = h('p', { class: 'muted proj-folder', hidden: true });
  const actions = h('div', { class: 'cluster lib-top' },
    btn({ icon: 'plus', text: 'Yeni proje', cls: 'primary', onclick: async () => { stop(); await openProject(newProject()); el.close(); } }),
    btn({ icon: 'save', text: 'Mevcut projeyi kaydet', onclick: async () => { await saveNow(); draw(); } }),
    btn({ icon: 'open', text: 'Dosyadan aç (.syntmix)', onclick: () => { el.close(); openProjectFilePicker(); } }));
  const el = dialog('Projelerim', h('div', {}, actions, folderHint, box), { wide: true });
  const fmt = new Intl.DateTimeFormat('tr', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const draw = async () => {
    let res;
    try { res = await listProjects(); } catch { box.replaceChildren(h('p', {}, 'Kayıtlı projelere ulaşılamıyor.')); return; }
    if (res.folder) { folderHint.hidden = false; folderHint.textContent = `Proje klasörü: ${res.folder}`; }
    const list = res.projects;
    if (!list.length) { box.replaceChildren(h('p', {}, 'Henüz kayıtlı proje yok. “Mevcut projeyi kaydet” ile hemen kaydedebilirsin.')); return; }
    box.replaceChildren(...list.map((row) => {
      const current = row.id === state.project.id;
      const meta = [
        `${dec(row.bpm || 120, 0)} BPM`,
        row.songCount ? `${row.songCount} şarkı` : null,
        row.trackCount ? `${row.trackCount} synth` : null,
        current ? 'Şu an açık' : row.updatedAt ? fmt.format(row.updatedAt) : null,
      ].filter(Boolean).join(' · ');
      const open = async () => {
        try {
          const p = await loadProject(row.id);
          if (!p) { toast('Proje dosyası açılamadı.'); return; }
          stop();
          await openProject(p);
          el.close();
          toast(`“${p.name}” açıldı.`);
        } catch (err) { toast(err.message); }
      };
      return h('div', { class: 'project' },
        h('button', { type: 'button', class: 'project-open', onclick: current ? () => el.close() : open },
          h('strong', {}, row.name),
          h('small', {}, meta)),
        btn({ icon: 'save', label: `${row.name} dosyasını .syntmix olarak indir`, onclick: async () => {
          const p = current ? state.project : await loadProject(row.id);
          if (p) await exportProjectFile(p);
        } }),
        btn({ icon: 'copy', label: `${row.name} projesini kopyala`, onclick: async () => {
          const p = current ? structuredClone(state.project) : await loadProject(row.id);
          if (!p) return;
          p.id = uid(); p.name = `${row.name} kopya`;
          stop(); await openProject(p, { store: true }); el.close();
        } }),
        btn({ icon: 'trash', label: `${row.name} projesini sil`, disabled: current, onclick: async () => {
          if (await ask('Proje silinsin mi?', `“${row.name}” diskten kalıcı olarak silinecek.`, 'Projeyi sil')) { await deleteProject(row.id); draw(); }
        } }));
    }));
  };
  draw();
}

async function exportProjectFile(proj = state.project) {
  const safeName = `${(proj.name || 'proje').replace(/[\\/:*?"<>|]/g, '-')}.syntmix`;
  const text = JSON.stringify(proj, null, 2);
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: safeName,
        types: [{ description: 'Synt Mikser Projesi', accept: { 'application/json': ['.syntmix'] } }],
      });
      const w = await handle.createWritable();
      await w.write(text);
      await w.close();
      toast(`“${safeName}” kaydedildi.`);
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  download(new Blob([text], { type: 'application/json' }), safeName);
  toast(`“${safeName}” indirildi.`);
}

async function importProjectFile(file) {
  let incoming;
  try {
    const raw = JSON.parse(await file.text());
    incoming = normalizeProject(raw?.data && typeof raw.data === 'object' ? raw.data : raw);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'Dosya okunamadı. Bir .syntmix veya .synt dosyası seç.' : err.message);
    return;
  }
  const hasCurrentSongs = readyDecks().length > 0;
  if (hasCurrentSongs && incoming.tracks.length && !DECKS.some((d) => incoming.decks[d])) {
    const el = dialog('Synt projesi nasıl açılsın?', h('div', {},
      h('p', {}, `“${incoming.name}” dosyasında ${incoming.tracks.length} Synthesizer/davul kanalı var. Şu anki mix’in içine mi eklensin yoksa ayrı proje olarak mı açılsın?`),
      h('footer', {},
        btn({ text: 'Ayrı proje olarak aç', onclick: async () => { el.close(); await openFromFile(incoming); } }),
        btn({ text: 'Bu mix’e kanalları ekle', cls: 'primary', onclick: () => {
          edit((p) => {
            for (const t of incoming.tracks) {
              t.id = uid();
              for (const c of t.clips) { c.id = uid(); for (const n of c.notes) n.id = uid(); }
              p.tracks.push(t);
            }
          });
          el.close();
          toast(`${incoming.tracks.length} kanal bu projeye eklendi.`);
        } }))));
    return;
  }
  await openFromFile(incoming);
}

async function openFromFile(project) {
  stop();
  await openProject(project, { store: true });
  toast(`“${project.name}” açıldı ve proje kitaplığına kaydedildi.`);
}

$('#proj-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importProjectFile(f); });

/* ---------- Şarkı desteleri (A, B ve ek satırlar) ---------- */

const STAGE = { queued: 'Sırada bekliyor', reading: 'Dosya okunuyor', separating: 'Vokal ve çalgılar ayrılıyor', analysing: 'Tempo ve ton bulunuyor' };

function makeDeck(d) {
  const isBase = BASE_MAIN.includes(d), isMain = MAIN.includes(d), extra = !isMain;
  const who = extra ? 'Ayrılan parçaların' : `${NAME[d]} şarkısının`;
  const root = $(`.deck[data-deck=${d}]`) ?? h('section', { class: 'deck', data: { deck: d }, 'aria-label': isMain ? `${NAME[d]} şarkısı` : 'Ayrılan parçalar', hidden: !isBase });
  if (!isBase) $('#decks').append(root);
  const deck = () => state.project?.decks?.[d], song = () => deckSong(d);
  const collapseBtn = btn({
    icon: 'down',
    label: 'Alt kanalları sıkıştır (tek satır görünüm)',
    cls: 'on-screen small collapse-btn',
    'aria-expanded': 'true',
    onclick: () => { setDeckCollapsed(d, !deck()?.collapsed); redraw(); },
  });
  const badge = h('span', { class: 'badge' }, NAME[d] || '');
  const title = h('button', { type: 'button', class: 'song-name', title: extra ? 'Şarkıdan ayırdığın parçalar. Bu satırın hızı, tonu ve sesi ayrıdır.' : 'Başka şarkı seç', disabled: extra, onclick: () => library(d) }, h('strong'), !extra && icon('down'));

  const bpm = h('input', { type: 'text', inputmode: 'decimal', maxlength: 6, 'aria-label': `${who} temposu`, title: 'Bu şarkının çalma hızı. Yalnızca bu şarkıyı etkiler.' });
  bpm.addEventListener('keydown', (e) => { if (e.key === 'Enter') bpm.blur(); if (e.key === 'Escape') { render(); bpm.blur(); } });
  const setSpeed = (v) => {
    const own = bpmOf(song()), to = clamp(v, Math.max(30, own / 2), Math.min(300, own * 2));
    if (Number.isFinite(v)) edit((p) => setMult(song(), deck(), multFor(to, p.bpm)));
    render();
  };
  bpm.addEventListener('change', () => setSpeed(parseFloat(bpm.value.replace(',', '.'))));
  const nowBpm = () => playBpm(deck(), state.project.bpm);
  const slower = btn({ icon: 'minus', label: 'Yalnızca bu şarkıyı yavaşlat', cls: 'on-screen', onclick: () => setSpeed(Math.ceil(nowBpm() - 1.0001)) });
  const faster = btn({ icon: 'plus', label: 'Yalnızca bu şarkıyı hızlandır', cls: 'on-screen', onclick: () => setSpeed(Math.floor(nowBpm() + 1.0001)) });
  const rate = h('span', { class: 'note' });

  const pitch = (n) => edit(() => { deck().semi = clamp(deck().semi + n, -12, 12); });
  const key = h('span', { class: 'key' });
  const semi = h('span', { class: 'num' });

  const bar = h('span', { class: 'num wide' });
  const gain = slider(h('input', { type: 'range', min: 0, max: 2, step: 0.01, 'aria-label': `${who} sesi` }), (v) => { deck().gain = v; });
  let fxOpen = false;
  const fxBtn = btn({ icon: 'fx', text: 'EQ', label: 'DJ Filtresi ve 3 bant EQ panelini aç/kapat', cls: 'on-screen', 'aria-pressed': 'false', onclick: () => {
    fxOpen = !fxOpen;
    fxRow.hidden = !fxOpen;
    fxBtn.setAttribute('aria-pressed', String(fxOpen));
    redraw();
  } });

  const more = btn({ icon: 'dots', label: 'Diğer işlemler', cls: 'on-screen', 'aria-haspopup': 'menu', onclick: (e) => {
    const fix = (body) => guard(async () => { await fixSong(deck().id, body); emit('change'); });
    const s = song();
    const is4Stem = stemsOf(s).length < 6;
    const ready = readyDecks();
    const allCollapsed = ready.length > 1 && ready.every((r) => r.deck.collapsed);
    menu(e.currentTarget, [
      { label: deck().collapsed ? 'Alt kanalları aç' : 'Alt kanalları sıkıştır', action: () => { setDeckCollapsed(d, !deck().collapsed); redraw(); } },
      ready.length > 1 && { label: allCollapsed ? 'Tüm şarkıları aç' : 'Tüm şarkıları sıkıştır', action: () => { setAllDecksCollapsed(!allCollapsed); redraw(); } },
      '-',
      { label: 'Kanalı notalara dönüştür…', hint: 'Synt', action: () => openTranscribeDialog(d, 'bass') },
      is4Stem && { label: '6 kanala yükselt (Gitar + Piyano)', hint: 'Demucs 6s', action: guard(async () => {
        toast(`“${s.name}” 6 kanala (Gitar + Piyano dahil) ayrılıyor…`);
        await upgradeSongTo6(s.id);
      }) },
      '-',
      !isSynced(deck()) && { label: 'Hızı mix temposuna eşitle', action: () => edit((p) => setMult(song(), deck(), syncMult(song(), p.bpm))) },
      !isSynced(deck()) && '-',
      { label: 'Ölçü başını 1 vuruş ileri al', action: fix({ shift: 1 }) },
      { label: 'Ölçü başını 1 vuruş geri al', action: fix({ shift: -1 }) },
      { label: 'Tonu düzelt…', action: () => keyDialog(song()) },
      { label: 'Algılanan tempoyu düzelt…', action: () => tempoDialog(song()) },
      !detecting && { label: 'Tempo ve tonu yeniden algıla', action: guard(async () => {
        toast('Tempo ve ton yeniden aranıyor.');
        detecting = true; renderStatus();
        try { await detectSong(deck().id); } finally { detecting = false; renderStatus(); }
        match(true);
        toast('Tempo ve ton yeniden algılandı, mix eşlendi.');
      }) },
      '-',
      extra && homeOf(d) && { label: 'Şarkının satırına geri koy', action: () => mergeBack(d) },
      !extra && { label: 'Şarkıyı kesilmemiş haline döndür', action: () => edit((p) => {
        deck().clips = [newAudioClip(spansOf(song(), deck())[0]?.clip.at ?? 0)];
        for (const e2 of EXTRA) if (p.decks[e2]?.from === d && p.decks[e2].id === deck().id) p.decks[e2] = null;
      }) },
      { label: extra ? 'Satırı sil' : 'Şarkıyı mix’ten çıkar', action: () => edit((p) => { p.decks[d] = null; }) },
    ]);
  } });

  const controls = h('div', { class: 'controls' },
    h('div', { class: 'cluster' }, slower, bpm, faster, h('span', { class: 'unit' }, 'BPM'), rate),
    h('div', { class: 'cluster' }, h('span', { class: 'unit' }, 'Ton'), btn({ icon: 'minus', label: 'Yarım ses kalınlaştır', cls: 'on-screen', onclick: () => pitch(-1) }), semi,
      btn({ icon: 'plus', label: 'Yarım ses incelt', cls: 'on-screen', onclick: () => pitch(1) }), key),
    h('div', { class: 'cluster' }, h('span', { class: 'unit' }, 'Yer'), btn({ icon: 'left', label: 'Sola kaydır', cls: 'on-screen', onclick: () => moveBy(d, -stepOf(), true) }), bar,
      btn({ icon: 'right', label: 'Sağa kaydır', cls: 'on-screen', onclick: () => moveBy(d, stepOf(), true) })),
    h('label', { class: 'cluster' }, h('span', { class: 'unit' }, 'Ses'), gain),
    fxBtn);
  const head = h('header', { class: 'deck-head' }, collapseBtn, badge, title, h('span', { class: 'spacer' }), controls, more);
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input, select')) return;
    if (deck()) { setDeckCollapsed(d, !deck().collapsed); redraw(); }
  });

  // Per-deck DJ Filtresi + 3 Bant EQ şeridi
  const ensureFx = () => (deck().fx ??= defaultDeckFx());
  const fxSlider = (min, max, step, keyNameFx, aria) => {
    const el = h('input', { type: 'range', min, max, step, value: 0, 'aria-label': aria, title: `${aria} (çift tık: sıfırla)` });
    el.addEventListener('input', () => { beginEdit(); ensureFx()[keyNameFx] = +el.value; applyDeckFx(d); updateFxLabels(); });
    el.addEventListener('change', () => { commitEdit(); el.blur(); });
    el.addEventListener('dblclick', () => { edit(() => { ensureFx()[keyNameFx] = 0; }); applyDeckFx(d); updateFxLabels(); });
    return el;
  };
  const fltSlider = fxSlider(-1, 1, 0.01, 'filter', 'DJ Filtresi (sol: LPF bas, sağ: HPF tiz)');
  const lowSlider = fxSlider(-18, 6, 0.5, 'low', 'Bas EQ');
  const midSlider = fxSlider(-18, 6, 0.5, 'mid', 'Orta EQ');
  const highSlider = fxSlider(-18, 6, 0.5, 'high', 'Tiz EQ');
  const fltOut = h('span', { class: 'fx-val' }, 'Düz');
  const lowOut = h('span', { class: 'fx-val' }, '0 dB');
  const midOut = h('span', { class: 'fx-val' }, '0 dB');
  const highOut = h('span', { class: 'fx-val' }, '0 dB');
  const lowKillBtn = btn({ text: 'Bas kes', cls: 'on-screen small-txt', label: 'Bas frekanslarını anında kes (DJ Kill)', onclick: () => {
    edit(() => { const f = ensureFx(); f.lowKill = !f.lowKill; });
    applyDeckFx(d);
    updateFxLabels();
  } });
  const resetFxBtn = btn({ text: 'Sıfırla', cls: 'on-screen small-txt', label: 'Filtre ve EQ ayarlarını sıfırla', onclick: () => {
    edit(() => { deck().fx = defaultDeckFx(); });
    applyDeckFx(d);
    updateFxLabels();
  } });

  function updateFxLabels() {
    const f = deck()?.fx || defaultDeckFx();
    const v = f.filter || 0;
    if (v < -0.015) {
      const hz = Math.round(18000 * Math.pow(120 / 18000, -v));
      fltOut.textContent = hz >= 1000 ? `LPF ${dec(hz / 1000)}k` : `LPF ${hz}`;
    } else if (v > 0.015) {
      const hz = Math.round(25 * Math.pow(6500 / 25, v));
      fltOut.textContent = hz >= 1000 ? `HPF ${dec(hz / 1000)}k` : `HPF ${hz}`;
    } else fltOut.textContent = 'Düz';
    lowOut.textContent = f.lowKill ? 'KESİK' : `${signed(Math.round(f.low))} dB`;
    midOut.textContent = `${signed(Math.round(f.mid))} dB`;
    highOut.textContent = `${signed(Math.round(f.high))} dB`;
    lowKillBtn.setAttribute('aria-pressed', String(!!f.lowKill));
    const dirtyFx = Math.abs(v) > 0.015 || f.low || f.mid || f.high || f.lowKill;
    fxBtn.classList.toggle('has-fx', !!dirtyFx);
  }

  const fxRow = h('div', { class: 'deck-fx', hidden: true },
    h('label', { class: 'fx-item wide-fx' }, h('span', {}, 'DJ Filtre'), fltSlider, fltOut),
    h('span', { class: 'fx-sep' }),
    h('label', { class: 'fx-item' }, h('span', {}, 'Bas'), lowSlider, lowOut),
    lowKillBtn,
    h('label', { class: 'fx-item' }, h('span', {}, 'Orta'), midSlider, midOut),
    h('label', { class: 'fx-item' }, h('span', {}, 'Tiz'), highSlider, highOut),
    h('span', { class: 'spacer' }),
    resetFxBtn);

  const SHORT_STEM = { vocals: 'Vok', drums: 'Dav', bass: 'Bas', guitar: 'Git', piano: 'Piy', other: 'Dğr' };
  const stripsBox = h('div', { class: 'strips' });
  const compactStripsBox = h('div', { class: 'strips-compact' });
  let strips = [];
  let compactStrips = [];
  let builtStemsKey = '';

  function buildStrips(songObj) {
    const list = stemsOf(songObj);
    const k = list.map(([id]) => id).join(',');
    if (k === builtStemsKey) return;
    builtStemsKey = k;
    stripsBox.style.setProperty('--stems', list.length);
    strips = list.map(([stem, name]) => {
      const mute = h('button', { type: 'button', class: 'channel', title: 'Aç veya kapat. Çift tıkla: yalnızca bunu aç.', onclick: () => { edit(() => { deck().stems[stem].on = !deck().stems[stem].on; }); applyLevels(); } }, h('i'), name);
      mute.addEventListener('dblclick', () => { edit(() => { for (const [s] of stemsOf(song())) deck().stems[s].on = s === stem; }); applyLevels(); });
      const vol = slider(h('input', { type: 'range', min: 0, max: 2, step: 0.01, 'aria-label': `${who} ${name} sesi`, title: 'Ses düzeyi. Çift tıklayınca normale döner.' }), (v) => { deck().stems[stem].gain = v; });
      const toNotes = btn({
        icon: 'note',
        label: `${name} kanalını Synt notalarına dönüştür ve düzenle`,
        cls: 'on-screen small to-notes',
        onclick: () => openTranscribeDialog(d, stem),
      });
      return { stem, mute, vol, el: h('div', { class: 'strip' }, mute, vol, toNotes) };
    });
    stripsBox.replaceChildren(...strips.map((s) => s.el));

    compactStrips = list.map(([stem, name]) => {
      const pill = h('button', {
        type: 'button',
        class: 'mini-stem',
        title: `${name} (tıkla: aç/kapat, çift tıkla: yalnızca bunu aç)`,
        onclick: () => { edit(() => { deck().stems[stem].on = !deck().stems[stem].on; }); applyLevels(); },
      }, SHORT_STEM[stem] || name.slice(0, 3));
      pill.addEventListener('dblclick', () => { edit(() => { for (const [s] of stemsOf(song())) deck().stems[s].on = s === stem; }); applyLevels(); });
      return { stem, pill };
    });
    compactStripsBox.replaceChildren(...compactStrips.map((s) => s.pill));
  }

  const waveWrap = h('div', { class: 'wave-wrap' }, waves[d]);
  const body = h('div', { class: 'deck-body' }, stripsBox, compactStripsBox, waveWrap);

  const fill = h('i');
  const stage = h('p');
  const progress = h('div', { class: 'progress' }, stage, h('div', { class: 'track' }, fill));
  const mode4 = h('button', { type: 'button', onclick: () => setPref('stemsMode', 4) }, '4 kanal');
  const mode6 = h('button', { type: 'button', title: 'Vokal, Davul, Bas, Gitar, Piyano ve Diğer olarak 6 kanala ayırır', onclick: () => setPref('stemsMode', 6) }, '6 kanal (Gitar+Piyano)');
  const stemModeSeg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Ayırma türü' }, mode4, mode6);
  const empty = h('div', { class: 'drop' }, h('span', { class: 'badge' }, NAME[d]),
    h('p', {}, h('b', {}, d === 'a' ? 'İlk şarkıyı' : 'İkinci şarkıyı'), ' buraya sürükle'),
    stemModeSeg,
    btn({ icon: 'open', text: 'Dosya seç', cls: 'on-screen strong', onclick: () => pickAudio(d) }),
    btn({ text: 'Daha önce ayırdıklarım', cls: 'on-screen library', onclick: () => library(d) }));
  root.append(head, fxRow, body, progress, empty);

  function render() {
    const x = deck(), s = song();
    const mode = !x || !s ? 'empty' : s.status === 'ready' && !x.fresh ? 'ready' : 'progress';
    root.dataset.state = mode;
    mode4.setAttribute('aria-pressed', String(prefs.stemsMode !== 6));
    mode6.setAttribute('aria-pressed', String(prefs.stemsMode === 6));
    if (!isBase) {
      root.hidden = mode === 'empty';
      if (root.hidden) return;
    }
    root.style.setProperty('--c', colorOf(d));
    if (extra) {
      badge.textContent = `${NAME[x.from]}${EXTRA.filter((e) => state.project.decks[e]?.from === x.from).indexOf(d) + 2}`;
    }
    root.style.order = MAIN.indexOf(x?.from ?? d) * 2 + (extra ? 1 : 0);
    $('.library', empty).hidden = !songs.size;
    if (mode === 'empty') { fxRow.hidden = true; return; }
    $('strong', title).textContent = s.name;
    if (mode === 'progress') {
      fxRow.hidden = true;
      const failed = s.status === 'error';
      progress.classList.toggle('failed', failed);
      stage.textContent = failed ? s.error : `${STAGE[s.status] ?? 'Hazırlanıyor'}${s.status === 'separating' ? ` %${Math.round(s.progress * 100)}` : '…'}`;
      fill.style.width = `${s.status === 'separating' ? s.progress * 100 : s.status === 'analysing' ? 100 : 0}%`;
      return;
    }
    buildStrips(s);
    const collapsed = !!x.collapsed;
    root.dataset.stems = String(stemsOf(s).length);
    root.dataset.collapsed = String(collapsed);
    collapseBtn.replaceChildren(icon(collapsed ? 'right' : 'down'));
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.title = collapsed ? 'Alt kanalları aç (Vokal, Davul, Bas…)' : 'Alt kanalları sıkıştır (tek satır görünüm)';
    collapseBtn.setAttribute('aria-label', collapseBtn.title);
    fxRow.hidden = !fxOpen;
    if (document.activeElement !== bpm) bpm.value = dec(nowBpm());
    const change = (speed(s, x, state.project.bpm) - 1) * 100, big = Math.abs(change) > 10.05;
    rate.textContent = !s.grid.found ? 'vuruş bulunamadı' : Math.abs(change) < 0.05 ? 'özgün hız' : `%${dec(Math.abs(change))} ${change > 0 ? 'hızlı' : 'yavaş'}`;
    rate.classList.toggle('warn', big || !s.grid.found);
    rate.title = !isSynced(x) ? 'Bu şarkı mix temposundan ayrı çalıyor. Eşitlemek için ⋯ menüsünü kullan.'
      : big ? 'Bu kadar hız değişikliği duyulur.' : s.grid.steady ? '' : 'Temposu oynayan şarkı: her vuruşu ritme oturtuluyor.';
    semi.textContent = signed(x.semi);
    semi.classList.toggle('warn', Math.abs(x.semi) > 3);
    key.textContent = keyName(s.key, s.mode, x.semi);
    key.title = `Özgün ton: ${keyName(s.key, s.mode)}${s.keySure < 0.3 ? ' (emin değilim)' : ''}${x.cents ? `. İnce akort: ${signed(x.cents)} sent.` : ''}`;
    key.classList.toggle('unsure', s.keySure < 0.3);
    renderPlace();
    gain.value = x.gain;
    const fx = x.fx || defaultDeckFx();
    if (document.activeElement !== fltSlider) fltSlider.value = fx.filter;
    if (document.activeElement !== lowSlider) lowSlider.value = fx.low;
    if (document.activeElement !== midSlider) midSlider.value = fx.mid;
    if (document.activeElement !== highSlider) highSlider.value = fx.high;
    updateFxLabels();
    for (const { stem, mute, vol } of strips) {
      const st = x.stems[stem] ?? (x.stems[stem] = { on: true, gain: 1 });
      mute.setAttribute('aria-pressed', String(st.on));
      vol.value = st.gain;
    }
    for (const { stem, pill } of compactStrips) {
      const st = x.stems[stem] ?? (x.stems[stem] = { on: true, gain: 1 });
      pill.setAttribute('aria-pressed', String(st.on));
    }
  }
  function renderPlace() {
    const x = deck(), first = x && song()?.status === 'ready' && !x.fresh && spansOf(song(), x)[0];
    if (!first) { bar.textContent = '–'; return; }
    const at = Math.round((first.clip.in == null ? first.clip.at : first.start) * 100) / 100, b = Math.floor(at / BAR);
    bar.textContent = `${b + 1}.${dec(at - b * BAR + 1, Number.isInteger(at) ? 0 : 2)}`;
    bar.title = 'Şarkının başladığı yer (ölçü.vuruş). Oklar bütün parçaları kaydırır.';
  }

  for (const type of ['dragover', 'dragleave', 'drop']) root.addEventListener(type, (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    root.classList.toggle('over', type === 'dragover');
    if (type === 'drop') handleDroppedFiles(extra ? deck().from : d, [...e.dataTransfer.files]);
  });
  return { root, render, renderPlace };
}

/* ---------- Dosya yükleme ve kitaplık ---------- */

let targetDeck = 'a';
const audioFile = $('#audio-file');
function pickAudio(d) { targetDeck = d; audioFile.value = ''; audioFile.click(); }
audioFile.addEventListener('change', () => handleDroppedFiles(targetDeck, [...audioFile.files]));

const isProjFile = (f) => /\.(synt|syntmix|json)$/i.test(f.name);
const handleDroppedFiles = guard(async (d, files) => {
  if (!files.length) return;
  if (files.length === 1 && isProjFile(files[0])) { await importProjectFile(files[0]); return; }
  const audioFiles = files.filter((f) => !isProjFile(f));
  if (audioFiles.length > 1) {
    const slots = [d, ...MAIN.filter((s) => s !== d && !state.project?.decks?.[s]), ...MAIN.filter((s) => s !== d && state.project?.decks?.[s])];
    for (let i = 0; i < Math.min(audioFiles.length, MAIN.length); i++) await upload(slots[i], audioFiles[i]);
  } else if (audioFiles.length) await upload(d, audioFiles[0]);
});

addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length === 1 && isProjFile(files[0])) importProjectFile(files[0]);
});

function library(d) {
  const list = h('div', { class: 'library-list' });
  const m4 = h('button', { type: 'button', onclick: () => { setPref('stemsMode', 4); updateMode(); } }, '4 kanal');
  const m6 = h('button', { type: 'button', onclick: () => { setPref('stemsMode', 6); updateMode(); } }, '6 kanal (Gitar+Piyano)');
  const updateMode = () => {
    m4.setAttribute('aria-pressed', String(prefs.stemsMode !== 6));
    m6.setAttribute('aria-pressed', String(prefs.stemsMode === 6));
  };
  updateMode();
  const draw = () => {
    const all = [...songs.values()];
    list.replaceChildren(...(all.length ? all.map((s) => {
      const cnt = stemsOf(s).length;
      return h('div', { class: 'item' },
        h('button', { type: 'button', class: 'item-open', disabled: s.status === 'error', onclick: () => { box.close(); guard(setSong)(d, s.id); } },
          h('strong', {}, s.name),
          h('small', {}, s.status === 'ready' ? `${cnt}K · ${dec(bpmOf(s), 0)} BPM · ${keyName(s.key, s.mode)} · ${clock(s.duration)}` : s.status === 'error' ? s.error : STAGE[s.status])),
        s.status === 'ready' && cnt < 6 && btn({ text: '6K', label: '6 kanala yükselt (Gitar + Piyano)', onclick: guard(async () => {
          toast(`“${s.name}” 6 kanala ayrılıyor…`);
          await upgradeSongTo6(s.id);
          draw();
        }) }),
        btn({ icon: 'trash', label: 'Kitaplıktan sil', onclick: guard(async () => {
          if (await ask('Şarkı silinsin mi?', `“${s.name}” ayrılmış kanallarıyla birlikte kitaplıktan silinecek.`, 'Sil')) { await removeSong(s.id); draw(); }
        }) }));
    }) : [h('p', {}, 'Henüz ayrılmış şarkı yok.')]));
  };
  const box = dialog(`${NAME[d]} için şarkı seç`, h('div', {},
    h('div', { class: 'cluster lib-top' },
      btn({ icon: 'open', text: 'Bilgisayardan dosya seç', cls: 'primary', onclick: () => { box.close(); pickAudio(d); } }),
      h('span', { class: 'spacer' }),
      h('div', { class: 'segmented light', role: 'group', 'aria-label': 'Yeni şarkı ayırma türü' }, m4, m6)),
    list), { wide: true });
  draw();
  refresh().then(draw);
}

function keyDialog(song) {
  const note = h('select', { 'aria-label': 'Nota' }, NOTES.map((n, i) => h('option', { value: i, selected: i === song.key }, n)));
  const mode = h('select', { 'aria-label': 'Majör veya minör' }, h('option', { value: 'maj', selected: song.mode === 'maj' }, 'majör'), h('option', { value: 'min', selected: song.mode === 'min' }, 'minör'));
  const box = dialog('Şarkının tonu', h('div', {}, h('p', {}, 'Doğru tonu seçince iki şarkının tonu yeniden eşlenir.'), h('div', { class: 'cluster' }, note, mode),
    h('footer', {}, btn({ text: 'Uygula', cls: 'primary', onclick: guard(async () => { await fixSong(song.id, { key: +note.value, mode: mode.value }); box.close(); retune(); }) }))));
}
function tempoDialog(song) {
  const input = h('input', { type: 'text', inputmode: 'decimal', maxlength: 6, value: dec(bpmOf(song)), 'aria-label': 'Şarkının özgün temposu' });
  const box = dialog('Şarkının özgün temposu', h('div', {}, h('p', {}, 'Uygulama şarkının kendi temposunu yanlış bulduysa doğrusunu yaz. Mix yeniden eşlenir.'), h('div', { class: 'cluster' }, input, 'BPM'),
    h('footer', {}, btn({ text: 'Uygula', cls: 'primary', onclick: guard(async () => {
      const v = parseFloat(input.value.replace(',', '.'));
      if (!Number.isFinite(v)) return;
      await fixSong(song.id, { bpm: v }); box.close(); match(true);
    }) }))));
}

function help() {
  const row = (keys, text) => h('tr', {}, h('th', {}, keys.map((k) => h('kbd', {}, k))), h('td', {}, text));
  dialog('Synt Mikser — Nasıl kullanılır?', h('div', { class: 'help' },
    h('ol', {},
      h('li', {}, h('b', {}, '6 şarkıya kadar katman & 6 kanal ayırma:'), ' A ve B dışında ', h('b', {}, '+ Şarkı'), ' ile C–F arası en çok 6 şarkı/loop ekleyebilirsin. Yeni eklenen şarkı mevcut mix temposuna ve tonuna otomatik uyarlanır.'),
      h('li', {}, h('b', {}, 'Synth Filtre & Reverb Otomasyonu:'), ' ', h('b', {}, 'Otomasyon'), ' düğmesini açıp Synthesizer blokları üstünde Filtre (Cut), Reverb veya Ses eğrisi çizebilir, sağ tıkla tek tıkta yükseliş/iniş rampası ekleyebilirsin.'),
      h('li', {}, h('b', {}, 'DJ Filtresi, 3 Bant EQ ve Canlı FX:'), ' Her şarkının ', h('b', {}, 'EQ'), ' düğmesiyle DJ Filtresi (LPF/HPF), Bas/Orta/Tiz ve Bas kes açılır. Üstteki ', h('b', {}, 'Canlı FX'), ' çubuğunda basılı tutmalı Tekrar, Drop Yükseliş, Yankı Fırlat, Dub Eko ve Plak Durdur pedleri bulunur.'),
      h('li', {}, h('b', {}, 'Yer imleri (Cue):'), ' ', h('b', {}, '+ Cue'), ' ile veya cetvele sağ tıklayıp Intro/Nakarat/Drop noktaları koy; Mikser klavye modunda ', h('b', {}, '1–8'), ' tuşlarıyla anında zıpla.'),
      h('li', {}, h('b', {}, 'Gam Kilidi, Akor, Arpej ve Sidechain:'), ' Synthesizer şarkının tonunu otomatik izler; Gam Kilidi ile yanlış nota basmadan çalabilir, Tek Tuş Akor + BPM’e kilitli Arpej ve Efektler’deki ', h('b', {}, 'Sidechain'), ' düğmesini kullanabilirsin.'),
      h('li', {}, h('b', {}, 'Kanalları notaya dönüştürme:'), ' Her kanalın yanındaki ', h('b', {}, '♪'), ' düğmesine basıp notalara çevir ve Piano Roll / Davul Izgarasında düzenle.')),
    h('table', {},
      row(['Boşluk'], 'Çal veya duraklat (kayıtta bitir)'),
      row(['Home'], 'Başa veya döngü başına dön'),
      row(['1–8'], 'Mikser modunda yer imlerine (Cue) zıpla'),
      row(['←', '→'], '1 ölçü geri / ileri (nota seçiliyse notayı kaydır)'),
      row(['Z–M / Q–P'], 'Klavye: Çalgı modunda piyano / davul çal'),
      row(['S', 'Y', 'E'], 'Klavye: Mikser modunda Böl, Yeni satır, Ses eğrisi'),
      row(['Ctrl', 'C / X / V / D'], 'Kopyala, kes, yapıştır, çoğalt'),
      row(['Ctrl', 'Z / Shift+Z'], 'Geri al, yinele'),
      row(['Delete'], 'Seçili parça, blok, nota veya eğri noktasını sil'),
      row(['Ctrl', 'tekerlek'], 'Yakınlaş veya uzaklaş'),
      row(['Esc'], 'Nota düzenleyiciden çık / seçimi temizle'))), { wide: true });
}

/* ---------- Akıllı klavye yönlendirmesi ---------- */

const pianoCodes = new Map(PIANO_KEYS.map((k) => [k.code, k.offset]));
const drumCodes = new Map(DRUMS.map((d, i) => [d.code, i]));
const isTyping = (el) => (el instanceof HTMLInputElement && el.type !== 'range' && !el.readOnly) || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

addEventListener('keydown', (e) => {
  if (menuOpen() || document.querySelector('dialog[open]') || isTyping(e.target)) return;
  const inClip = state.view === 'clip';
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();

  if (mod) {
    allNotesOff();
    const run = {
      z: () => (e.shiftKey ? redo() : undo()),
      y: redo,
      s: saveNow,
      c: () => (inClip ? editor.copyNotes() : state.noteClips.size ? synthLanes.copyNoteClips() : copy()),
      x: () => {
        if (inClip) { editor.copyNotes(); editor.deleteNotes(); }
        else if (state.noteClips.size) { synthLanes.copyNoteClips(); synthLanes.deleteNoteClips(); }
        else cut();
      },
      v: () => {
        if (inClip) editor.pasteNotes();
        else if (state.focus === 'synth' && synthLanes.hasNoteClipboard()) synthLanes.pasteNoteClips();
        else if (board) paste({ insert: e.shiftKey });
        else if (synthLanes.hasNoteClipboard()) synthLanes.pasteNoteClips();
      },
      d: () => (inClip ? editor.duplicateNotes() : state.noteClips.size ? synthLanes.duplicateNoteClips() : duplicate()),
      a: () => (inClip ? editor.selectAllNotes() : state.focus === 'synth' ? synthLanes.selectAllNoteClips() : selectAll()),
    }[k];
    if (run) { e.preventDefault(); if (!player.rec) run(); }
    return;
  }
  if (e.altKey) return;

  switch (e.key) {
    case ' ':
      if (e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return;
      e.preventDefault();
      if (!e.repeat) { if (player.rec) stop(); else act.play(); }
      return;
    case 'Home':
      e.preventDefault();
      act.start();
      return;
    case 'Escape':
      if (inClip && state.notes.size) { state.notes.clear(); emit('select'); }
      else if (inClip) synthLanes.closeEditor();
      else if (curves.on) toggleCurves(false);
      else if (synthLanes.synthAuto.on) synthLanes.toggleSynthAuto(false);
      else { select([]); synthLanes.selectNoteClips([]); }
      return;
    case 'Delete': case 'Backspace':
      if (e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      if (player.rec) return;
      if (inClip) editor.deleteNotes(); else eraseTimeline(e.shiftKey);
      return;
    case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': {
      if (e.target.type === 'range') return;
      if (inClip) {
        e.preventDefault();
        const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0, dy = { ArrowUp: 1, ArrowDown: -1 }[e.key] || 0;
        if (!editor.nudge(dx, dy) && !e.repeat) shiftOctave(dx || dy);
        return;
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && isMusicalTyping()) {
        e.preventDefault();
        if (!e.repeat) shiftOctave(e.key === 'ArrowUp' ? 1 : -1);
        return;
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey) {
        e.preventDefault();
        const b = heardBeat() / BAR;
        seek((e.key === 'ArrowRight' ? Math.floor(b + 1.001) : Math.ceil(b - 1.001)) * BAR);
        return;
      }
      return;
    }
  }

  // Çalgı çalma modu vs Mikser tek tuş kısayolları
  if (isMusicalTyping()) {
    const drum = selectedTrack()?.type === 'drum';
    const hit = drum ? drumCodes.get(e.code) : pianoCodes.get(e.code);
    if (hit === undefined) return;
    e.preventDefault();
    if (!e.repeat) noteOn(e.code, drum ? hit : prefs.base + hit);
    return;
  }

  if (k === 's') { e.preventDefault(); act.split(); }
  else if (k === 'y') { e.preventDefault(); extract(); }
  else if (k === 'e') { if (readyDecks().length) { e.preventDefault(); toggleCurves(); } }
  else if (/^[1-8]$/.test(e.key)) {
    const cue = state.project?.cues?.[+e.key - 1];
    if (cue) { e.preventDefault(); seek(cue.beat); redraw(); }
  }
});

addEventListener('keyup', (e) => {
  noteOff(e.code);
  if (e.code === 'Space' && e.target.matches?.('button') && !e.target.closest('dialog, .menu')) e.preventDefault();
});
addEventListener('blur', () => { allNotesOff(); releaseAllLiveFx(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { allNotesOff(); releaseAllLiveFx(); } });
document.addEventListener('click', (e) => { if (e.detail > 0) e.target.closest?.('button')?.blur(); });
addEventListener('pointerdown', (e) => {
  ensureAudio();
  const a = document.activeElement;
  if (isTyping(a) && e.target !== a) a.blur();
}, true);

/* ---------- Ekran döngüsü (LCD + osiloskop + tepe ölçer + çalma çizgisi + tuşlar) ---------- */

const decks = Object.fromEntries(DECKS.map((d) => [d, makeDeck(d)]));
const render = () => {
  renderTop();
  $('#decks').classList.toggle('many', DECKS.some((d) => !BASE_MAIN.includes(d) && state.project?.decks?.[d]));
  for (const d of DECKS) decks[d].render();
  renderEdit();
};
on('project change songs prefs', render);
on('extracted', ([d]) => requestAnimationFrame(() => decks[d].root.scrollIntoView({ block: 'nearest' })));
on('moving', () => { for (const d of DECKS) decks[d].renderPlace(); });
on('live', () => editor.paintEditor());

const meter = $('#meter'), needle = meter.firstElementChild;
const scope = $('#scope'), draw2d = scope.getContext('2d');
const posEl = $('#pos'), timeEl = $('#time'), countEl = $('#countin');
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
let shown = 0, clipped = 0, flat = false;

function paintScope() {
  const w = scope.width, hgt = scope.height;
  const buf = waveData();
  let quiet = true;
  if (buf) {
    for (let i = 0; i < 1024; i += 4) if (Math.abs(buf[i]) > 0.001) { quiet = false; break; }
  }
  if (quiet && flat) return;
  flat = quiet;
  draw2d.clearRect(0, 0, w, hgt);
  draw2d.strokeStyle = getComputedStyle(document.body).getPropertyValue('--ch') || '#66c7a0';
  draw2d.lineWidth = 2;
  draw2d.beginPath();
  let from = 0;
  if (!quiet) while (from < 500 && !(buf[from] <= 0 && buf[from + 1] > 0)) from++;
  for (let x = 0; x <= w; x += 2) {
    const v = quiet ? 0 : buf[Math.min(1023, from + Math.floor((x / w) * 500))];
    const y = hgt / 2 - clamp(v * 1.4, -1, 1) * (hgt / 2 - 2);
    if (x) draw2d.lineTo(x, y); else draw2d.moveTo(x, y);
  }
  draw2d.stroke();
}

function loop(now) {
  frame();
  const beat = heardBeat(), shownBeat = Math.max(0, beat);
  setText(posEl, `${Math.floor(shownBeat / BAR + 1e-6) + 1}.${Math.floor((shownBeat + 1e-6) % BAR) + 1}`);
  setText(timeEl, clock((shownBeat * 60) / (state.project?.bpm || 120)));

  const counting = !!player.rec && !player.waiting && beat < player.rec.start;
  countEl.hidden = !counting;
  if (counting) setText(countEl, String(clamp(Math.floor(beat - player.rec.start + BAR) + 1, 1, BAR)));

  if (player.playing) {
    synthLanes.paintRecClip();
    editor.paintEditor();
    paintKeys();
  }

  const peak = level();
  shown = Math.max(peak, shown * 0.9);
  if (peak > 1) clipped = now;
  needle.style.width = `${clamp(1 + Math.log10(Math.max(1e-4, shown)) / 2, 0, 1) * 100}%`;
  meter.classList.toggle('clip', now - clipped < 1200 && clipped > 0);
  paintScope();
  requestAnimationFrame(loop);
}

/* ---------- Başlat ---------- */

await bootStore();
applyTheme();
document.body.classList.remove('loading');
render();
requestAnimationFrame(() => { fit(); loop(0); });
