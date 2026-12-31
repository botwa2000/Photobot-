// The People page: who is who. Overview (questions, people, unnamed faces) and the
// "review faces" page of one person or group. Everything here can be undone.
import { icon } from './icons.js';
import { showMenu } from './menu.js';
import { api, $, esc, num, plural, thumbUrl, formatShort, ask, toast, morePeople } from './util.js';

/** CSS for a face crop: shows only the face box of a photo's thumbnail. */
export function faceStyle(itemId, box) {
  const [x, y, w, h] = box;
  // Widen the box a little so the crop shows the whole head.
  const pad = 0.35;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const W = Math.min(1, w * (1 + pad));
  const H = Math.min(1, h * (1 + pad));
  const X = Math.min(Math.max(0, cx - W / 2), 1 - W);
  const Y = Math.min(Math.max(0, cy - H / 2), 1 - H);
  const pos = (v, size) => (size >= 1 ? 0 : (v / (1 - size)) * 100);
  return `background-image:url('${thumbUrl(itemId, 640)}');background-size:${100 / W}% ${100 / H}%;background-position:${pos(X, W)}% ${pos(Y, H)}%`;
}

const faceSpan = (f) => `<span class="face" style="${faceStyle(f.itemId, f.box)}"></span>`;

const ui = {
  view: null, // {kind, id} while reviewing one person/group, else null
  sel: new Set(), // overview: 'person:7', 'group:12'; review: face ids
  sort: 'unsure',
  hidden: false, // showing hidden faces
  skipped: new Set(), // "Not sure" answers, for this session
};
const PAGE = 120; // faces added at a time while scrolling

/** The page must not be redrawn under the user's hands. */
export const peopleBusy = () => ui.sel.size > 0 || !!ui.view;

/** Opens the overview (also when the menu entry is clicked while reviewing). */
export function resetPeople() {
  ui.view = null;
  ui.sel.clear();
  ui.hidden = false;
}

let ctx = null; // {el, onPick, goSettings, openPhoto}

export async function renderPeople(el, options) {
  ctx = { el, ...options };
  if (ui.view) await renderReview();
  else await renderOverview();
}

function redraw() {
  return renderPeople(ctx.el, ctx);
}

/** After a change: redraw, and offer to take it back. */
async function done(result, message) {
  ui.sel.clear();
  await redraw();
  if (!result?.undo) {
    toast(message);
    return;
  }
  toast(message, {
    action: 'Undo',
    run: async () => {
      const ok = await api.aiUndo(result.undo);
      ui.sel.clear();
      await redraw();
      toast(ok ? 'Undone' : 'This can no longer be undone');
    },
  });
}

const foundMore = (r) => (r.found ? ` Found in ${plural(r.found, 'more photo')} too.` : '');

// ---------------- overview ----------------
async function renderOverview() {
  const { el } = ctx;
  const [people, status] = await Promise.all([api.aiPeople(), api.aiStatus()]);
  const [groups, questions, nHidden] = status.enabled
    ? await Promise.all([api.aiGroups(ui.hidden), ui.hidden ? [] : api.aiSuggestions(), api.aiHiddenCount()])
    : [[], [], 0];
  const names = people.map((p) => p.name);
  const keys = new Map([...people.map((p) => [`person:${p.id}`, p]), ...groups.map((g) => [`group:${g.grp}`, g])]);
  for (const k of ui.sel) if (!keys.has(k)) ui.sel.delete(k);

  const open = questions.filter((q) => !ui.skipped.has(questionKey(q)));
  const portrait = (p) => (p.portrait ? faceSpan(p.portrait)
    : `<span class="face" ${p.cover ? `style="background-image:url('${thumbUrl(p.cover)}')"` : ''}>${p.cover ? '' : icon('person', 40)}</span>`);
  const card = (key, cls, label, inner) => `
    <div class="${cls}" role="button" tabindex="0" data-key="${key}" aria-label="${esc(label)}">
      <button class="pick" data-pick="${key}" aria-pressed="false" aria-label="Select ${esc(label)}" title="Select">${icon('check', 14)}</button>
      <button class="edit" data-more="${key}" aria-label="More for ${esc(label)}" title="More">${icon('more', 18)}</button>
      ${inner}
    </div>`;
  const busy = status.enabled && status.total && status.done < status.total;

  el.innerHTML = `
    <div class="page-head"><h1>People</h1>
      <span class="sub">${busy ? `${icon('sparkle', 14)} <span id="ai-people-progress">Looking for faces… ${num(status.done)} of ${num(status.total)} photos</span>` : people.length ? plural(people.length, 'person', 'people') : ''}</span></div>
    ${open.length ? questionCard(open[0], open.length) : ''}
    ${people.length ? `<div class="people-grid">${people.map((p) => card(`person:${p.id}`, 'pcard', p.name, `${portrait(p)}<b>${esc(p.name)}</b><span>${plural(p.n, 'item')}</span>`)).join('')}</div>` : ''}
    ${people.length + groups.length > 1 && !ui.hidden ? '<p class="muted small" style="margin:0">Same person twice? Tick both and choose <b>Merge</b>.</p>' : ''}
    ${groups.length || ui.hidden ? `
    <section class="info-card">
      <div class="row-head"><h2>${ui.hidden ? 'Hidden faces' : 'Who is this?'}</h2>
        <span class="muted small">${ui.hidden ? 'These are not shown under “Who is this?”.' : 'The same face in several photos. Name them once and all those photos are tagged. Click a face to see them all.'}</span></div>
      <div class="who-grid">${groups.map((g) => card(`group:${g.grp}`, 'who', `unnamed person in ${plural(g.n, 'photo')}`, `${faceSpan(g)}
          <span class="muted small">${plural(g.n, 'photo')}</span>
          ${ui.hidden ? `<button class="btn-outline btn-sm" data-show="${g.grp}">Show again</button>` : `<button class="btn-outline btn-sm" data-group="${g.grp}">Add name</button>`}`)).join('') || '<span class="muted">Nothing here.</span>'}</div>
    </section>` : ''}
    ${nHidden || ui.hidden ? `<button class="btn-ghost btn-sm muted" style="align-self:flex-start" data-toggle-hidden>${ui.hidden ? 'Back to “Who is this?”' : `Show ${plural(nHidden, 'hidden face')}`}</button>` : ''}
    ${status.enabled ? '' : `
    <div class="info-card">
      <h2>${icon('sparkle', 18)} Recognise people automatically</h2>
      <p>BoniGallery can find faces in your photos and recognise the same person again, entirely on this PC. Name someone once and their other photos are tagged for you. It can also suggest tags like <i>dog</i>, <i>car</i> or <i>cake</i>.</p>
      <div><button class="btn-primary" data-enable-ai>Turn on face recognition</button></div>
    </div>`}
    <div class="info-card">
      <h2>${people.length ? 'Tag more people' : 'No people yet'}</h2>
      <p>People also come from name tags already saved in your photos (by Windows Photo Gallery, Lightroom, Picasa, digiKam and others) and from names you add yourself.</p>
      <p>To tag someone by hand: open a photo and type their name under <b>People</b>, or select several photos in the library and choose <b>Add person</b>.</p>
    </div>
    <div class="selbar stick" hidden><strong></strong>
      <button class="btn-ghost" data-merge>${icon('people', 16)}Merge</button>
      <button class="btn-ghost" data-hide>${icon('eyeOff', 16)}${ui.hidden ? 'Show again' : "Don't show"}</button>
      <button class="btn-ghost" data-clear aria-label="Clear selection" title="Clear selection">${icon('x', 16)}</button></div>`;

  const part = (key) => {
    const [kind, id] = key.split(':');
    return { kind, id: +id };
  };
  const drawSelection = () => {
    el.classList.toggle('picking', ui.sel.size > 0);
    for (const b of el.querySelectorAll('[data-pick]')) {
      const on = ui.sel.has(b.dataset.pick);
      b.setAttribute('aria-pressed', on);
      b.parentElement.classList.toggle('sel', on);
    }
    const bar = $('.selbar', el);
    bar.hidden = !ui.sel.size;
    $('strong', bar).textContent = ui.sel.size === 1 ? 'Now tick the same person’s other faces' : `${num(ui.sel.size)} selected`;
    $('[data-merge]', bar).disabled = ui.sel.size < 2;
    $('[data-hide]', bar).hidden = ![...ui.sel].every((k) => k.startsWith('group:'));
  };
  const toggle = (key) => {
    if (!ui.sel.delete(key)) ui.sel.add(key);
    drawSelection();
  };
  const review = (key) => {
    ui.view = part(key);
    ui.sel.clear();
    el.scrollTop = 0;
    return redraw();
  };
  const nameGroup = async (grp) => {
    const name = await ask({ title: 'Who is this?', label: 'Name', placeholder: 'e.g. Anna', suggestions: names, ok: 'Save' });
    if (!name) return;
    const r = await api.aiNameGroup(grp, name);
    if (r.limit) return morePeople();
    await done(r, `Tagged ${name} in ${plural(r.photos, 'photo')}.${foundMore(r)}`);
  };
  const rename = async (p) => {
    const to = await ask({ title: 'Rename person', label: 'Name (an existing name merges the two)', value: p.name, suggestions: names });
    if (!to || to === p.name) return;
    const r = await api.renamePerson(p.name, to);
    const merged = names.some((n) => n !== p.name && n.toLowerCase() === to.toLowerCase());
    await done(r, merged ? `${p.name} and ${to} are now one person.` : `Renamed to ${to}.`);
  };
  const hide = async (ids, hidden) => done(await api.aiHideGroups(ids, hidden), hidden ? 'Not shown any more.' : 'Shown under “Who is this?” again.');

  el.onclick = async (e) => {
    const hit = (sel) => e.target.closest(sel);
    if (hit('[data-enable-ai]')) return ctx.goSettings();
    if (hit('[data-toggle-hidden]')) {
      ui.hidden = !ui.hidden;
      ui.sel.clear();
      return redraw();
    }
    const q = hit('[data-answer]');
    if (q) return answer(open[0], q.dataset.answer, names);
    if (hit('[data-merge]')) return mergeParts([...ui.sel].map(part), [...ui.sel].map((k) => keys.get(k)).filter((p) => p.name), names);
    if (hit('[data-hide]')) return hide([...ui.sel].map((k) => part(k).id), !ui.hidden);
    if (hit('[data-clear]')) {
      ui.sel.clear();
      return drawSelection();
    }
    const b = hit('[data-pick]');
    if (b) return toggle(b.dataset.pick);
    const g = hit('[data-group]');
    if (g && !ui.sel.size) return nameGroup(+g.dataset.group);
    const s = hit('[data-show]');
    if (s && !ui.sel.size) return hide([+s.dataset.show], false);
    const m = hit('[data-more]');
    if (m) {
      const key = m.dataset.more;
      const p = keys.get(key);
      const merge = { icon: 'people', label: 'Merge with…', run: () => !ui.sel.has(key) && toggle(key) };
      return showMenu(m, p.name
        ? [
          { icon: 'photos', label: 'Show photos', run: () => ctx.onPick('person', p.name) },
          ...(p.faces ? [{ icon: 'face', label: 'Review faces', run: () => review(key) }] : []),
          'sep',
          { icon: 'pencil', label: 'Rename', run: () => rename(p) },
          merge,
        ]
        : [
          { icon: 'face', label: 'Review faces', run: () => review(key) },
          { icon: 'pencil', label: 'Add name', run: () => nameGroup(p.grp) },
          merge,
          'sep',
          { icon: 'eyeOff', label: ui.hidden ? 'Show again' : "Don't show", run: () => hide([p.grp], !ui.hidden) },
        ]);
    }
    const c = hit('[data-key]');
    if (!c) return undefined;
    // While choosing people to merge, the whole card is the tick box.
    if (ui.sel.size) return toggle(c.dataset.key);
    const p = keys.get(c.dataset.key);
    return p.name ? ctx.onPick('person', p.name) : review(c.dataset.key);
  };
  el.onkeydown = (e) => {
    if (e.key === 'Escape' && ui.sel.size) {
      ui.sel.clear();
      drawSelection();
    } else if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-key]')) {
      e.preventDefault();
      e.target.click();
    }
  };
  drawSelection();
}

/** Makes the parts one person; asks for a name only if it isn't clear. `named`: those with a name. */
async function mergeParts(parts, named, names) {
  let name = named.length === 1 ? named[0].name : null;
  if (named.length > 1) {
    const most = [...named].sort((a, b) => b.n - a.n)[0].name;
    const title = `Merge ${named.slice(0, 3).map((p) => p.name).join(', ')}${named.length > 3 ? '…' : ''}`;
    name = await ask({ title, label: 'Which name should the person keep?', value: most, suggestions: named.map((p) => p.name), ok: 'Merge' });
    if (!name) return;
  } else if (!named.length) {
    name = await ask({ title: 'Same person', label: 'Name (you can also leave it empty for now)', placeholder: 'e.g. Anna', suggestions: names, ok: 'Merge', optional: true });
    if (name === null) return;
  }
  const r = await api.aiMerge(parts, name || null);
  if (r.limit) return morePeople();
  await done(r, `Merged${name ? ` into ${name}` : ''}: ${plural(r.photos, 'photo')}.${foundMore(r)}`);
}

// ---------------- "Same person?" ----------------
const questionKey = (q) => [q.a, q.b].map((c) => c.faces[0]?.face).sort().join('/');

function questionCard(q, count) {
  const side = (c) => `
    <button class="q-side" data-answer="see-${c === q.a ? 'a' : 'b'}" title="See all faces">
      <span class="q-faces">${c.faces.map(faceSpan).join('')}</span>
      <span><b>${c.name ? esc(c.name) : 'No name yet'}</b> <span class="muted small">${plural(c.n, 'photo')}</span></span></button>`;
  return `<section class="info-card q-card" aria-label="Same person?">
    <div class="row-head"><h2>Same person?</h2><span class="muted small">${count > 1 ? `${num(count)} questions` : 'Last question'}</span></div>
    <div class="q-row">${side(q.a)}${side(q.b)}</div>
    <div class="q-row q-actions">
      <button class="btn-primary" data-answer="same">${icon('check', 16)}Same person</button>
      <button class="btn-outline" data-answer="different">${icon('x', 16)}Different people</button>
      <button class="btn-ghost" data-answer="skip">Not sure</button></div>
  </section>`;
}

async function answer(q, what, names) {
  const ref = (c) => ({ kind: c.kind, id: c.id });
  if (what === 'same') return mergeParts([ref(q.a), ref(q.b)], [q.a, q.b].filter((c) => c.name), names);
  if (what === 'different') return done(await api.aiKeepApart(ref(q.a), ref(q.b)), 'Different people. BoniGallery will remember.');
  if (what === 'skip') ui.skipped.add(questionKey(q));
  else ui.view = ref(what === 'see-a' ? q.a : q.b);
  ui.sel.clear();
  return redraw();
}

// ---------------- review the faces of one person or group ----------------
const SORTS = {
  unsure: ['Least certain first', (a, b) => a.sure - b.sure],
  sure: ['Most certain first', (a, b) => b.sure - a.sure],
  newest: ['Newest first', (a, b) => (a.taken < b.taken ? 1 : a.taken > b.taken ? -1 : 0)],
  oldest: ['Oldest first', (a, b) => (a.taken < b.taken ? -1 : a.taken > b.taken ? 1 : 0)],
};

async function renderReview() {
  const { el } = ctx;
  const [c, people] = await Promise.all([api.aiCluster(ui.view), api.aiPeople()]);
  if (!c) {
    ui.view = null; // all its faces went somewhere else
    ui.sel.clear();
    return renderOverview();
  }
  const ref = { kind: c.kind, id: c.id };
  const names = people.map((p) => p.name);
  const faces = c.faces.sort(SORTS[ui.sort][1]);
  const ids = new Set(faces.map((f) => f.face));
  for (const id of ui.sel) if (!ids.has(id)) ui.sel.delete(id);
  const many = faces.length > 8;

  el.innerHTML = `
    <div class="page-head">
      <button class="btn-outline" data-back>${icon('back', 16)}People</button>
      <h1>${esc(c.name || 'Who is this?')}</h1><span class="muted">${plural(c.photos, 'photo')}</span>
      <span style="flex:1"></span>
      ${c.name ? `<button class="btn-outline" data-photos>${icon('photos', 16)}Show photos</button>` : `<button class="btn-primary" data-name-all>${icon('pencil', 16)}Add name</button>`}
      <label class="field sort"><select data-sort aria-label="Sort faces">${Object.entries(SORTS).map(([k, [label]]) => `<option value="${k}"${k === ui.sort ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    </div>
    <p class="muted small" style="margin:0">Somebody else in here? Click their faces, then say who it is.${many ? ' <b>Select similar</b> finds the rest of them for you.' : ''}</p>
    <div class="face-grid"></div><div class="more-faces"></div>
    <div class="selbar stick" hidden><strong></strong>
      ${many ? `<button class="btn-ghost" data-similar>${icon('sparkle', 16)}Select similar</button>` : ''}
      <button class="btn-ghost" data-move>${icon('person', 16)}${c.name ? 'Move to…' : 'Name these…'}</button>
      <button class="btn-ghost" data-out>${icon('x', 16)}${c.name ? `Not ${esc(c.name)}` : 'Different person'}</button>
      <button class="btn-ghost" data-clear>Clear</button></div>`;
  el.classList.remove('picking');

  const list = $('.face-grid', el);
  let shown = 0;
  const addMore = () => {
    list.insertAdjacentHTML('beforeend', faces.slice(shown, shown + PAGE).map((f, i) => `
      <div class="fcell"><button class="fpick" data-face="${f.face}" data-i="${shown + i}" aria-pressed="${ui.sel.has(f.face)}" aria-label="Face ${shown + i + 1}" title="${f.taken ? esc(formatShort(f.taken)) : ''}">${faceSpan(f)}<span class="tick">${icon('check', 14)}</span></button>
        <button class="fopen" data-open="${f.itemId}" aria-label="Open the photo" title="Open the photo">${icon('zoomIn', 14)}</button></div>`).join(''));
    shown = Math.min(faces.length, shown + PAGE);
  };
  addMore();
  const end = $('.more-faces', el);
  const seen = new IntersectionObserver((entries) => {
    if (!end.isConnected || shown >= faces.length) seen.disconnect();
    else if (entries.some((x) => x.isIntersecting)) {
      addMore();
      seen.unobserve(end); // look again: the end may still be in view
      seen.observe(end);
    }
  }, { root: el, rootMargin: '600px' });
  seen.observe(end);

  const drawSelection = () => {
    for (const b of list.querySelectorAll('[data-face]')) b.setAttribute('aria-pressed', ui.sel.has(+b.dataset.face));
    const bar = $('.selbar', el);
    bar.hidden = !ui.sel.size;
    $('strong', bar).textContent = `${num(ui.sel.size)} selected`;
  };
  let lastClicked = -1;
  const back = () => {
    ui.view = null;
    ui.sel.clear();
    el.scrollTop = 0;
    return redraw();
  };

  el.onclick = async (e) => {
    const hit = (sel) => e.target.closest(sel);
    if (hit('[data-back]')) return back();
    if (hit('[data-photos]')) return ctx.onPick('person', c.name);
    if (hit('[data-name-all]')) {
      const name = await ask({ title: 'Who is this?', label: 'Name', placeholder: 'e.g. Anna', suggestions: names, ok: 'Save' });
      if (!name) return undefined;
      const r = await api.aiNameGroup(c.id, name);
      if (r.limit) return morePeople();
      ui.view = null;
      return done(r, `Tagged ${name} in ${plural(r.photos, 'photo')}.${foundMore(r)}`);
    }
    const o = hit('[data-open]');
    if (o) return ctx.openPhoto(+o.dataset.open);
    const f = hit('[data-face]');
    if (f) {
      const i = +f.dataset.i;
      if (e.shiftKey && lastClicked >= 0) {
        for (let k = Math.min(i, lastClicked); k <= Math.max(i, lastClicked); k++) ui.sel.add(faces[k].face);
      } else if (!ui.sel.delete(faces[i].face)) ui.sel.add(faces[i].face);
      lastClicked = i;
      return drawSelection();
    }
    if (hit('[data-clear]')) {
      ui.sel.clear();
      return drawSelection();
    }
    const picked = [...ui.sel];
    if (hit('[data-similar]')) {
      const more = (await api.aiSimilar(ref, picked)).filter((id) => ids.has(id));
      for (const id of more) ui.sel.add(id);
      // Bring them to the top so they can be looked through.
      faces.sort((a, b) => ui.sel.has(b.face) - ui.sel.has(a.face));
      list.innerHTML = '';
      shown = 0;
      lastClicked = -1;
      el.scrollTop = 0;
      addMore();
      seen.observe(end);
      drawSelection();
      return toast(more.length ? `${plural(more.length, 'similar face')} added at the top. Look through them before you go on.` : 'No similar faces found');
    }
    if (hit('[data-move]')) {
      const name = await ask({ title: 'Who is this?', label: `Name for ${plural(picked.length, 'face')}`, placeholder: 'e.g. Anna', suggestions: names.filter((n) => n !== c.name), ok: 'Save' });
      if (!name) return undefined;
      const r = await api.aiMoveFaces(picked, name);
      if (r.limit) return morePeople();
      return done(r, `${plural(picked.length, 'face')} moved to ${name}.${foundMore(r)}`);
    }
    if (hit('[data-out]')) {
      const r = c.kind === 'person' ? await api.aiRejectFaces(picked) : await api.aiSplitGroup(c.id, picked);
      return done(r, `${plural(picked.length, 'face')} taken out. BoniGallery will remember.`);
    }
    return undefined;
  };
  $('[data-sort]', el).onchange = (e) => {
    ui.sort = e.target.value;
    redraw();
  };
  el.onkeydown = (e) => {
    if (e.key !== 'Escape') return;
    if (ui.sel.size) {
      ui.sel.clear();
      drawSelection();
    } else back();
  };
  drawSelection();
  return undefined;
}
