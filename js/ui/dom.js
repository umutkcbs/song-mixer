// Küçük arayüz yardımcıları: eleman kurma, simge, menü, pencere, sürükleme.
import { clamp } from '../model.js';

export const $ = (sel, root = document) => root.querySelector(sel);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

const ICONS = {
  play: '<path d="M6 4l10 6-10 6z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M6 4h3v12H6zM11 4h3v12h-3z" fill="currentColor" stroke="none"/>',
  stop: '<path d="M5 5h10v10H5z" fill="currentColor" stroke="none"/>',
  rec: '<circle cx="10" cy="10" r="5.5" fill="currentColor" stroke="none"/>',
  start: '<path d="M5 4v12"/><path d="M16 4.5v11L8 10z" fill="currentColor" stroke="none"/>',
  undo: '<path d="M7 5L3.5 8.5 7 12M4 8.5h7.5a4 4 0 010 8H8"/>',
  redo: '<path d="M13 5l3.5 3.5L13 12M16 8.5H8.5a4 4 0 000 8H12"/>',
  loop: '<path d="M13 3.5l2.5 2.5L13 8.5M15 6H7a3.5 3.5 0 00-3.5 3.5M7 16.5L4.5 14 7 11.5M5 14h8a3.5 3.5 0 003.5-3.5"/>',
  metro: '<path d="M7.5 3.5h5l3 13h-11zM10 13l4-7.5"/>',
  magnet: '<path d="M5 4v6a5 5 0 0010 0V4M5 7h3M12 7h3M8 4v6a2 2 0 004 0V4"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  minus: '<path d="M4.5 10h11"/>',
  left: '<path d="M12 4.5L6.5 10l5.5 5.5"/>',
  right: '<path d="M8 4.5l5.5 5.5L8 15.5"/>',
  up: '<path d="M5.5 12l4.5-4.5L14.5 12"/>',
  down: '<path d="M5.5 8l4.5 4.5L14.5 8"/>',
  back: '<path d="M12 4l-6 6 6 6"/>',
  cut: '<circle cx="5.5" cy="14.5" r="2"/><circle cx="14.5" cy="14.5" r="2"/><path d="M7 13l7-9.5M13 13L6 3.5"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 7V5.5A1.5 1.5 0 0011.5 4h-6A1.5 1.5 0 004 5.5v6A1.5 1.5 0 005.5 13H7"/>',
  paste: '<path d="M7.5 5H5.5A1.5 1.5 0 004 6.5v9A1.5 1.5 0 005.5 17h9a1.5 1.5 0 001.5-1.5v-9A1.5 1.5 0 0014.5 5h-2"/><rect x="7.5" y="3" width="5" height="3.5" rx="1"/><path d="M10 9v5M7.8 11.8L10 14l2.2-2.2"/>',
  row: '<rect x="3.5" y="3.5" width="13" height="5" rx="1.2"/><path d="M10 11v5.5M7.3 14L10 16.7l2.7-2.7"/>',
  curve: '<path d="M3.5 14.5c5 0 4-9 8-9 2.5 0 3 3 5 5"/><g fill="currentColor" stroke="none"><circle cx="3.5" cy="14.5" r="2"/><circle cx="11" cy="5.5" r="2"/><circle cx="16.5" cy="10.5" r="2"/></g>',
  trash: '<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6"/>',
  pencil: '<path d="M4 16l.8-3.5L13 4.3l2.7 2.7-8.2 8.2z"/>',
  dots: '<g fill="currentColor" stroke="none"><circle cx="5" cy="10" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="15" cy="10" r="1.5"/></g>',
  save: '<path d="M10 3.5v9M6.5 9.5L10 13l3.5-3.5M4 16.5h12"/>',
  open: '<path d="M10 13V4M6.5 7.5L10 4l3.5 3.5M4 16.5h12"/>',
  note: '<path d="M8 14.5V5.5l8-1.5v8.5"/><circle cx="6" cy="14.5" r="2.2"/><circle cx="14" cy="12.5" r="2.2"/>',
  keys: '<rect x="2.5" y="4.5" width="15" height="11" rx="1.5"/><path d="M6.5 4.5v6.5M10 4.5v6.5M13.5 4.5v6.5M5.5 4.5h2v5h-2zM12.5 4.5h2v5h-2z" stroke-width="1.3"/>',
  fx: '<path d="M4 6h12M4 10h12M4 14h12"/><circle cx="7" cy="6" r="1.8" fill="currentColor"/><circle cx="13" cy="10" r="1.8" fill="currentColor"/><circle cx="9" cy="14" r="1.8" fill="currentColor"/>',
  flag: '<path d="M5 17V3.5h9l-2 3.5 2 3.5H5"/>',
  lock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 016 0V9"/>',
  spark: '<path d="M10 2.5l1.8 5.2L17 9.5l-5.2 1.8L10 16.5l-1.8-5.2L3 9.5l5.2-1.8z"/>',
};

export function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
}

export function btn({ icon: ic, text, label, onclick, cls = '', ...rest }) {
  return h('button', { type: 'button', class: `btn ${cls}`, 'aria-label': text ? null : label, title: label, onclick, ...rest }, ic && icon(ic), text && h('span', {}, text));
}

export function drag(e, { move, up, threshold = 3 }) {
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < threshold) return;
    moved = true;
    move?.(ev, ev.clientX - x0, ev.clientY - y0);
  };
  const onUp = (ev) => {
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerup', onUp);
    removeEventListener('pointercancel', onUp);
    up?.(ev, moved);
  };
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onUp);
}

export function edgeScroll(scroller, e, left = 0) {
  const r = scroller.getBoundingClientRect();
  if (e.clientX > r.right - 30) scroller.scrollLeft += 14;
  else if (e.clientX < r.left + left + 16) scroller.scrollLeft -= 14;
}

export function follower(scroller, headWidth) {
  let was = false;
  return (x, playing) => {
    const left = scroller.scrollLeft, width = scroller.clientWidth - headWidth;
    const visible = x >= left && x <= left + width - 12;
    if (playing && was && !visible) { scroller.scrollLeft = Math.max(0, x - 40); return; }
    was = visible;
  };
}

/* ---------- Menü ---------- */

let closeMenu = null;
export const menuOpen = () => !!closeMenu;
export function menu(anchor, items) {
  const again = closeMenu?.anchor === anchor;
  closeMenu?.();
  if (again) return;
  const el = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => it === '-'
    ? h('hr')
    : h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : it.checked ? 'checked' : '', onclick: () => { close(); it.action(); } }, h('span', {}, it.label), it.hint && h('small', {}, it.hint))));
  document.body.append(el);
  const a = anchor.getBoundingClientRect(), m = el.getBoundingClientRect();
  el.style.left = `${clamp(a.left, 8, innerWidth - m.width - 8)}px`;
  el.style.top = `${a.bottom + 6 + m.height > innerHeight ? Math.max(8, a.top - m.height - 6) : a.bottom + 6}px`;
  const outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  const keys = (e) => {
    const all = [...el.querySelectorAll('button')], i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { close(); anchor.focus(); }
    else if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus();
    else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  function close() {
    el.remove(); closeMenu = null; anchor.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', outside, true); removeEventListener('keydown', keys, true); removeEventListener('blur', close);
  }
  close.anchor = anchor;
  closeMenu = close;
  anchor.setAttribute('aria-expanded', 'true');
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', keys, true);
  addEventListener('blur', close);
  el.querySelector('button')?.focus({ preventScroll: true });
}

/* ---------- Pencere ve bildirim ---------- */

export function dialog(title, body, { wide = false } = {}) {
  const el = h('dialog', { class: wide ? 'wide' : '', 'aria-label': title },
    h('header', {}, h('h2', {}, title), h('button', { type: 'button', class: 'btn', onclick: () => el.close() }, 'Kapat')), body);
  el.addEventListener('close', () => el.remove());
  el.addEventListener('pointerdown', (e) => { if (e.target === el) el.close(); });
  document.body.append(el);
  el.showModal();
  return el;
}

export function ask(title, text, yes) {
  return new Promise((done) => {
    let answer = false;
    const el = h('dialog', { 'aria-label': title }, h('h2', {}, title), h('p', {}, text),
      h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => el.close() }, 'Vazgeç'),
        h('button', { type: 'button', class: 'btn danger', onclick: () => { answer = true; el.close(); } }, yes)));
    el.addEventListener('close', () => { el.remove(); done(answer); });
    document.body.append(el);
    el.showModal();
  });
}

let toastTimer;
export function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}

export function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]/g, '-') });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
