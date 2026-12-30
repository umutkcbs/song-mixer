// Alt bölüm: katlanabilir Synthesizer paneli — seçili kanalın ses düğmeleri, hazır sesler ve klavye/davul pedleri.
import {
  ARP_MODES, ARP_RATES, BASE_MIN, BASE_MAX, CHORD_MODES, DRUMS, GROUPS, NOTES, PIANO_KEYS, PRESETS, SCALES,
  clamp, inScale, isBlack, noteName, octaveOf, presetSynth, randomSynth,
} from '../model.js';
import { state, prefs, activeScale, setPref, on, emit, edit, beginEdit, commitEdit, selectedTrack } from '../store.js';
import { player, live, noteOn, noteOff, heardBeat, soundingNotes } from '../player.js';
import { addSynthMenu } from './synth-lanes.js';
import { $, h, btn, menu, drag } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, ...kids) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};

/** Bilgisayar klavyesi şu an enstrüman çalmak için mi yoksa Mikser kısayolları için mi aktif? */
export function isMusicalTyping() {
  if (player.rec || state.view === 'clip') return true;
  if (!selectedTrack()) return false;
  if (prefs.keyMode === 'synth') return true;
  if (prefs.keyMode === 'mixer') return false;
  return prefs.instOpen && state.focus === 'synth';
}

/* ---------- Düğme (Knob) ---------- */

function knob(p, get, set) {
  const norm = (v) => (v - p.min) / (p.max - p.min);
  const count = p.step ? (p.max - p.min) / p.step + 1 : 11;
  const angle = (n) => -135 + 270 * n;
  const ticks = Array.from({ length: count }, (_, i) => svg('line', { x1: 24, y1: 3.5, x2: 24, y2: 7.5, transform: `rotate(${angle(i / (count - 1))} 24 24)` }));
  const hand = svg('line', { class: 'hand', x1: 24, y1: 21, x2: 24, y2: 12.5 });
  const value = h('span', { class: 'knob-value' });
  const el = h('div', { class: 'knob', role: 'slider', tabindex: 0, 'aria-label': p.label, 'aria-valuemin': p.min, 'aria-valuemax': p.max, title: p.tip },
    svg('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true' }, svg('g', { class: 'ticks' }, ...ticks), svg('circle', { class: 'cap', cx: 24, cy: 24, r: 14 }), hand),
    h('span', { class: 'knob-label' }, p.label), value);

  const refresh = () => {
    const v = get(), n = norm(v), zero = p.min < 0 ? 0.5 : 0;
    hand.setAttribute('transform', `rotate(${angle(n)} 24 24)`);
    ticks.forEach((t, i) => {
      const x = i / (count - 1);
      t.classList.toggle('lit', p.cycle ? Math.abs(x - n) < 0.01 : x >= Math.min(zero, n) - 0.01 && x <= Math.max(zero, n) + 0.01 && (n !== zero || zero > 0));
    });
    value.textContent = p.fmt(v);
    el.setAttribute('aria-valuenow', v);
    el.setAttribute('aria-valuetext', p.fmt(v));
  };
  const put = (v) => {
    v = clamp(p.step ? Math.round(v / p.step) * p.step : v, p.min, p.max);
    if (p.min < 0 && !p.step && Math.abs(v) < 0.03) v = 0;
    if (v === get()) return;
    beginEdit();
    set(v);
    refresh();
    emit('live-edit');
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    const from = get(), range = p.max - p.min, travel = p.step ? 34 * (count - 1) : 170;
    el.classList.add('turning');
    drag(e, {
      threshold: 2,
      move: (ev, dx, dy) => put(from + ((dx - dy) / (travel * (ev.shiftKey ? 4 : 1))) * range),
      up: (ev, moved) => {
        el.classList.remove('turning');
        if (!moved && p.cycle) put(get() >= p.max ? p.min : get() + 1);
        commitEdit();
      },
    });
  });
  el.addEventListener('dblclick', () => { if (!p.cycle) { put(p.def); commitEdit(); } });
  el.addEventListener('keydown', (e) => {
    const step = p.step || (p.max - p.min) / 50;
    const d = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    put(get() + d);
    commitEdit();
  });
  refresh();
  return { el, refresh };
}

/* ---------- Ses paneli ---------- */

let knobs = [], builtFor = null, envPath = null;

function buildPanel(track) {
  const panel = $('#panel');
  knobs = []; envPath = null;
  if (!track || track.type === 'drum') { panel.replaceChildren(); return; }
  const synth = () => selectedTrack().synth;
  panel.replaceChildren(...GROUPS.map((g) => {
    const list = g.params.map((p) => knob(p, () => synth()[p.k], (v) => { synth()[p.k] = v; }));
    knobs.push(...list);
    const head = h('h3', {}, g.name);
    if (g.id === 'env') {
      envPath = svg('path', { d: '' });
      head.append(svg('svg', { class: 'env', viewBox: '0 0 56 14', 'aria-hidden': 'true' }, envPath));
    }
    return h('div', { class: `group g-${g.id}`, style: { '--n': g.params.length } }, head, h('div', { class: 'knobs' }, list.map((k) => k.el)));
  }));
}

function refreshPanel() {
  const track = selectedTrack();
  knobs.forEach((k) => k.refresh());
  if (envPath && track?.synth) {
    const { a, d, s, r } = track.synth, top = 2, bottom = 13, y = bottom - (bottom - top) * s;
    const x1 = 1 + a * 14, x2 = x1 + 2 + d * 12, x3 = x2 + 10, x4 = x3 + 2 + r * 14;
    envPath.setAttribute('d', `M1 ${bottom}L${x1} ${top}Q${x1 + 2} ${y} ${x2} ${y}H${x3}Q${x3 + 2} ${bottom} ${x4} ${bottom}`);
  }
}

/* ---------- Başlık ---------- */

function buildHead(track) {
  const head = $('#inst-head');
  const open = prefs.instOpen;
  const collapseBtn = btn({
    icon: open ? 'down' : 'up',
    text: open ? 'Synthesizer' : 'Synthesizer’ı aç',
    label: open ? 'Synthesizer panelini küçült (dalga formlarına yer aç)' : 'Synthesizer panelini aç',
    onclick: () => setPref('instOpen', !prefs.instOpen),
  });
  if (!track) {
    head.replaceChildren(
      collapseBtn,
      h('p', { class: 'muted' }, 'Henüz Synthesizer kanalı yok.'),
      btn({ icon: 'plus', text: 'Synth kanalı ekle', cls: 'primary', 'aria-haspopup': 'menu', onclick: (e) => addSynthMenu(e.currentTarget) }),
    );
    return;
  }
  const drum = track.type === 'drum';
  const presetName = () => {
    const pr = PRESETS.find((p) => p.id === track.preset);
    if (!pr) return 'Özel ses';
    const base = presetSynth(pr.id);
    return Object.keys(base).every((k) => Math.abs(base[k] - track.synth[k]) < 1e-6) ? pr.name : `${pr.name} (değişti)`;
  };
  const apply = (preset, synth) => edit(() => { const t = selectedTrack(); t.preset = preset; t.synth = synth; });
  const playingKeys = isMusicalTyping();
  const keyBtn = btn({
    icon: 'keys',
    text: playingKeys ? 'Klavye: Çalgı' : 'Klavye: Mikser',
    cls: 'toggle',
    'aria-pressed': String(playingKeys),
    label: playingKeys
      ? 'Bilgisayar tuşları şu an çalgı çalıyor (Z-M, Q-P). Mikser kısayollarına (S/Y/E) geçmek için tıkla.'
      : 'Bilgisayar tuşları şu an Mikser kısayollarında (S: Böl, Y: Yeni satır, E: Ses eğrisi). Çalgı çalmak için tıkla.',
    onclick: () => setPref('keyMode', playingKeys ? 'mixer' : 'synth'),
  });

  head.replaceChildren(...[
    collapseBtn,
    h('strong', { class: 'inst-name' }, track.name),
    !drum && h('div', { class: 'cluster' },
      btn({ text: presetName(), icon: 'down', cls: 'drop', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, PRESETS.map((p) => ({ label: p.name, checked: p.id === track.preset, action: () => apply(p.id, presetSynth(p.id)) }))) }),
      btn({ text: 'Rastgele', label: 'Rastgele yeni bir ses üret', onclick: () => apply(null, randomSynth()) })),
    keyBtn,
    h('span', { class: 'spacer' }),
    open && !drum && h('div', { class: 'cluster', role: 'group', 'aria-label': 'Oktav' },
      h('span', { class: 'muted' }, 'Oktav'),
      btn({ icon: 'minus', label: 'Bir oktav kalınlaş', disabled: prefs.base <= BASE_MIN, onclick: () => shiftOctave(-1) }),
      h('output', { class: 'num' }, String(octaveOf(prefs.base))),
      btn({ icon: 'plus', label: 'Bir oktav incel', disabled: prefs.base >= BASE_MAX, onclick: () => shiftOctave(1) })),
    open && !drum && h('div', { class: 'segmented light', role: 'group', 'aria-label': 'Nota adları' }, [['tr', 'Do Re Mi'], ['en', 'C D E']].map(([id, text]) =>
      h('button', { type: 'button', 'aria-pressed': String(prefs.names === id), onclick: () => setPref('names', id) }, text))),
    open && !drum && btn({ text: prefs.knobs ? 'Düğmeleri gizle' : 'Düğmeleri göster', label: 'Ses düğmelerini aç veya kapat', onclick: () => setPref('knobs', !prefs.knobs) }),
  ].filter(Boolean));
}

export function shiftOctave(dir) {
  const base = clamp(prefs.base + dir * 12, BASE_MIN, BASE_MAX);
  if (base !== prefs.base) setPref('base', base);
}

/* ---------- Klavye ve pedler ---------- */

let keyEls = new Map();
let padKnobs = [];

function buildKeys(track) {
  const box = $('#keys');
  keyEls = new Map(); padKnobs = [];
  box.className = '';
  if (!track) { box.replaceChildren(); return; }
  if (track.type === 'drum') { buildPads(box); return; }
  const whites = [], blacks = [];
  const total = PIANO_KEYS.filter((k) => !isBlack(k.offset)).length;
  let w = 0;
  for (const k of PIANO_KEYS) {
    const p = prefs.base + k.offset, black = isBlack(k.offset), name = noteName(p, prefs.names);
    const el = h('div', { class: `key ${black ? 'black' : 'white'}`, data: { p }, 'aria-label': `${name}, ${k.label} tuşu`, role: 'img' },
      h('kbd', {}, k.label), h('span', {}, name, !black && k.offset % 12 === 0 && h('sub', {}, String(octaveOf(p)))));
    if (black) el.style.left = `${(w / total) * 100}%`; else w++;
    (black ? blacks : whites).push(el);
    keyEls.set(p, el);
  }
  box.classList.add('piano');
  box.style.setProperty('--whites', total);
  box.replaceChildren(...whites, ...blacks);
}

function buildPads(box) {
  box.classList.add('pads');
  const drum = () => selectedTrack().drum;
  const order = [4, 5, 6, 7, 0, 1, 2, 3];
  const pads = order.map((i) => {
    const d = DRUMS[i];
    const el = h('div', { class: 'pad', data: { p: i } }, h('kbd', {}, d.label), h('span', {}, d.name));
    keyEls.set(i, el);
    const k = knob({ k: `l${i}`, label: 'Ses', min: 0, max: 1, def: 0.8, fmt: (v) => `%${Math.round(v * 100)}`, tip: `${d.name} ses seviyesi` }, () => drum().levels[i], (v) => { drum().levels[i] = v; });
    padKnobs.push(k);
    return h('div', { class: 'pad-cell' }, el, k.el);
  });
  const rev = knob({ k: 'rev', label: 'Reverb', min: 0, max: 1, def: 0.1, fmt: (v) => `%${Math.round(v * 100)}`, tip: 'Büyük bir salondaymış hissi' }, () => drum().rev, (v) => { drum().rev = v; });
  padKnobs.push(rev);
  box.replaceChildren(h('div', { class: 'pad-grid' }, pads), h('div', { class: 'pad-side' }, rev.el));
}

$('#keys').addEventListener('pointerdown', (e) => {
  const at = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('#keys [data-p]');
  const first = at(e);
  if (!first || e.button) return;
  e.preventDefault();
  const src = `pointer${e.pointerId}`;
  let cur = first;
  noteOn(src, +cur.dataset.p);
  drag(e, {
    threshold: 0,
    move: (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const next = at(ev);
      if (next === cur) return;
      noteOff(src);
      cur = next;
      if (next) noteOn(src, +next.dataset.p);
    },
    up: () => noteOff(src),
  });
});

let lit = new Set();
export function paintKeys() {
  if (!prefs.instOpen) return;
  const now = new Set([...live.values()].filter((n) => n.trackId === state.trackId).map((n) => n.p));
  if (player.playing && !player.waiting) for (const p of soundingNotes(selectedTrack(), heardBeat())) now.add(p);
  for (const p of lit) if (!now.has(p)) keyEls.get(p)?.classList.remove('on');
  for (const p of now) if (!lit.has(p)) keyEls.get(p)?.classList.add('on');
  lit = now;
}
on('live transport', paintKeys);

function buildPlayStrip(track) {
  const bar = $('#inst-play');
  if (!bar) return;
  if (!prefs.instOpen || !track || track.type === 'drum') {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  const sc = activeScale();
  const rootSel = h('select', {
    'aria-label': 'Gam kökü',
    title: 'Gam kök notası',
    disabled: sc.fromSong,
    onchange: (e) => { setPref('scaleFollow', false); setPref('scaleRoot', +e.target.value); e.target.blur(); },
  }, NOTES.map((n, i) => h('option', { value: i, selected: i === sc.root }, n)));

  const scaleSel = h('select', {
    'aria-label': 'Gam türü',
    title: 'Klavyede ve Piano Roll’da vurgulanacak gam',
    disabled: sc.fromSong,
    onchange: (e) => { setPref('scaleFollow', false); setPref('scaleMode', e.target.value); e.target.blur(); },
  }, SCALES.map((s) => h('option', { value: s.id, selected: s.id === sc.mode }, s.name)));

  const followBtn = btn({
    text: sc.fromSong ? `Şarkı tonu (${NOTES[sc.root]} ${sc.mode === 'min' ? 'min' : 'maj'})` : 'Şarkı tonunu izle',
    cls: 'toggle compact',
    'aria-pressed': String(prefs.scaleFollow),
    label: 'A/B şarkısının algılanan tonunu otomatik takip et',
    onclick: () => setPref('scaleFollow', !prefs.scaleFollow),
  });

  const lockBtn = btn({
    icon: 'lock',
    text: 'Gam kilidi',
    cls: 'toggle compact',
    disabled: sc.mode === 'off',
    'aria-pressed': String(prefs.scaleLock && sc.mode !== 'off'),
    label: 'Gam dışındaki tuşlara basınca en yakın uyumlu notaya oturtur',
    onclick: () => setPref('scaleLock', !prefs.scaleLock),
  });

  const chordSel = h('select', {
    'aria-label': 'Tek tuş akor',
    title: 'Tek tuşa basınca otomatik akor basar',
    onchange: (e) => { setPref('chordMode', e.target.value); e.target.blur(); },
  }, CHORD_MODES.map((m) => h('option', { value: m.id, selected: m.id === prefs.chordMode }, m.name)));

  const arpSel = h('select', {
    'aria-label': 'Arpeggiator',
    title: 'Basılı tuşları ortak BPM’e kilitli arpej olarak çalar',
    onchange: (e) => { setPref('arpMode', e.target.value); e.target.blur(); },
  }, ARP_MODES.map((m) => h('option', { value: m.id, selected: m.id === prefs.arpMode }, m.name)));

  const rateSel = h('select', {
    'aria-label': 'Arpej hızı',
    title: 'Arpej adım hızı',
    hidden: prefs.arpMode === 'off',
    onchange: (e) => { setPref('arpRate', +e.target.value); e.target.blur(); },
  }, ARP_RATES.map((r) => h('option', { value: r.id, selected: Math.abs(r.id - prefs.arpRate) < 0.01 }, r.name)));

  bar.replaceChildren(
    h('div', { class: 'cluster' }, h('span', { class: 'muted' }, 'Gam'), followBtn, rootSel, scaleSel, lockBtn),
    h('span', { class: 'sep' }),
    h('div', { class: 'cluster' }, h('span', { class: 'muted' }, 'Akor'), chordSel),
    h('span', { class: 'sep' }),
    h('div', { class: 'cluster' }, h('span', { class: 'muted' }, 'Arpej'), arpSel, rateSel),
  );
}

function paintScaleOnKeys() {
  const sc = activeScale();
  const active = sc.mode !== 'off';
  for (const [p, el] of keyEls) {
    if (!el.classList.contains('key')) continue;
    const hit = active && inScale(p, sc.root, sc.mode);
    const tonic = active && (((p - sc.root) % 12) + 12) % 12 === 0;
    el.classList.toggle('in-scale', hit);
    el.classList.toggle('tonic', tonic);
    el.classList.toggle('out-scale', active && !hit);
  }
}

/* ---------- Çizim ---------- */

function render() {
  const track = selectedTrack();
  const open = prefs.instOpen;
  const key = track ? `${track.id}|${track.type}` : '-';
  document.body.style.setProperty('--ch', track?.color || '#66c7a0');
  $('.instrument').classList.toggle('collapsed', !open || !track);
  if (builtFor !== key) { buildPanel(track); buildKeys(track); builtFor = key; lit = new Set(); }
  $('#panel').hidden = !open || !track || track.type === 'drum' || !prefs.knobs;
  $('#keys').hidden = !open || !track;
  buildHead(track);
  buildPlayStrip(track);
  paintScaleOnKeys();
  refreshPanel();
  padKnobs.forEach((k) => k.refresh());
  paintKeys();
}
on('project', () => { builtFor = null; });
on('project change select focus transport songs', render);
on('prefs', () => { builtFor = null; render(); });
on('live-edit', refreshPanel);
