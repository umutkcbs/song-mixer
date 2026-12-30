// Zaman çizelgesi: cetvel, dalga formları, sürükleme, kırpma, geçişler ve çalma çizgisi.
import { BAR, DECKS, MAIN, STEMS, carve, clamp, extent, secAt, spansOf } from './model.js';
import { state, on, emit, beginEdit, commitEdit, deckSong, peaks, readyDecks } from './store.js';
import { player, heardBeat, mixEnd, seek } from './player.js';
import { board, clearPasteSpot, limitMove, moveBy, select, selection, snap, snapTo } from './clips.js';
import { curves, curveDown, curveHit, curveMove, drawCurves } from './curves.js';
import { $, h, drag } from './dom.js';

const COLORS = { a: '#f2b134', b: '#62b6e8' };
/** Ek satır, ayrıldığı şarkının rengini taşır. */
export const colorOf = (d) => COLORS[state.mix[d]?.from ?? d] ?? COLORS.a;
const PAD = 10; // çizelgenin solunda bırakılan boşluk (piksel)
const EDGE = 7, KNOB = 9;
export const view = { ppb: 6 };

const scroller = $('#hscroll'), spacer = scroller.firstElementChild;
const ruler = $('#ruler'), playhead = $('#playhead'), timeline = $('#timeline');
const waves = Object.fromEntries(DECKS.map((d) => [d, h('canvas', { class: 'wave', tabindex: 0, role: 'application', 'aria-label': `${MAIN.includes(d) ? `${d.toUpperCase()} şarkısının` : 'Ayrılan parçaların'} dalga formu. Shift ve ok tuşlarıyla kaydırılır.` })]));

export const xOf = (beat) => PAD + beat * view.ppb - scroller.scrollLeft;
export const beatOf = (x) => (x - PAD + scroller.scrollLeft) / view.ppb;
const widthOf = () => ruler.clientWidth;
const total = () => Math.max(16 * BAR, mixEnd() + 8 * BAR);

/* ---------- Çizim ---------- */

let dirty = true;
export const redraw = () => { dirty = true; };

function prepare(canvas) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, hgt = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hgt);
  return [g, w, hgt];
}
/** Etiketler sıkışmasın diye kaç ölçüde bir çizgi gösterileceği. */
const barStep = () => [1, 2, 4, 8, 16, 32].find((n) => n * BAR * view.ppb >= 44) ?? 64;

function gridLines(g, w, hgt, left = 0, right = w) {
  const step = snap.size && snap.size < 1 && snap.size * view.ppb >= 12 ? snap.size : view.ppb >= 12 ? 1 : view.ppb * BAR >= 12 ? BAR : barStep() * BAR;
  for (let b = Math.max(0, Math.ceil(beatOf(left) / step) * step); xOf(b) < right; b += step) {
    g.fillStyle = b % (barStep() * BAR) === 0 ? '#45546e' : b % BAR === 0 ? '#2f3b50' : '#263145';
    g.fillRect(Math.round(xOf(b)), 0, 1, hgt);
  }
}
function drawRuler() {
  const [g, w, hgt] = prepare(ruler);
  const step = view.ppb >= 44 ? 1 : barStep() * BAR; // yakından bakınca vuruşlar da numaralanır
  g.font = '500 11.5px "Avenir Next", "Segoe UI", system-ui, sans-serif';
  g.textBaseline = 'middle';
  for (let b = Math.max(0, Math.floor(beatOf(0) / step) * step); xOf(b) < w; b += step) {
    const x = Math.round(xOf(b));
    g.fillStyle = '#45546e'; g.fillRect(x, hgt - 9, 1, 9);
    g.fillStyle = '#a3b0c4'; g.fillText(b % BAR ? `${Math.floor(b / BAR) + 1}.${(b % BAR) + 1}` : b / BAR + 1, x + 5, hgt / 2 + 1);
  }
}

function drawWave(d) {
  if (!state.mix[d] && !MAIN.includes(d)) return; // kapalı ek satır
  const color = colorOf(d), [g, w, hgt] = prepare(waves[d]);
  gridLines(g, w, hgt);
  const deck = state.mix[d], song = deckSong(d), data = peaks.get(song?.id);
  if (!data || song.status !== 'ready' || deck.fresh) return;
  const row = hgt / STEMS.length, spans = spansOf(song, deck);

  // Dalga formu: parçanın çizelgedeki yerinden şarkının içindeki yere bakarak çizilir.
  const wave = (at, x0, x1, fill) => {
    const from = Math.max(0, Math.floor(x0)), to = Math.min(w, Math.ceil(x1));
    if (from >= to) return;
    const sec = (x) => secAt(song, (beatOf(x) - at) / deck.mult) * 100;
    STEMS.forEach(([stem], i) => {
      const mid = row * (i + 0.5), amp = row / 2 - 3, array = data[stem], path = new Path2D();
      let p = sec(from);
      for (let x = from; x < to; x++) {
        const q = sec(x + 1);
        let top = 0;
        for (let k = Math.max(0, Math.floor(p)), end = Math.min(array.length, Math.max(k + 1, Math.ceil(q))); k < end; k++) if (array[k] > top) top = array[k];
        p = q;
        const y = Math.max(0.5, (top / data.max) ** 0.8 * amp);
        path.rect(x, mid - y, 1, y * 2);
      }
      g.fillStyle = fill(stem); g.fill(path);
    });
  };
  if (spans.length === 1 && !deck.from) { // tek parçada kırpılan kısım soluk görünür; kenarından çekince geri gelir
    const [first, last] = extent(song, deck), { clip, start, end } = spans[0];
    wave(clip.at, xOf(clip.at + first), xOf(start), () => '#33415a');
    wave(clip.at, xOf(end), xOf(clip.at + last), () => '#33415a');
  }
  const order = (s) => (selection.has(s.clip.id) ? 1 : 0);
  for (const { clip, start, end } of [...spans].sort((p, q) => order(p) - order(q))) {
    const x0 = xOf(start), x1 = xOf(end), chosen = selection.has(clip.id);
    if (x1 < 0 || x0 > w) continue;
    g.save();
    g.beginPath(); g.roundRect(x0, 1, x1 - x0, hgt - 2, 5); g.clip();
    g.fillStyle = '#1a2230'; g.fillRect(x0, 0, x1 - x0, hgt); // sürüklenirken alttaki parçayı örter
    g.fillStyle = color + (chosen ? '3d' : '1f'); g.fillRect(x0, 0, x1 - x0, hgt);
    gridLines(g, w, hgt, Math.max(0, x0), Math.min(w, x1));
    STEMS.forEach((_, i) => { if (i) { g.fillStyle = '#1a2230'; g.fillRect(x0, Math.round(row * i), x1 - x0, 1); } });
    wave(clip.at, x0, x1, (stem) => (deck.stems[stem].on ? color : '#53617a'));
    // Geçişler: eğrinin üstünde kalan kısım karartılır.
    const f0 = xOf(start + clip.fadeIn), f1 = xOf(end - clip.fadeOut);
    const curve = (xa, xb, rise) => {
      g.beginPath(); g.moveTo(xa, 0);
      for (let i = 0; i <= 24; i++) { const k = i / 24; g.lineTo(xa + (xb - xa) * k, hgt * (1 - Math.sin((Math.PI / 2) * (rise ? k : 1 - k)))); }
      g.lineTo(xb, 0); g.closePath(); g.fillStyle = 'rgb(16 20 28 / .62)'; g.fill();
    };
    if (clip.fadeIn) curve(x0, f0, true);
    if (clip.fadeOut) curve(f1, x1, false);
    drawCurves(g, deck, { clip, start, end }, w, hgt);
    g.restore();

    g.lineWidth = chosen ? 2 : 1; g.strokeStyle = chosen ? '#fff' : color;
    g.beginPath(); g.roundRect(x0 + 1, 1, Math.max(1, x1 - x0 - 2), hgt - 2, 5); g.stroke();
    if (hover === clip.id && x1 - x0 > KNOB * 4) for (const x of [Math.max(f0, x0 + KNOB), Math.min(f1, x1 - KNOB)]) {
      g.beginPath(); g.arc(x, KNOB, 5.5, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#1a2230'; g.stroke();
    }
  }
  if (board?.at != null && board.items.some((i) => i.song === song.id)) { // yapıştırılacak yer
    g.setLineDash([5, 4]); g.lineWidth = 2; g.strokeStyle = '#fff';
    g.beginPath(); g.moveTo(xOf(board.at), 0); g.lineTo(xOf(board.at), hgt); g.stroke(); g.setLineDash([]);
  }
}

let hover = null;
let last = -1, wasVisible = false;
export function frame() {
  const beat = heardBeat(), playing = player.playing && !player.waiting;
  if (playing) { // çizgi sağdan çıkınca sayfayı ilerlet, elle kaydırmaya karışma
    const x = xOf(beat), visible = x >= 0 && x <= widthOf() - 12;
    if (wasVisible && !visible) scroller.scrollLeft = Math.max(0, beat * view.ppb - 30); else wasVisible = visible;
  } else wasVisible = true;
  if (dirty) {
    dirty = false;
    last = -1;
    spacer.style.width = `${PAD + total() * view.ppb}px`;
    drawRuler();
    DECKS.forEach(drawWave);
  }
  if (beat !== last) {
    last = beat;
    const x = xOf(beat);
    playhead.style.transform = `translateX(${ruler.offsetLeft + x}px)`;
    playhead.hidden = x < -1 || x > widthOf();
  }
}

/* ---------- Yakınlaştırma ve kaydırma ---------- */

export function zoom(factor, x = clamp(xOf(heardBeat()), 0, widthOf())) {
  const beat = beatOf(x);
  view.ppb = clamp(view.ppb * factor, 0.6, 400);
  spacer.style.width = `${PAD + total() * view.ppb}px`;
  scroller.scrollLeft = PAD + beat * view.ppb - x;
  redraw();
}
export function fit() {
  view.ppb = clamp((widthOf() - PAD - 24) / Math.max(4 * BAR, mixEnd()), 0.6, 90);
  spacer.style.width = `${PAD + total() * view.ppb}px`;
  scroller.scrollLeft = 0;
  redraw();
}
scroller.addEventListener('scroll', redraw);
timeline.addEventListener('wheel', (e) => {
  const overWave = e.target === ruler || e.target.classList.contains('wave');
  if (!overWave) return;
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0022), e.clientX - ruler.getBoundingClientRect().left); return; }
  const dx = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX;
  if (dx) { e.preventDefault(); scroller.scrollLeft += dx; }
}, { passive: false });

/* ---------- Fare ve klavye ---------- */

/** İşaretçinin altındaki parça ve neresinden tutulduğu. */
function hit(d, x, y) {
  const { deck, song } = readyDecks().find((r) => r.d === d) ?? {};
  if (!deck) return null;
  const near = spansOf(song, deck).map((span) => ({ span, x0: xOf(span.start), x1: xOf(span.end) }))
    .filter((s) => x > s.x0 - EDGE && x < s.x1 + EDGE)
    .sort((p, q) => (x < p.x0 || x > p.x1) - (x < q.x0 || x > q.x1) || selection.has(q.span.clip.id) - selection.has(p.span.clip.id));
  if (!near.length) return null;
  const { span, x0, x1 } = near[0], { clip } = span, edge = Math.min(EDGE, (x1 - x0) / 4);
  const f0 = Math.max(xOf(span.start + clip.fadeIn), x0 + KNOB), f1 = Math.min(xOf(span.end - clip.fadeOut), x1 - KNOB);
  let part = 'move';
  if (y < KNOB * 2 + 2 && x1 - x0 > KNOB * 4 && Math.abs(x - f1) < KNOB) part = 'fadeOut';
  else if (y < KNOB * 2 + 2 && x1 - x0 > KNOB * 4 && Math.abs(x - f0) < KNOB) part = 'fadeIn';
  else if (x < x0 + edge) part = 'in';
  else if (x > x1 - edge) part = 'out';
  return { part, span, deck, song };
}
const CURSOR = { in: 'ew-resize', out: 'ew-resize', fadeIn: 'col-resize', fadeOut: 'col-resize', move: 'grab' };
const goTo = (beat, e) => { clearPasteSpot(); seek(Math.max(0, snapTo(beat, e.altKey))); };

for (const d of DECKS) {
  const el = waves[d];
  const where = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  el.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    if (curves.on) { hover = null; el.style.cursor = curveMove(d, ...where(e)); return; }
    const under = hit(d, ...where(e)), id = under?.span.clip.id ?? null;
    el.style.cursor = CURSOR[under?.part] ?? 'text';
    if (hover !== id) { hover = id; redraw(); }
  });
  el.addEventListener('pointerleave', () => { hover = curves.hover = null; redraw(); });
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    if (curves.on && curveDown(e, d, ...where(e))) return;
    const [x, y] = where(e), under = hit(d, x, y), add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!under) { drag(e, { up: (ev) => { if (!add) select([]); goTo(beatOf(x), ev); } }); return; }
    const { part, span, deck, song } = under, { clip } = span, id = clip.id, was = { ...clip };
    if (!selection.has(id) && !add) select([id]);
    const moving = spansOf(song, deck).filter((s) => s.clip.id === id || selection.has(s.clip.id)).map((s) => ({ ...s, at: s.clip.at }));
    const [first, last] = extent(song, deck), size = span.end - span.start, min = Math.min(size, 0.25);
    beginEdit();
    drag(e, {
      move(ev, dx) {
        const db = dx / view.ppb, free = ev.altKey;
        if (part === 'move') {
          el.style.cursor = 'grabbing';
          const by = limitMove(moving, snapTo(was.at + db, free) - was.at);
          for (const s of moving) s.clip.at = s.at + by;
        }
        if (part === 'in') { clip.in = clamp(snapTo(span.start + db, free) - was.at, Math.max(first, -was.at), span.end - was.at - min); clip.fadeIn = Math.min(was.fadeIn, span.end - was.at - clip.in - clip.fadeOut); }
        if (part === 'out') { clip.out = clamp(snapTo(span.end + db, free) - was.at, span.start - was.at + min, last); clip.fadeOut = Math.min(was.fadeOut, clip.out - (span.start - was.at) - clip.fadeIn); }
        if (part === 'fadeIn') clip.fadeIn = clamp(snapTo(was.fadeIn + db, free), 0, size - clip.fadeOut);
        if (part === 'fadeOut') clip.fadeOut = clamp(snapTo(was.fadeOut - db, free), 0, size - clip.fadeIn);
        redraw();
        emit('moving');
      },
      up(ev, moved) {
        el.style.cursor = '';
        if (moved) carve(song, deck, new Set(part === 'move' ? moving.map((s) => s.clip.id) : [id]));
        commitEdit();
        if (moved) return;
        if (add) select([id], true); else { select([id]); goTo(beatOf(x), ev); }
      },
    });
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const spot = curves.on && curveHit(d, ...where(e));
    if (spot) { emit('curve-menu', { x: e.clientX, y: e.clientY, spot }); return; }
    const [x, y] = where(e), under = hit(d, x, y), at = Math.max(0, snapTo(beatOf(x), e.altKey));
    if (under && !selection.has(under.span.clip.id)) select([under.span.clip.id]);
    emit('clip-menu', { x: e.clientX, y: e.clientY, at, onClip: !!under });
  });
  el.addEventListener('keydown', (e) => {
    if (!e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); e.stopPropagation();
    moveBy(d, (e.key === 'ArrowRight' ? 1 : -1) * stepOf(e.altKey));
  });
}
ruler.addEventListener('pointerdown', (e) => {
  if (e.button) return;
  drag(e, { threshold: 0, up: (ev) => { clearPasteSpot(); seek(Math.max(0, beatOf(ev.clientX - ruler.getBoundingClientRect().left))); redraw(); } });
});

/** Bir adım: hizalama birimi, hizalama kapalıysa 10 milisaniye. */
export const stepOf = (fine = false) => (fine || !snap.size ? (0.01 * state.mix.tempo) / 60 : snap.size);

new ResizeObserver(redraw).observe(timeline);
on('change songs select', redraw);
on('placed', () => requestAnimationFrame(fit));
export { waves };
