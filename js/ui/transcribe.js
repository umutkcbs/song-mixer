// Ayrılmış şarkı kanallarını (Vokal, Davul, Bas, Diğer) Synt notalarına dönüştürme penceresi ve zaman çizelgesi yerleşimi.
import {
  BAR, DECK_NAMES, EXTRA, PRESETS, STEM_LABEL, clamp, firstFree, newNote, newNoteClip, newTrack, secAt, spansOf, stemsOf,
} from '../model.js';
import { state, prefs, setPref, edit, deckSong, transcribeStem, selectTrack } from '../store.js';
import { applyLevels } from '../player.js';
import { selection } from '../clips.js';
import { openEditor } from './synth-lanes.js';
import { h, btn, dialog, toast } from './dom.js';

const DEFAULT_PRESET = { vocals: 'lead', bass: 'bass', guitar: 'pluck', piano: 'epiano', other: 'epiano', drums: null };
const POLY_STEMS = new Set(['guitar', 'piano', 'other']);
function deckLabel(d, deck) {
  if (DECK_NAMES[d]) return DECK_NAMES[d];
  const from = deck?.from || 'a';
  const idx = EXTRA.filter((e) => state.project?.decks?.[e]?.from === from).indexOf(d);
  return `${DECK_NAMES[from] || from.toUpperCase()}${idx >= 0 ? idx + 2 : 2}`;
}

/** Bir şarkı kanalını notalara çevirme penceresini açar. */
export function openTranscribeDialog(d, initialStem = 'bass', { onlyClipId = null } = {}) {
  const deck = state.project?.decks?.[d];
  const song = deckSong(d);
  if (!deck || !song || song.status !== 'ready') {
    toast('Önce şarkının ayrılmasını bekle.');
    return;
  }
  const allSpans = spansOf(song, deck);
  if (!allSpans.length) {
    toast('Bu şarkıda dönüştürülecek parça kalmamış.');
    return;
  }

  const selectedInDeck = allSpans.filter((s) => (onlyClipId ? s.clip.id === onlyClipId : selection.has(s.clip.id)));
  const loop = state.project.loop;
  const maxBar = Math.max(1, Math.ceil(Math.max(...allSpans.map((s) => s.end)) / BAR));

  const stemList = stemsOf(song);
  const startStem = stemList.some(([id]) => id === initialStem) ? initialStem : stemList[0][0];
  const stemSel = h('select', { 'aria-label': 'Dönüştürülecek kanal' },
    stemList.map(([id, label]) => h('option', { value: id, selected: id === startStem }, label)));

  const scopeOptions = [
    ...(selectedInDeck.length ? [['selected', selectedInDeck.length > 1 ? `Seçili parçalar (${selectedInDeck.length})` : 'Seçili parça']] : []),
    ...(loop.on ? [['loop', `Döngü aralığı (${Math.floor(loop.start / BAR) + 1}–${Math.ceil(loop.end / BAR)}. ölçü)`]] : []),
    ['all', `Şarkının tamamı (${maxBar} ölçü)`],
    ['range', 'Belirli ölçü aralığı…'],
  ];
  const scopeSel = h('select', { 'aria-label': 'Kapsam' },
    scopeOptions.map(([id, text], i) => h('option', { value: id, selected: i === 0 }, text)));

  const fromBar = h('input', { type: 'number', min: 1, max: maxBar, value: 1, 'aria-label': 'Başlangıç ölçüsü' });
  const toBar = h('input', { type: 'number', min: 1, max: maxBar, value: Math.min(16, maxBar), 'aria-label': 'Bitiş ölçüsü' });
  const rangeRow = h('div', { class: 'form-row range-row', hidden: true },
    h('label', {}, 'Ölçü aralığı'),
    h('div', { class: 'cluster' }, fromBar, h('span', {}, '–'), toBar, h('span', { class: 'muted' }, '. ölçü')));

  const presetSel = h('select', { 'aria-label': 'Synthesizer sesi' },
    PRESETS.map((p) => h('option', { value: p.id, selected: p.id === (DEFAULT_PRESET[initialStem] || 'lead') }, p.name)));
  const presetRow = h('div', { class: 'form-row' }, h('label', {}, 'Synthesizer sesi'), presetSel);

  const quantSel = h('select', { 'aria-label': 'Nota hizalaması' }, [
    ['0.25', '1/16 vuruş (önerilen)'],
    ['0.5', '1/8 vuruş (daha sade)'],
    ['0.125', '1/32 vuruş (ince)'],
    ['0', 'Serbest (hizalamasız)'],
  ].map(([v, text]) => h('option', { value: v, selected: v === '0.25' }, text)));

  const sensRange = h('input', { type: 'range', min: 0.15, max: 0.9, step: 0.05, value: 0.55, 'aria-label': 'Hassasiyet' });
  const sensVal = h('span', { class: 'num' }, '%55');
  sensRange.addEventListener('input', () => { sensVal.textContent = `%${Math.round(+sensRange.value * 100)}`; });

  const polySel = h('select', { 'aria-label': 'Aynı anda en çok nota' }, [
    ['1', '1 ses (yalnızca melodi)'],
    ['3', '3 ses (temiz akorlar)'],
    ['4', '4 ses (dengeli)'],
    ['6', '6 ses (zengin akorlar)'],
  ].map(([v, text]) => h('option', { value: v, selected: v === '4' }, text)));
  const polyRow = h('div', { class: 'form-row' }, h('label', {}, 'Çok seslilik'), polySel);

  const muteCheck = h('input', { type: 'checkbox', checked: true });
  const muteLabel = h('span', {});
  const openCheck = h('input', { type: 'checkbox', checked: true });
  const statusEl = h('p', { class: 'transcribe-status', hidden: true });

  const updateFields = () => {
    const stem = stemSel.value;
    const isDrum = stem === 'drums';
    presetRow.hidden = isDrum;
    polyRow.hidden = !POLY_STEMS.has(stem);
    if (!isDrum && DEFAULT_PRESET[stem]) presetSel.value = DEFAULT_PRESET[stem];
    muteLabel.textContent = `Dönüştürünce özgün ${STEM_LABEL[stem]} kanalını sustur (sonra geri açabilirsin)`;
    rangeRow.hidden = scopeSel.value !== 'range';
  };
  stemSel.addEventListener('change', updateFields);
  scopeSel.addEventListener('change', updateFields);
  updateFields();

  let busy = false;
  const goBtn = btn({ text: 'Notalara dönüştür', icon: 'note', cls: 'primary', onclick: run });
  const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: () => { if (!busy) box.close(); } }, 'Vazgeç');

  const body = h('div', { class: 'transcribe-form' },
    h('p', { class: 'muted' }, `“${song.name}” şarkısının ayrılmış kanalını analiz edip zaman çizelgesine senkron, düzenlenebilir Synt notalarına çevirir.`),
    h('div', { class: 'form-row' }, h('label', {}, 'Kanal'), stemSel),
    h('div', { class: 'form-row' }, h('label', {}, 'Kapsam'), scopeSel),
    rangeRow,
    presetRow,
    h('div', { class: 'form-row' }, h('label', {}, 'Izgara'), quantSel),
    h('div', { class: 'form-row' }, h('label', {}, 'Hassasiyet'), h('div', { class: 'cluster' }, sensRange, sensVal)),
    polyRow,
    h('label', { class: 'check-row' }, muteCheck, muteLabel),
    h('label', { class: 'check-row' }, openCheck, h('span', {}, 'Dönüştürünce nota düzenleyiciyi hemen aç')),
    statusEl,
    h('footer', {}, cancelBtn, goBtn));

  const box = dialog('Kanalı notalara dönüştür', body, { wide: true });

  async function run() {
    if (busy) return;
    const stem = stemSel.value;
    const scope = scopeSel.value;
    let targetSpans = allSpans;
    if (scope === 'selected') {
      targetSpans = selectedInDeck;
    } else if (scope === 'loop' || scope === 'range') {
      const a = scope === 'loop' ? loop.start : Math.max(0, (Math.min(+fromBar.value, +toBar.value) - 1) * BAR);
      const b = scope === 'loop' ? loop.end : Math.max(a + BAR, Math.max(+fromBar.value, +toBar.value) * BAR);
      targetSpans = allSpans
        .map((s) => ({ clip: s.clip, start: Math.max(s.start, a), end: Math.min(s.end, b) }))
        .filter((s) => s.end - s.start > 0.1);
    }
    if (!targetSpans.length) {
      toast('Seçilen aralıkta şarkı parçası yok.');
      return;
    }

    // İstenen parçaların şarkı içindeki en geniş saniye aralığını hesapla
    let minSec = Infinity, maxSec = 0;
    for (const { clip, start, end } of targetSpans) {
      const s0 = secAt(song, (start - clip.at) / deck.mult);
      const s1 = secAt(song, (end - clip.at) / deck.mult);
      minSec = Math.min(minSec, s0);
      maxSec = Math.max(maxSec, s1);
    }
    minSec = clamp(minSec, 0, song.duration);
    maxSec = clamp(maxSec, minSec, song.duration);

    busy = true;
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    statusEl.hidden = false;
    statusEl.textContent = `${STEM_LABEL[stem]} kanalı analiz ediliyor… (uzun şarkılarda birkaç saniye sürebilir)`;

    try {
      const res = await transcribeStem(song.id, {
        stem,
        mult: deck.mult,
        semi: deck.semi,
        startSec: minSec,
        endSec: maxSec,
        quantize: +quantSel.value,
        sensitivity: +sensRange.value,
        maxPoly: +polySel.value,
      });

      const rawNotes = res.notes || [];
      if (!rawNotes.length) {
        toast(`${STEM_LABEL[stem]} kanalında belirgin nota bulunamadı. Hassasiyeti artırıp yeniden dene.`);
        busy = false; goBtn.disabled = false; cancelBtn.disabled = false; statusEl.hidden = true;
        return;
      }

      // Çıkarılan notaları her hedef parçanın çizelgedeki konumuna tam hizalı olarak yerleştir
      const isDrum = res.trackType === 'drum';
      const kind = isDrum ? 'drums' : stem === 'bass' ? 'bass' : stem === 'other' ? 'chords' : 'melody';
      const labelPrefix = deckLabel(d, deck);
      const trackName = `${labelPrefix} · ${STEM_LABEL[stem]}`;

      let createdTrackId = null;
      let firstClipId = null;
      let placedCount = 0;

      edit((p) => {
        const track = newTrack(kind, p.tracks, {
          name: trackName,
          drum: isDrum,
          preset: isDrum ? undefined : presetSel.value,
          source: { songId: song.id, stem, songName: song.name },
        });

        for (const { clip, start, end } of targetSpans) {
          const clipStart = Math.max(0, start);
          const clipLen = Math.max(0.5, end - clipStart);
          const clipNotes = [];
          for (const n of rawNotes) {
            const absBeat = clip.at + n.b;
            if (absBeat < clipStart - 0.04 || absBeat >= end - 0.02) continue;
            const t = Math.max(0, absBeat - clipStart);
            const dur = Math.min(n.d, clipLen - t);
            if (dur < 0.04) continue;
            clipNotes.push(newNote(n.p, t, dur, n.v));
          }
          if (!clipNotes.length) continue;
          const freeAt = firstFree(track, clipStart, clipLen);
          const noteClip = newNoteClip(freeAt, clipLen, clipNotes);
          track.clips.push(noteClip);
          if (!firstClipId) firstClipId = noteClip.id;
          placedCount += clipNotes.length;
        }

        if (!track.clips.length) return;
        p.tracks.push(track);
        createdTrackId = track.id;
        if (muteCheck.checked && p.decks[d]) {
          p.decks[d].stems[stem].on = false;
        }
      });

      if (!createdTrackId) {
        toast('Seçilen aralıkta nota yerleştirilemedi.');
        busy = false; goBtn.disabled = false; cancelBtn.disabled = false; statusEl.hidden = true;
        return;
      }

      applyLevels();
      if (!prefs.instOpen) setPref('instOpen', true);
      selectTrack(createdTrackId);
      box.close();
      toast(`${STEM_LABEL[stem]} kanalı ${placedCount} notaya dönüştürüldü.${muteCheck.checked ? ' Özgün kanal susturuldu.' : ''}`);
      if (openCheck.checked && firstClipId) {
        openEditor(firstClipId);
      }
    } catch (err) {
      toast(err.message);
      busy = false; goBtn.disabled = false; cancelBtn.disabled = false; statusEl.hidden = true;
    }
  }
}
