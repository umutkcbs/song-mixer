// Başlangıç, üst çubuk, şarkı başlıkları, kitaplık penceresi, kısayollar ve ekran döngüsü.
import { BAR, DECKS, EXTRA, MAIN, NOTES, STEMS, bpmOf, clamp, clock, dec, isEdited, isSynced, keyName, multFor, newClip, playBpm, setMult, signed, spansOf, speed, syncMult } from './model.js';
import { state, songs, on, emit, edit, beginEdit, commitEdit, undo, redo, canUndo, canRedo, deckSong, readyDecks, mainDecks, setSong, upload, removeSong, fixSong, detectSong, match, retune, refresh, start } from './store.js';
import { player, heardBeat, toggle, seek, checkEnd, level, applyLevels, renderMix, toMp3 } from './player.js';
import { waves, colorOf, frame, redraw, zoom, fit, stepOf } from './view.js';
import { board, copy, cut, duplicate, extract, homeOf, mergeBack, moveBy, paste, remove, select, selectAll, selection, setSnap, snap, split } from './clips.js';
import { curves, clearCurve, removePoint, setKind, stretchOf, toggleCurves } from './curves.js';
import { $, h, icon, btn, menu, dialog, ask, toast, download } from './dom.js';

on('toast', toast);
const guard = (fn) => async (...args) => { try { await fn(...args); } catch (err) { toast(err.message); } };
const NAME = { a: 'A', b: 'B' };

/* ---------- Üst çubuk ---------- */

const setTempo = (v) => { // iki şarkı birlikte; hiçbiri 30-300 BPM dışına çıkmasın
  const mults = readyDecks().map((x) => x.deck.mult);
  if (Number.isFinite(v)) edit((m) => { m.tempo = clamp(v, Math.max(40, ...mults.map((k) => 30 * k)), Math.min(240, ...mults.map((k) => 300 * k))); });
  renderTop();
};
const tempoInput = $('#tempo');
tempoInput.title = 'Mix temposu: iki şarkıyı birlikte hızlandırır veya yavaşlatır.';
tempoInput.addEventListener('change', () => setTempo(parseFloat(tempoInput.value.replace(',', '.'))));
tempoInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') renderTop(); tempoInput.blur(); } });

function slider(input, set) {
  input.addEventListener('input', () => { beginEdit(); set(+input.value); applyLevels(); });
  input.addEventListener('change', () => { commitEdit(); input.blur(); });
  input.addEventListener('dblclick', () => { edit(() => set(1)); applyLevels(); });
  return input;
}
slider($('#master'), (v) => { state.mix.master = v; });

/** Ses eğrisi açıkken noktayı, değilse seçili parçayı siler. */
const erase = (close = false) => (curves.on ? removePoint() : remove(close));
const act = {
  start: () => seek(0),
  play: () => { if (readyDecks().length) toggle(); else toast('Önce en az bir şarkı ekle.'); },
  slower: () => setTempo(Math.ceil(state.mix.tempo - 1.0001)),
  faster: () => setTempo(Math.floor(state.mix.tempo + 1.0001)),
  undo, redo, help, fit,
  zoomIn: () => zoom(1.5),
  zoomOut: () => zoom(1 / 1.5),
  split: () => split(), copy: () => copy(), paste: () => paste(), remove: () => erase(), extract, curve: () => toggleCurves(),
  match: async () => { if (!(await mayReset())) return; match(); toast('Tempo, ton, ses düzeyi ve yer yeniden eşlendi. Beğenmezsen geri al.'); },
  save: () => menu($('[data-act=save]'), [
    { label: 'MP3 olarak kaydet', hint: '320 kbps', action: () => exportMix('mp3') },
    { label: 'WAV olarak kaydet', hint: 'kayıpsız', action: () => exportMix('wav') },
  ]),
};
const label = { split: 'Çalma çizgisinin olduğu yerden böl (S)', copy: 'Seçili parçayı kopyala (Ctrl+C)', paste: 'Yapıştır (Ctrl+V)', remove: 'Seçili parçayı veya noktayı sil (Delete)', extract: 'Seçili parçayı yeni satıra ayır (Y)', curve: 'Ses eğrisi: kanalların sesini noktalarla ayarla (E)', start: 'Başa dön', slower: 'İki şarkıyı birlikte yavaşlat', faster: 'İki şarkıyı birlikte hızlandır', undo: 'Geri al (Ctrl+Z)', redo: 'Yinele (Ctrl+Shift+Z)', help: 'Kısayollar ve yardım', zoomIn: 'Yakınlaş', zoomOut: 'Uzaklaş', fit: 'Bütün mix’i göster' };
for (const el of document.querySelectorAll('[data-act]')) {
  const { act: name, icon: ic } = el.dataset;
  if (ic) el.prepend(icon(ic));
  if (label[name]) { el.title = label[name]; el.setAttribute('aria-label', label[name]); }
  el.addEventListener('click', () => act[name]());
}

/** Baştan eşlemek kesilen parçaları ve ayrı hızları sıfırlar; emek boşa gitmesin diye önce sorar. */
const mayReset = async () => !readyDecks().some((x) => x.deck.from || isEdited(x.deck) || !isSynced(x.deck))
  || ask('Yaptığın düzenleme sıfırlansın mı?', 'Baştan eşleyince şarkılar kesilmemiş haline ve ortak tempoya döner, ses eğrileri ve ayrı satırlar silinir. Fikrini değiştirirsen Geri al ile hepsi geri gelir.', 'Baştan eşle');
const MODES = [['ab', 'A vokali + B altyapısı'], ['ba', 'B vokali + A altyapısı'], ['seq', 'A’dan B’ye geçiş']];
const modeButtons = MODES.map(([mode, text]) => h('button', { type: 'button', onclick: async () => {
  if (mainDecks().length === 2) { if (await mayReset()) match(mode); } else edit((m) => { m.mode = mode; });
} }, text));
$('#modes').append(...modeButtons);
const snapSelect = $('#snap');
snapSelect.value = String(snap.size);
snapSelect.addEventListener('change', () => { setSnap(+snapSelect.value); snapSelect.blur(); redraw(); });

function renderEdit() {
  const any = selection.size > 0;
  $('[data-act=split]').disabled = !readyDecks().length;
  $('[data-act=copy]').disabled = $('[data-act=extract]').disabled = !any;
  $('[data-act=remove]').disabled = curves.on ? !curves.active : !any;
  $('[data-act=curve]').disabled = !readyDecks().length;
  $('[data-act=curve]').setAttribute('aria-pressed', String(curves.on));
  $('[data-act=paste]').disabled = !board;
}
on('select curves', renderEdit);
/** Menüyü fare imlecinin yanında açmak için. */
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
on('clip-menu', ({ x, y, at, onClip }) => {
  menu(pointAt(x, y), [
    onClip && { label: 'Buradan böl', hint: 'S', action: () => split(at) },
    onClip && '-',
    onClip && { label: 'Kes', hint: 'Ctrl+X', action: cut },
    onClip && { label: 'Kopyala', hint: 'Ctrl+C', action: () => copy() },
    onClip && { label: 'Çoğalt', hint: 'Ctrl+D', action: duplicate },
    onClip && { label: 'Yeni satıra ayır', hint: 'Y', action: extract },
    onClip && { label: 'Ses eğrisini düzenle', hint: 'E', action: () => toggleCurves(true) },
    { label: 'Buraya yapıştır', hint: 'Ctrl+V', action: () => paste({ at }) },
    { label: 'Araya yapıştır, sonrasını ileri it', hint: 'Ctrl+Shift+V', action: () => paste({ at, insert: true }) },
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
    const { blob, cut } = await renderMix();
    const name = [...new Set(readyDecks().map((x) => x.song.name))].join(' × ');
    download(kind === 'mp3' ? await toMp3(blob) : blob, `${name}.${kind}`);
    toast(cut > 0.1 ? `Mix indirildi. Ses patlamasın diye tamamı ${dec(cut)} dB kısıldı.` : 'Mix indirildi.');
  } catch (err) { toast(err.message); }
  exporting = false;
  renderStatus();
}

function renderTop() {
  const { mix } = state;
  if (document.activeElement !== tempoInput) tempoInput.value = dec(mix.tempo);
  $('#master').value = mix.master;
  $('[data-act=undo]').disabled = !canUndo();
  $('[data-act=redo]').disabled = !canRedo();
  const count = readyDecks().length;
  $('[data-act=save]').disabled = !count;
  $('[data-act=match]').disabled = mainDecks().length < 2;
  MODES.forEach(([mode], i) => modeButtons[i].setAttribute('aria-pressed', String(mix.mode === mode)));
}
function renderStatus() {
  $('#status').textContent = exporting ? 'Kaydediliyor…' : detecting ? 'Tempo aranıyor…'
    : player.loading ? `Hazırlanıyor ${player.needed - player.loading}/${player.needed}` : '';
}
function renderPlay() {
  const el = $('[data-act=play]'), on = player.playing;
  el.replaceChildren(icon(on ? 'pause' : 'play'), h('span', {}, on ? (player.waiting ? 'Bekle…' : 'Duraklat') : 'Çal'));
}
on('transport', () => { renderPlay(); redraw(); });
on('loading', renderStatus);

/* ---------- Şarkı başlıkları ve kanallar ---------- */

const STAGE = { queued: 'Sırada bekliyor', reading: 'Dosya okunuyor', separating: 'Vokal ve çalgılar ayrılıyor', analysing: 'Tempo ve ton bulunuyor' };

function makeDeck(d) {
  const extra = !MAIN.includes(d), who = extra ? 'Ayrılan parçaların' : `${NAME[d]} şarkısının`;
  const root = $(`.deck[data-deck=${d}]`) ?? h('section', { class: 'deck', data: { deck: d }, 'aria-label': 'Ayrılan parçalar', hidden: true });
  if (extra) $('#decks').append(root);
  const deck = () => state.mix[d], song = () => deckSong(d);
  const badge = h('span', { class: 'badge' }, NAME[d]);
  const title = h('button', { type: 'button', class: 'song-name', title: extra ? 'Şarkıdan ayırdığın parçalar. Bu satırın hızı, tonu ve sesi ayrıdır.' : 'Başka şarkı seç', disabled: extra, onclick: () => library(d) }, h('strong'), !extra && icon('down'));

  const bpm = h('input', { type: 'text', inputmode: 'decimal', maxlength: 6, 'aria-label': `${who} temposu`, title: 'Bu şarkının çalma hızı. Yalnızca bu şarkıyı etkiler.' });
  bpm.addEventListener('keydown', (e) => { if (e.key === 'Enter') bpm.blur(); if (e.key === 'Escape') { render(); bpm.blur(); } });
  /** Yalnızca bu şarkının hızı; en çok yarısına veya iki katına iner çıkar. */
  const setSpeed = (v) => {
    const own = bpmOf(song()), to = clamp(v, Math.max(30, own / 2), Math.min(300, own * 2));
    if (Number.isFinite(v)) edit((m) => setMult(song(), deck(), multFor(to, m.tempo)));
    render();
  };
  bpm.addEventListener('change', () => setSpeed(parseFloat(bpm.value.replace(',', '.'))));
  const nowBpm = () => playBpm(deck(), state.mix.tempo);
  const slower = btn({ icon: 'minus', label: 'Yalnızca bu şarkıyı yavaşlat', cls: 'on-screen', onclick: () => setSpeed(Math.ceil(nowBpm() - 1.0001)) });
  const faster = btn({ icon: 'plus', label: 'Yalnızca bu şarkıyı hızlandır', cls: 'on-screen', onclick: () => setSpeed(Math.floor(nowBpm() + 1.0001)) });
  const rate = h('span', { class: 'note' });

  const pitch = (n) => edit(() => { deck().semi = clamp(deck().semi + n, -12, 12); });
  const key = h('span', { class: 'key' });
  const semi = h('span', { class: 'num' });

  const bar = h('span', { class: 'num wide' });
  const gain = slider(h('input', { type: 'range', min: 0, max: 2, step: 0.01, 'aria-label': `${who} sesi` }), (v) => { deck().gain = v; });
  const more = btn({ icon: 'dots', label: 'Diğer işlemler', cls: 'on-screen', 'aria-haspopup': 'menu', onclick: (e) => {
    const fix = (body) => guard(async () => { await fixSong(deck().id, body); emit('change'); });
    menu(e.currentTarget, [
      !isSynced(deck()) && { label: 'Hızı mix temposuna eşitle', action: () => edit((m) => setMult(song(), deck(), syncMult(song(), m.tempo))) },
      !isSynced(deck()) && '-',
      { label: 'Ölçü başını 1 vuruş ileri al', action: fix({ shift: 1 }) },
      { label: 'Ölçü başını 1 vuruş geri al', action: fix({ shift: -1 }) },
      { label: 'Tonu düzelt…', action: () => keyDialog(song()) },
      { label: 'Algılanan tempoyu düzelt…', action: () => tempoDialog(song()) },
      !detecting && { label: 'Tempo ve tonu yeniden algıla', action: guard(async () => {
        toast('Tempo ve ton yeniden aranıyor. İlk seferinde yarım dakika sürebilir.');
        detecting = true; renderStatus();
        try { await detectSong(deck().id); } finally { detecting = false; renderStatus(); }
        match(undefined, true);
        toast('Tempo ve ton yeniden algılandı, mix eşlendi.');
      }) },
      '-',
      extra && homeOf(d) && { label: 'Şarkının satırına geri koy', action: () => mergeBack(d) },
      !extra && { label: 'Şarkıyı kesilmemiş haline döndür', action: () => edit((m) => {
        deck().clips = [newClip(spansOf(song(), deck())[0]?.clip.at ?? 0)];
        for (const e of EXTRA) if (m[e]?.from === d && m[e].id === deck().id) m[e] = null; // ayrılan parçalar da şarkıya döner
      }) },
      { label: extra ? 'Satırı sil' : 'Şarkıyı mix’ten çıkar', action: () => edit((m) => { m[d] = null; }) },
    ]);
  } });

  const controls = h('div', { class: 'controls' },
    h('div', { class: 'cluster' }, slower, bpm, faster, h('span', { class: 'unit' }, 'BPM'), rate),
    h('div', { class: 'cluster' }, h('span', { class: 'unit' }, 'Ton'), btn({ icon: 'minus', label: 'Yarım ses kalınlaştır', cls: 'on-screen', onclick: () => pitch(-1) }), semi,
      btn({ icon: 'plus', label: 'Yarım ses incelt', cls: 'on-screen', onclick: () => pitch(1) }), key),
    h('div', { class: 'cluster' }, h('span', { class: 'unit' }, 'Yer'), btn({ icon: 'left', label: 'Sola kaydır', cls: 'on-screen', onclick: () => moveBy(d, -stepOf(), true) }), bar,
      btn({ icon: 'right', label: 'Sağa kaydır', cls: 'on-screen', onclick: () => moveBy(d, stepOf(), true) })),
    h('label', { class: 'cluster' }, h('span', { class: 'unit' }, 'Ses'), gain));
  const head = h('header', { class: 'deck-head' }, badge, title, controls, more);

  const strips = STEMS.map(([stem, name]) => {
    const mute = h('button', { type: 'button', class: 'channel', title: 'Aç veya kapat. Çift tıkla: yalnızca bunu aç.', onclick: () => { edit(() => { deck().stems[stem].on = !deck().stems[stem].on; }); applyLevels(); } }, h('i'), name);
    mute.addEventListener('dblclick', () => { edit(() => { for (const [s] of STEMS) deck().stems[s].on = s === stem; }); applyLevels(); });
    const vol = slider(h('input', { type: 'range', min: 0, max: 2, step: 0.01, 'aria-label': `${who} ${name} sesi`, title: 'Ses düzeyi. Çift tıklayınca normale döner.' }), (v) => { deck().stems[stem].gain = v; });
    return { stem, mute, vol, el: h('div', { class: 'strip' }, mute, vol) };
  });
  const body = h('div', { class: 'deck-body' }, h('div', { class: 'strips' }, strips.map((s) => s.el)), waves[d]);

  const fill = h('i');
  const stage = h('p');
  const progress = h('div', { class: 'progress' }, stage, h('div', { class: 'track' }, fill));
  const empty = h('div', { class: 'drop' }, h('span', { class: 'badge' }, NAME[d]),
    h('p', {}, h('b', {}, d === 'a' ? 'İlk şarkıyı' : 'İkinci şarkıyı'), ' buraya sürükle'),
    btn({ icon: 'open', text: 'Dosya seç', cls: 'on-screen strong', onclick: () => pick(d) }),
    btn({ text: 'Daha önce ayırdıklarım', cls: 'on-screen library', onclick: () => library(d) }));
  root.append(head, body, progress, empty);

  function render() {
    const x = deck(), s = song();
    const mode = !x || !s ? 'empty' : s.status === 'ready' && !x.fresh ? 'ready' : 'progress';
    root.dataset.state = mode;
    if (extra) {
      root.hidden = mode === 'empty';
      if (root.hidden) return;
      badge.textContent = `${NAME[x.from]}${EXTRA.filter((e) => state.mix[e]?.from === x.from).indexOf(d) + 2}`;
      root.style.setProperty('--c', colorOf(d));
    }
    root.style.order = MAIN.indexOf(x?.from ?? d) * 2 + (extra ? 1 : 0); // ayrılan satır, şarkısının hemen altında
    $('.library', empty).hidden = !songs.size;
    if (mode === 'empty') return;
    $('strong', title).textContent = s.name;
    if (mode === 'progress') {
      const failed = s.status === 'error';
      progress.classList.toggle('failed', failed);
      stage.textContent = failed ? s.error : `${STAGE[s.status] ?? 'Hazırlanıyor'}${s.status === 'separating' ? ` %${Math.round(s.progress * 100)}` : '…'}`;
      fill.style.width = `${s.status === 'separating' ? s.progress * 100 : s.status === 'analysing' ? 100 : 0}%`;
      return;
    }
    if (document.activeElement !== bpm) bpm.value = dec(nowBpm());
    const change = (speed(s, x, state.mix.tempo) - 1) * 100, big = Math.abs(change) > 10.05;
    rate.textContent = !s.grid.found ? 'vuruş bulunamadı' : Math.abs(change) < 0.05 ? 'özgün hız' : `%${dec(Math.abs(change))} ${change > 0 ? 'hızlı' : 'yavaş'}`;
    rate.classList.toggle('warn', big || !s.grid.found);
    rate.title = !isSynced(x) ? 'Bu şarkı mix temposundan ayrı çalıyor. Vuruşları öbür şarkıya oturtmak için ⋯ menüsünden mix temposuna eşitle.'
      : big ? 'Bu kadar hız değişikliği duyulur. Mix temposunu iki şarkının arasına çekmeyi dene.' : s.grid.steady ? '' : 'Temposu oynayan bir şarkı: her vuruşu ayrı ayrı ritme oturtuluyor.';
    semi.textContent = signed(x.semi);
    semi.classList.toggle('warn', Math.abs(x.semi) > 3);
    key.textContent = keyName(s.key, s.mode, x.semi);
    key.title = `Şarkının özgün tonu: ${keyName(s.key, s.mode)}${s.keySure < 0.3 ? ' (emin değilim, kulağınla kontrol et)' : ''}${x.cents ? `. Akort farkı için ${signed(x.cents)} sent ince ayar yapıldı.` : ''}`;
    key.classList.toggle('unsure', s.keySure < 0.3);
    renderPlace();
    gain.value = x.gain;
    for (const { stem, mute, vol } of strips) { mute.setAttribute('aria-pressed', String(x.stems[stem].on)); vol.value = x.stems[stem].gain; }
  }
  function renderPlace() {
    const x = deck(), first = x && song()?.status === 'ready' && !x.fresh && spansOf(song(), x)[0];
    if (!first) { bar.textContent = '–'; return; }
    // Şarkının başı duruyorsa ilk ölçü başı, kesilmişse ilk parçanın başı gösterilir.
    const at = Math.round((first.clip.in == null ? first.clip.at : first.start) * 100) / 100, b = Math.floor(at / BAR);
    bar.textContent = `${b + 1}.${dec(at - b * BAR + 1, Number.isInteger(at) ? 0 : 2)}`;
    bar.title = 'Şarkının mix’te başladığı yer (ölçü.vuruş). Oklar bütün parçaları birlikte kaydırır.';
  }

  for (const type of ['dragover', 'dragleave', 'drop']) root.addEventListener(type, (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    root.classList.toggle('over', type === 'dragover');
    if (type === 'drop') take(extra ? deck().from : d, [...e.dataTransfer.files]);
  });
  return { root, render, renderPlace };
}

/* ---------- Dosya ve kitaplık ---------- */

let target = 'a';
const file = $('#file');
function pick(d) { target = d; file.value = ''; file.click(); }
file.addEventListener('change', () => take(target, [...file.files]));
/** Birden çok dosya gelirse ikincisi öbür tarafa konur. */
const take = guard(async (d, files) => {
  if (files.length > 1) { await upload('a', files[0]); await upload('b', files[1]); } else if (files.length) await upload(d, files[0]);
});
for (const type of ['dragover', 'drop']) addEventListener(type, (e) => e.preventDefault()); // yanına bırakılan dosya sayfayı kapatmasın

function library(d) {
  const list = h('div', { class: 'library-list' });
  const draw = () => {
    const all = [...songs.values()];
    list.replaceChildren(...(all.length ? all.map((s) => h('div', { class: 'item' },
      h('button', { type: 'button', class: 'item-open', disabled: s.status === 'error', onclick: () => { box.close(); guard(setSong)(d, s.id); } },
        h('strong', {}, s.name),
        h('small', {}, s.status === 'ready' ? `${dec(bpmOf(s), 0)} BPM · ${keyName(s.key, s.mode)} · ${clock(s.duration)}` : s.status === 'error' ? s.error : STAGE[s.status])),
      btn({ icon: 'trash', label: 'Kitaplıktan sil', onclick: guard(async () => {
        if (await ask('Şarkı silinsin mi?', `“${s.name}” ayrılmış kanallarıyla birlikte kitaplıktan silinecek. Bilgisayarındaki özgün dosyaya dokunulmaz.`, 'Sil')) { await removeSong(s.id); draw(); }
      }) })))
      : [h('p', {}, 'Henüz şarkı yok.')]));
  };
  const box = dialog(`${NAME[d]} için şarkı seç`, h('div', {}, btn({ icon: 'open', text: 'Bilgisayardan dosya seç', cls: 'primary', onclick: () => { box.close(); pick(d); } }), list));
  draw();
  refresh().then(draw); // başka sekmede eklenen veya silinen şarkılar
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
      await fixSong(song.id, { bpm: v }); box.close(); match(undefined, true);
    }) }))));
}

function help() {
  const row = (keys, text) => h('tr', {}, h('th', {}, keys.map((k) => h('kbd', {}, k))), h('td', {}, text));
  dialog('Nasıl kullanılır', h('div', { class: 'help' },
    h('ol', {}, h('li', {}, 'İki şarkı ekle. Her biri vokal, davul, bas ve diğer çalgılara ayrılır.'),
      h('li', {}, 'Tempo, ton, ses düzeyi ve vokalin yeri kendiliğinden eşlenir. Üstteki üç düğme mix türünü değiştirir.'),
      h('li', {}, 'Her şarkının BPM kutusu yalnızca o şarkının hızını değiştirir. En üstteki mix BPM ikisini birlikte değiştirir.'),
      h('li', {}, 'Dalga formunu sürükleyerek şarkıyı kaydır. Kenarından çekerek kırp. Üst köşedeki beyaz noktayı çekerek yumuşak giriş ve çıkış yap.'),
      h('li', {}, 'Parçalara ayırmak için dalga formunda bir yere tıkla ve Böl’e bas. Parçayı tıklayarak seç, sonra taşı, kopyala, yapıştır ya da sil. Sağ tık bütün seçenekleri gösterir.'),
      h('li', {}, 'Seçtiğin parçayı Yeni satır düğmesiyle kendi satırına çıkar. O satır ayrı bir şarkı gibi davranır: hızı, tonu, sesi ve kanalları ayrıdır.'),
      h('li', {}, 'Daha hassas taşımak için yakınlaş. Parçalar vuruşlara otursun istersen Hizala’dan Vuruş’u seç.'),
      h('li', {}, 'Bir kanalın sesini zamanla değiştirmek için Ses eğrisi’ni aç, satıra tıklayarak nokta ekle ve sürükle. Sağ tıkla geçişi yumuşak, düz ya da keskin yap.'),
      h('li', {}, 'Kanal adına tıklayarak kanalı aç veya kapat.'),
      h('li', {}, 'Vokal ritme bir vuruş kayık geliyorsa ⋯ menüsünden ölçü başını düzelt.')),
    h('table', {}, row(['Boşluk'], 'Çal veya duraklat'), row(['Home'], 'Başa dön'), row(['←', '→'], '1 ölçü geri veya ileri git'), row(['S'], 'Çizginin olduğu yerden böl'), row(['Y'], 'Seçili parçayı yeni satıra ayır'), row(['E'], 'Ses eğrisini aç veya kapat'),
      row(['Ctrl', 'C / X / V'], 'Kopyala, kes, yapıştır (Shift ile yapıştır: sonrasını ileri iter)'), row(['Ctrl', 'D'], 'Parçayı hemen arkasına çoğalt'), row(['Delete'], 'Parçayı sil (Shift ile: boşluğu da kapat)'),
      row(['Shift', 'tıkla'], 'Birden çok parça seç'), row(['Shift', '← →'], 'Seçili parçayı kaydır'), row(['Ctrl', 'Z'], 'Geri al'),
      row(['Alt'], 'Hizalama açıkken basılı tut: serbest sürükle'), row(['Ctrl', 'tekerlek'], 'Yakınlaş veya uzaklaş'))));
}

/* ---------- Klavye ---------- */

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || e.target.matches('input[type=text], select')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 'z') (e.shiftKey ? redo : undo)();
  else if (mod && k === 'y') redo();
  else if (mod && k === 'c') { if (selection.size) copy(); else return; }
  else if (mod && k === 'x') cut();
  else if (mod && k === 'v') paste({ insert: e.shiftKey });
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'a') selectAll();
  else if (mod || e.altKey) return;
  else if (e.code === 'Space') { if (!e.repeat) act.play(); }
  else if (e.key === 'Home') seek(0);
  else if (k === 's') split();
  else if (k === 'y') extract();
  else if (k === 'e') { if (readyDecks().length) toggleCurves(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') erase(e.shiftKey);
  else if (e.key === 'Escape') { if (curves.on) toggleCurves(false); else select([]); }
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.target.matches('input')) {
    const bar = heardBeat() / BAR;
    seek((e.key === 'ArrowRight' ? Math.floor(bar + 1.001) : Math.ceil(bar - 1.001)) * BAR);
  } else return;
  e.preventDefault();
});
// Boşluk her yerde çalmaya yarar; odaktaki düğmeye de basmasın.
addEventListener('keyup', (e) => { if (e.code === 'Space' && e.target.matches('button') && !e.target.closest('dialog, .menu')) e.preventDefault(); });

/* ---------- Ekran döngüsü ---------- */

const decks = Object.fromEntries(DECKS.map((d) => [d, makeDeck(d)]));
const render = () => {
  renderTop();
  $('#decks').classList.toggle('many', EXTRA.some((d) => state.mix[d]));
  for (const d of DECKS) decks[d].render();
  $('#timeline').classList.toggle('empty', !readyDecks().length);
};
on('change songs', render);
on('extracted', ([d]) => requestAnimationFrame(() => decks[d].root.scrollIntoView({ block: 'nearest' })));
on('moving', () => { for (const d of DECKS) decks[d].renderPlace(); });

const meter = $('#meter'), needle = meter.firstElementChild;
let shown = 0, clipped = 0;
function loop(now) {
  checkEnd();
  frame();
  const beat = heardBeat() + 1e-6;
  $('#pos').textContent = `${Math.floor(beat / BAR) + 1}.${Math.floor(beat % BAR) + 1}`;
  $('#time').textContent = clock((beat * 60) / state.mix.tempo);
  const peak = level();
  shown = Math.max(peak, shown * 0.9);
  if (peak > 1) clipped = now;
  needle.style.width = `${clamp(1 + Math.log10(Math.max(1e-4, shown)) / 2, 0, 1) * 100}%`;
  meter.classList.toggle('clip', now - clipped < 1200 && clipped > 0);
  requestAnimationFrame(loop);
}

renderPlay();
render();
renderEdit();
await start();
render();
requestAnimationFrame(() => { fit(); loop(0); });
