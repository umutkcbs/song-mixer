// Ses eğrisi: kanal satırında noktalarla çizilen ses düzeyi. Noktalar parçaya bağlıdır, parçayla taşınır ve kopyalanır.
import { CURVE_MAX, STEMS, clamp, curveAt, spansOf } from './model.js';
import { emit, beginEdit, commitEdit, edit, readyDecks } from './store.js';
import { snapTo } from './clips.js';
import { xOf, beatOf, redraw, waves } from './view.js';
import { drag } from './dom.js';

const INSET = 6, GRAB = 9, GAP = 0.01; // satır payı ve tutma yarıçapı (piksel), iki nokta arası en az (vuruş)
/** `active` ve `hover`: { clip, stem, index }. `kind`: yeni noktanın geçişi. */
export const curves = { on: false, kind: 'smooth', active: null, hover: null };
const same = (p, q) => p === q || (p && q && p.clip === q.clip && p.stem === q.stem && p.index === q.index);

export function toggleCurves(on = !curves.on) {
  Object.assign(curves, { on, active: null, hover: null });
  redraw();
  emit('curves');
  if (on) emit('toast', 'Kanal satırına tıkla: nokta eklenir. Sürükle: taşınır. Geçişi seçmek veya silmek için sağ tıkla.');
}

/* ---------- Konum: satır içinde yükseklik = ses düzeyi ---------- */

const topOf = (hgt, row) => (hgt / STEMS.length) * row + INSET;
const tall = (hgt) => hgt / STEMS.length - INSET * 2;
const yOf = (hgt, row, v) => topOf(hgt, row) + (1 - v / CURVE_MAX) * tall(hgt);
/** %100'ün hemen yanında tam %100'e oturur; `free` ise oturmaz. */
function valueOf(hgt, row, y, free) {
  const v = clamp((1 - (y - topOf(hgt, row)) / tall(hgt)) * CURVE_MAX, 0, CURVE_MAX);
  return !free && Math.abs(v - 1) < 0.04 ? 1 : Math.round(v * 100) / 100;
}

/** İşaretçinin altındaki parça, kanal ve varsa nokta (`index`, yoksa -1). */
export function curveHit(d, x, y) {
  const r = readyDecks().find((q) => q.d === d);
  if (!r) return null;
  const spans = spansOf(r.song, r.deck), within = (pad) => spans.find((s) => x >= xOf(s.start) - pad && x <= xOf(s.end) + pad);
  const span = within(0) ?? within(GRAB);
  if (!span) return null;
  const hgt = waves[d].clientHeight, row = clamp(Math.floor((y / hgt) * STEMS.length), 0, STEMS.length - 1), stem = STEMS[row][0];
  const points = span.clip.curves?.[stem] ?? [];
  let index = -1, best = GRAB;
  points.forEach((p, i) => {
    const beat = span.clip.at + p.b, dist = Math.hypot(xOf(beat) - x, yOf(hgt, row, p.v) - y);
    if (beat >= span.start - GAP && beat <= span.end + GAP && dist < best) { best = dist; index = i; }
  });
  return { ...span, stem, row, hgt, points, index, beat: beatOf(x) - span.clip.at };
}
const spotOf = (u) => (u && u.index >= 0 ? { clip: u.clip.id, stem: u.stem, index: u.index } : null);

/* ---------- Düzenleme ---------- */

export function curveMove(d, x, y) {
  const under = curveHit(d, x, y), spot = spotOf(under);
  if (!same(spot, curves.hover)) { curves.hover = spot; redraw(); }
  return !under ? 'text' : spot ? 'grab' : 'crosshair';
}

/** Noktayı tutar; nokta yoksa oraya ekler. Parça dışına basıldıysa false döner. */
export function curveDown(e, d, x, y) {
  const u = curveHit(d, x, y);
  if (!u) return false;
  const { clip, stem, row, hgt } = u, first = u.start - clip.at, last = u.end - clip.at;
  let { points, index } = u;
  beginEdit();
  if (index < 0) {
    const b = clamp(snapTo(beatOf(x), e.altKey) - clip.at, first, last), line = curveAt(points, b);
    const v = Math.abs(yOf(hgt, row, line) - y) < 5 ? line : valueOf(hgt, row, y, e.altKey);
    clip.curves ??= {};
    points = clip.curves[stem] ??= [];
    index = points.findIndex((p) => Math.abs(p.b - b) < GAP);
    if (index >= 0) points[index].v = v;
    else {
      index = points.filter((p) => p.b < b).length;
      const between = index > 0 && index < points.length; // var olan bir geçişin ortası: türünü korur
      points.splice(index, 0, { b, v, kind: between ? points[index - 1].kind : curves.kind });
    }
  }
  const p = points[index], was = { ...p }, y0 = yOf(hgt, row, p.v);
  const lo = Math.max(first, index > 0 ? points[index - 1].b + GAP : first), hi = Math.min(last, index < points.length - 1 ? points[index + 1].b - GAP : last);
  curves.active = curves.hover = { clip: clip.id, stem, index };
  drag(e, {
    threshold: 2,
    move(ev, dx, dy) {
      p.b = Math.abs(dx) < 4 ? was.b : clamp(snapTo(clip.at + was.b + beatOf(x + dx) - beatOf(x), ev.altKey) - clip.at, lo, hi);
      p.v = Math.abs(dy) < 2 ? was.v : valueOf(hgt, row, y0 + dy, ev.altKey);
      redraw();
    },
    up() { commitEdit(); redraw(); emit('curves'); },
  });
  redraw();
  emit('curves');
  return true;
}

/** Menüde geçiş türü seçilecek aralığın sol noktası; aralık yoksa -1. */
export function stretchOf({ points, index, beat }) {
  const left = index >= 0 ? Math.min(index, points.length - 2) : points.filter((p) => p.b <= beat).length - 1;
  return left < points.length - 1 ? left : -1;
}
export function setKind({ points }, left, kind) {
  curves.kind = kind;
  edit(() => { points[left].kind = kind; });
}
function drop(clip, stem) {
  delete clip.curves[stem];
  if (!Object.keys(clip.curves).length) delete clip.curves;
}
export function clearCurve({ clip, stem }) {
  edit(() => drop(clip, stem));
  curves.active = curves.hover = null;
  emit('curves');
}
/** Verilen, yoksa son tıklanan noktayı siler. */
export function removePoint(spot = curves.active) {
  const span = spot && readyDecks().flatMap((r) => spansOf(r.song, r.deck)).find((s) => s.clip.id === spot.clip);
  const points = span?.clip.curves?.[spot.stem];
  if (!points?.[spot.index]) { emit('toast', 'Önce silmek istediğin noktaya tıkla.'); return; }
  edit(() => {
    points.splice(spot.index, 1);
    // Görünen nokta kalmadıysa kesimin dışında kalan gizli noktalar da gider: ses %100'e döner.
    if (!points.some((p) => span.clip.at + p.b >= span.start - GAP && span.clip.at + p.b <= span.end + GAP)) drop(span.clip, spot.stem);
  });
  curves.active = curves.hover = null;
  emit('curves');
}

/* ---------- Çizim ---------- */

export function drawCurves(g, deck, { clip, start, end }, w, hgt) {
  const from = Math.max(0, xOf(start)), to = Math.min(w, xOf(end));
  if (from >= to) return;
  g.save();
  g.lineJoin = 'round';
  STEMS.forEach(([stem], row) => {
    const points = clip.curves?.[stem] ?? [];
    if (!points.length && !curves.on) return;
    const y = (x) => yOf(hgt, row, curveAt(points, beatOf(x) - clip.at)), line = new Path2D();
    line.moveTo(from, y(from));
    for (let x = from + 1; x < to; x++) line.lineTo(x, y(x));
    line.lineTo(to, y(to));
    g.globalAlpha = deck.stems[stem].on ? 1 : 0.5;
    if (curves.on) {
      const area = new Path2D(line), floor = topOf(hgt, row) + tall(hgt), full = yOf(hgt, row, 1);
      area.lineTo(to, floor); area.lineTo(from, floor); area.closePath();
      g.fillStyle = 'rgb(255 255 255 / .1)'; g.fill(area);
      g.setLineDash([2, 5]); g.lineWidth = 1; g.strokeStyle = 'rgb(255 255 255 / .45)'; // %100
      g.beginPath(); g.moveTo(from, full); g.lineTo(to, full); g.stroke(); g.setLineDash([]);
    }
    g.lineWidth = curves.on ? 4.5 : 3.5; g.strokeStyle = 'rgb(16 20 28 / .75)'; g.stroke(line);
    g.lineWidth = curves.on ? 2 : 1.5; g.strokeStyle = '#fff'; g.stroke(line);
    points.forEach((p, index) => {
      const beat = clip.at + p.b;
      if (beat < start - GAP || beat > end + GAP) return;
      const px = xOf(beat), py = yOf(hgt, row, p.v), spot = { clip: clip.id, stem, index };
      const active = curves.on && same(spot, curves.active), hover = curves.on && same(spot, curves.hover);
      g.beginPath(); g.arc(px, py, curves.on ? (active || hover ? 6 : 4.5) : 2.5, 0, 7);
      g.fillStyle = active ? '#ff6b5e' : '#fff'; g.fill();
      if (curves.on) { g.lineWidth = 2; g.strokeStyle = '#10141c'; g.stroke(); }
      if (!hover) return;
      const text = `%${Math.round(p.v * 100)}`;
      g.font = '700 11.5px "Segoe UI", system-ui, sans-serif'; g.textBaseline = 'middle';
      const wide = g.measureText(text).width + 10, left = px + 10 + wide > to ? px - 10 - wide : px + 10, mid = clamp(py, topOf(hgt, row) + 5, topOf(hgt, row) + tall(hgt) - 5);
      g.fillStyle = '#10141c'; g.beginPath(); g.roundRect(left, mid - 9, wide, 18, 4); g.fill();
      g.fillStyle = '#fff'; g.fillText(text, left + 5, mid + 0.5);
    });
  });
  g.restore();
}
