// Small popup menus (e.g. "Edit with…").
import { icon } from './icons.js';
import { api, esc, toast } from './util.js';

let open = null;

function close() {
  if (!open) return;
  open.remove();
  open = null;
  document.removeEventListener('mousedown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
}
function onOutside(e) {
  if (open && !open.contains(e.target)) close();
}
function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  }
}

/**
 * Shows a menu under `anchor`. items: [{label, icon?, sub?, run}] or 'sep'.
 */
export function showMenu(anchor, items, { dark = false } = {}) {
  close();
  const el = document.createElement('div');
  el.className = `menu${dark ? ' dark' : ''}`;
  el.setAttribute('role', 'menu');
  el.innerHTML = items.map((it, i) => (it === 'sep'
    ? '<div class="menu-sep" role="separator"></div>'
    : `<button role="menuitem" data-i="${i}">${it.icon ? icon(it.icon, 16) : '<span class="menu-gap"></span>'}<span>${esc(it.label)}</span>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`)).join('');
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${top}px`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const item = items[+b.dataset.i];
    close();
    item.run();
  });
  open = el;
  // Escape is caught at once and before anything else (the viewer must not close under the menu).
  window.addEventListener('keydown', onKey, true);
  // Outside clicks only after this click has finished.
  setTimeout(() => document.addEventListener('mousedown', onOutside, true));
  el.querySelector('button')?.focus();
}

let editors = null;

/** "Edit with…" menu for one photo or video. */
export async function showEditMenu(anchor, item, opts) {
  editors = editors || (await api.editors());
  const kind = item.kind === 'video' ? 'videos' : 'photos';
  const run = (id) => async () => {
    const r = await api.openWith(item.id, id);
    if (r) toast(`Couldn't open: ${r}`);
  };
  const list = editors.filter((e) => e[kind]).map((e) => ({ label: e.name, icon: 'pencil', run: run(e.id) }));
  showMenu(anchor, [
    ...list,
    ...(list.length ? ['sep'] : []),
    { label: 'Default app', icon: 'external', run: run('default') },
    { label: 'Choose another app…', icon: 'grid', run: run('choose') },
    'sep',
    { label: 'Compress…', icon: 'compress', run: () => import('./compress-ui.js').then((m) => m.openCompress([item])) },
  ], opts);
}

/** Copies one item and reports the result. */
export async function copyOne(item) {
  const ok = await api.copy(item.id);
  toast(ok ? (item.kind === 'photo' ? 'Picture copied — paste it anywhere' : 'Video file copied — paste it in a folder') : "Couldn't copy this file");
}

export async function printItems(ids) {
  toast('Preparing to print…');
  const r = await api.print(ids);
  if (!r.printed && r.reason && !/cancel/i.test(r.reason)) toast(r.reason === 'no photos' ? 'Only photos can be printed' : `Printing failed: ${r.reason}`);
}
