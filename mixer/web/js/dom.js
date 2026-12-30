// Küçük arayüz yardımcıları: eleman kurma, simge, menü, pencere, sürükleme. (Synt'teki ui/dom.js'in kardeşi.)
import { clamp } from './model.js';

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
  start: '<path d="M5 4v12"/><path d="M16 4.5v11L8 10z" fill="currentColor" stroke="none"/>',
  undo: '<path d="M7 5L3.500 8.500 7 12M4 8.500h7.500a4 4 0 010 8H8"/>',
  redo: '<path d="M13 5l3.500 3.500L13 12M16 8.500H8.500a4 4 0 000 8H12"/>',
  plus: '<path d="M10 4.500v11M4.500 10h11"/>',
  minus: '<path d="M4.500 10h11"/>',
  left: '<path d="M12 4.500L6.500 10l5.500 5.500"/>',
  right: '<path d="M8 4.500l5.500 5.500L8 15.500"/>',
  down: '<path d="M5.500 8l4.500 4.500L14.500 8"/>',
  trash: '<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.600L14 6"/>',
  dots: '<g fill="currentColor" stroke="none"><circle cx="5" cy="10" r="1.500"/><circle cx="10" cy="10" r="1.500"/><circle cx="15" cy="10" r="1.500"/></g>',
  save: '<path d="M10 3.500v9M6.500 9.500L10 13l3.500-3.500M4 16.500h12"/>',
  open: '<path d="M10 13V4M6.500 7.500L10 4l3.500 3.500M4 16.500h12"/>',
  cut: '<circle cx="5.500" cy="14.500" r="2"/><circle cx="14.500" cy="14.500" r="2"/><path d="M7 13l7-9.500M13 13L6 3.500"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.500"/><path d="M13 7V5.500A1.500 1.500 0 0011.500 4h-6A1.500 1.500 0 004 5.500v6A1.500 1.500 0 005.500 13H7"/>',
  paste: '<path d="M7.500 5H5.500A1.500 1.500 0 004 6.500v9A1.500 1.500 0 005.500 17h9a1.500 1.500 0 001.500-1.500v-9A1.500 1.500 0 0014.500 5h-2"/><rect x="7.500" y="3" width="5" height="3.500" rx="1"/><path d="M10 9v5M7.800 11.800L10 14l2.200-2.200"/>',
  row: '<rect x="3.500" y="3.500" width="13" height="5" rx="1.200"/><path d="M10 11v5.500M7.300 14L10 16.700l2.700-2.700"/>',
  curve: '<path d="M3.500 14.500c5 0 4-9 8-9 2.500 0 3 3 5 5"/><g fill="currentColor" stroke="none"><circle cx="3.500" cy="14.500" r="2"/><circle cx="11" cy="5.500" r="2"/><circle cx="16.500" cy="10.500" r="2"/></g>',
  magnet: '<path d="M5 4v6a5 5 0 0010 0V4M5 7h3M12 7h3M8 4v6a2 2 0 004 0V4"/>',
};
export function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
}

/** Simge ve/veya yazılı düğme. */
export function btn({ icon: ic, text, label, onclick, cls = '', ...rest }) {
  return h('button', { type: 'button', class: `btn ${cls}`, 'aria-label': text ? null : label, title: label, onclick, ...rest }, ic && icon(ic), text && h('span', {}, text));
}

/** Basılıyken pencere genelinde izler; `move` ilk harekette, `up` her durumda çağrılır. */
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

/* ---------- Menü ---------- */

let closeMenu = null;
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

export function dialog(title, body) {
  const el = h('dialog', { 'aria-label': title },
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
