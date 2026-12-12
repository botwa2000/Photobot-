// People, Places, Tags, Folders and Settings pages.
import { icon } from './icons.js';
import { api, esc, num, plural, thumbUrl, ask, confirmBox, toast } from './util.js';

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

const bg = (id, s = 320) => (id ? `style="background-image:url('${thumbUrl(id, s)}')"` : '');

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

export async function renderPeople(el, { onPick, goSettings }) {
  const [people, status] = await Promise.all([api.people(), api.aiStatus()]);
  const [groups, portraits] = status.enabled ? await Promise.all([api.aiGroups(), api.aiPersonFaces()]) : [[], {}];
  const portrait = (p) => {
    const f = portraits[p.name];
    if (f && f.itemId) return `<span class="face" style="${faceStyle(f.itemId, f.box)}"></span>`;
    return `<span class="face" ${bg(p.cover)}>${p.cover ? '' : icon('person', 40)}</span>`;
  };
  const progress = status.enabled && status.total && status.done < status.total
    ? `<span class="sub">${icon('sparkle', 14)} <span id="ai-people-progress">Looking for faces… ${num(status.done)} of ${num(status.total)} photos</span></span>`
    : `<span class="sub">${people.length ? plural(people.length, 'person', 'people') : ''}</span>`;
  el.innerHTML = `
    <div class="page-head"><h1>People</h1>${progress}</div>
    ${people.length ? `<div class="people-grid">${people.map((p) => `
      <div class="pcard" role="button" tabindex="0" data-name="${esc(p.name)}">
        ${portrait(p)}
        <b>${esc(p.name)}</b><span>${plural(p.n, 'item')}</span>
        <button class="edit" data-rename="${esc(p.name)}" aria-label="Rename ${esc(p.name)}" title="Rename or merge">${icon('pencil', 16)}</button>
      </div>`).join('')}</div>` : ''}
    ${groups.length ? `
    <section class="info-card">
      <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap"><h2>Who is this?</h2>
        <span class="muted small">Photobot found the same face in several photos. Name them once and all those photos are tagged.</span></div>
      <div class="who-grid">${groups.map((g) => `
        <div class="who">
          <span class="face" style="${faceStyle(g.itemId, g.box)}"></span>
          <span class="muted small">${plural(g.n, 'photo')}</span>
          <button class="btn-outline btn-sm" data-group="${g.grp}">Add name</button>
        </div>`).join('')}</div>
    </section>` : ''}
    ${status.enabled ? '' : `
    <div class="info-card">
      <h2>${icon('sparkle', 18)} Recognise people automatically</h2>
      <p>Photobot can find faces in your photos and recognise the same person again, entirely on this PC. Name someone once and their other photos are tagged for you. It can also suggest tags like <i>dog</i>, <i>car</i> or <i>cake</i>.</p>
      <div><button class="btn-primary" data-enable-ai>Turn on face recognition</button></div>
    </div>`}
    <div class="info-card">
      <h2>${people.length ? 'Tag more people' : 'No people yet'}</h2>
      <p>People also come from name tags already saved in your photos (by Windows Photo Gallery, Lightroom, Picasa, digiKam and others) and from names you add yourself.</p>
      <p>To tag someone by hand: open a photo and type their name under <b>People</b>, or select several photos in the library and choose <b>Add person</b>.</p>
    </div>`;
  el.onclick = async (e) => {
    if (e.target.closest('[data-enable-ai]')) return goSettings();
    const g = e.target.closest('[data-group]');
    if (g) {
      const name = await ask({ title: 'Who is this?', label: 'Name', placeholder: 'e.g. Anna', suggestions: people.map((p) => p.name), ok: 'Save' });
      if (name) {
        await api.aiNameGroup(+g.dataset.group, name);
        toast(`Tagged ${name} — Photobot will now recognise them in other photos too`);
        renderPeople(el, { onPick, goSettings });
      }
      return;
    }
    const r = e.target.closest('[data-rename]');
    if (r) {
      e.stopPropagation();
      const from = r.dataset.rename;
      const to = await ask({ title: 'Rename person', label: 'Name (use an existing name to merge)', value: from, suggestions: people.map((p) => p.name) });
      if (to && to !== from) {
        await api.renamePerson(from, to);
        toast(`Renamed to ${to}`);
        renderPeople(el, { onPick, goSettings });
      }
      return;
    }
    const c = e.target.closest('[data-name]');
    if (c) onPick('person', c.dataset.name);
  };
  el.onkeydown = (e) => {
    const c = e.target.closest('[data-name]');
    if (c && e.key === 'Enter') onPick('person', c.dataset.name);
  };
}

export async function renderPlaces(el, { onPick }) {
  const rows = await api.places();
  const byCountry = new Map();
  for (const r of rows) {
    if (!byCountry.has(r.country)) byCountry.set(r.country, { n: 0, cities: [] });
    const c = byCountry.get(r.country);
    c.n += r.n;
    c.cities.push(r);
  }
  const countries = [...byCountry.entries()].sort((a, b) => b[1].n - a[1].n);
  const range = (r) => {
    const a = r.first.slice(0, 4);
    const b = r.last.slice(0, 4);
    return a === b ? a : `${a} – ${b}`;
  };
  el.innerHTML = `
    <div class="page-head"><h1>Places</h1><span class="sub">${rows.length ? `${plural(countries.length, 'country', 'countries')} · ${plural(rows.filter((r) => r.city).length, 'place')}` : ''}</span></div>
    ${countries.map(([country, c]) => `
      <section class="country">
        <h2><button class="link-btn" style="font-size:16px;color:inherit;padding:0" data-country="${esc(country)}">${esc(country)}</button><span>${plural(c.n, 'item')}</span></h2>
        <div class="place-grid">${c.cities.map((r) => `
          <button class="plcard" data-city="${esc(r.city || '')}" data-country="${esc(country)}">
            <span class="cv" ${bg(r.cover)}></span>
            <span class="t"><b>${esc(r.city || 'Other places')}</b><span>${plural(r.n, 'item')} · ${esc(range(r))}</span></span>
          </button>`).join('')}</div>
      </section>`).join('')}
    ${rows.length ? '' : `<div class="info-card"><h2>No places yet</h2>
      <p>Places come from the GPS location your phone or camera saves in each photo and video. Photos without a location won't appear here.</p></div>`}
    <p class="muted small">Place names from GeoNames (CC BY 4.0), looked up on this PC — nothing is sent online.</p>`;
  el.onclick = (e) => {
    const p = e.target.closest('[data-country]');
    if (!p) return;
    onPick('place', { city: p.dataset.city || null, country: p.dataset.country });
  };
  el.onkeydown = null;
}

export async function renderTags(el, { onPick }) {
  const tags = await api.tags();
  el.innerHTML = `
    <div class="page-head"><h1>Tags</h1><span class="sub">${tags.length ? plural(tags.length, 'tag') : ''}</span></div>
    ${tags.length ? `<div class="tag-cloud">${tags.map((t) => `<button class="chip" data-tag="${esc(t.name)}"><span>${esc(t.name)}</span><small>${num(t.n)}</small></button>`).join('')}</div>`
    : `<div class="info-card"><h2>No tags yet</h2><p>Keywords already saved in your photos are imported automatically. Add your own in the photo viewer, or select several photos and choose <b>Add tag</b>.</p></div>`}`;
  el.onclick = (e) => {
    const t = e.target.closest('[data-tag]');
    if (t) onPick('tag', t.dataset.tag);
  };
  el.onkeydown = null;
}

const TYPE_LABELS = {
  jpg: 'JPG', png: 'PNG', heic: 'HEIC / AVIF', webp: 'WEBP', gif: 'GIF', bmp: 'BMP', tiff: 'TIFF', raw: 'RAW (DNG, CR2, NEF, ARW…)',
  mp4: 'MP4', mov: 'MOV', othervideo: 'Other video (AVI, MKV, WMV…)',
};

export async function renderFolders(el, { refreshNav }) {
  const [folders, s] = await Promise.all([api.folders(), api.getSettings()]);
  const statusLabel = (f) => {
    if (f.progress && f.progress.phase !== 'done') return f.progress.phase === 'queued' ? 'Waiting' : 'Scanning';
    return { ready: 'Watching', new: 'New', scanning: 'Scanning', offline: 'Not connected' }[f.status] || f.status;
  };
  const statusClass = (f) => (f.progress && f.progress.phase !== 'done' ? 'scanning' : f.status);
  const detail = (f) => {
    const p = f.progress;
    if (p && p.phase === 'counting') return `<div class="bar indeterminate"><div class="bar-fill"></div></div><span class="muted small">Looking for photos… ${num(p.total)} found</span>`;
    if (p && p.phase === 'reading') {
      const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
      return `<div class="bar"><div class="bar-fill" style="width:${pct}%"></div></div><span class="muted small">Reading ${num(p.done)} of ${num(p.total)} · ${pct}%</span>`;
    }
    if (p && p.phase === 'queued') return '<span class="muted small">Waiting for another folder to finish…</span>';
    if (f.status === 'offline') return `<span class="muted small">${plural(f.itemCount, 'item')} · drive or folder not available right now</span>`;
    return `<span class="muted small">${plural(f.itemCount, 'item')}${f.lastScan ? ` · last checked ${new Date(f.lastScan).toLocaleString()}` : ''}</span>`;
  };
  el.innerHTML = `
    <div class="page-head" style="align-items:flex-start">
      <div style="display:flex;flex-direction:column;gap:4px"><h1>Folders</h1>
        <span class="muted">Photobot scans these folders and all their subfolders. Your files are never moved or changed.</span></div>
      <button class="btn-primary" style="margin-left:auto;height:42px" data-add>${icon('plus')}Add folder</button>
    </div>
    <div class="folder-list">
      ${folders.map((f) => `
        <div class="frow" data-id="${f.id}">
          <span class="fi">${icon('folder', 22)}</span>
          <div class="fb"><b>${esc(f.path)}</b>${detail(f)}</div>
          <span class="status ${statusClass(f)}">${esc(statusLabel(f))}</span>
          <button class="btn-outline btn-sm" data-rescan="${f.id}">${icon('refresh', 14)}Rescan</button>
          <button class="btn-outline btn-sm icon-btn" data-remove="${f.id}" aria-label="Remove folder" title="Remove from Photobot">${icon('x', 16)}</button>
        </div>`).join('')}
      <button class="dropzone" data-add>${icon('plus')}Drop a folder here, or click to choose one</button>
    </div>
    <div class="cards2">
      <div class="info-card">
        <h2>What to include</h2>
        <div class="chips">${Object.entries(TYPE_LABELS).map(([k, label]) => `<button class="chip" aria-pressed="${s.types[k] !== false}" data-type="${k}"><span>${label}</span></button>`).join('')}</div>
        <p class="small">Changes apply on the next scan. Hidden and system folders are always skipped.</p>
      </div>
      <div class="info-card" style="gap:2px">
        <h2 style="margin-bottom:6px">Scanning</h2>
        <div class="switch-row"><span class="t"><b>Watch for new files</b><span>New, changed and deleted photos are picked up automatically</span></span>
          <button class="switch" role="switch" aria-checked="${s.watch}" aria-label="Watch for new files" data-opt="watch"></button></div>
        <div class="switch-row"><span class="t"><b>Skip tiny images</b><span>Ignores icons and thumbnails smaller than 20 KB</span></span>
          <button class="switch" role="switch" aria-checked="${s.skipSmall}" aria-label="Skip tiny images" data-opt="skipSmall"></button></div>
      </div>
    </div>
    <div class="note">${icon('shield')}<span><b>Private by design.</b> The photo index, tags, people and thumbnails stay on this PC. Nothing is uploaded.</span></div>`;

  el.onclick = async (e) => {
    const t = e.target;
    if (t.closest('[data-add]')) {
      const added = await api.addFolders();
      if (added.length) toast(`Added ${plural(added.length, 'folder')} — scanning…`);
      refreshNav();
      return renderFolders(el, { refreshNav });
    }
    const rs = t.closest('[data-rescan]');
    if (rs) {
      await api.rescan(+rs.dataset.rescan);
      return renderFolders(el, { refreshNav });
    }
    const rm = t.closest('[data-remove]');
    if (rm) {
      const f = folders.find((x) => x.id === +rm.dataset.remove);
      const ok = await confirmBox({
        title: 'Remove folder?', ok: 'Remove', danger: true,
        message: `${f.path} and its ${num(f.itemCount)} items will be removed from Photobot. The files on your disk are not touched.`,
      });
      if (!ok) return;
      await api.removeFolder(f.id);
      refreshNav();
      return renderFolders(el, { refreshNav });
    }
    const ty = t.closest('[data-type]');
    if (ty) {
      const on = ty.getAttribute('aria-pressed') !== 'true';
      ty.setAttribute('aria-pressed', on);
      await api.setSettings({ types: { [ty.dataset.type]: on } });
      return;
    }
    const op = t.closest('[data-opt]');
    if (op) {
      const on = op.getAttribute('aria-checked') !== 'true';
      op.setAttribute('aria-checked', on);
      await api.setSettings({ [op.dataset.opt]: on });
    }
  };
  el.onkeydown = null;
}

function installHtml(r) {
  if (!r) return '<p class="small">Not checked yet.</p>';
  const when = new Date(r.checkedAt).toLocaleString();
  const head = r.ok
    ? `<p class="ok-line">${icon('check', 16)} Clean — version ${esc(r.version)}${r.previousVersion && r.previousVersion !== r.version ? ` (updated from ${esc(r.previousVersion)})` : ''}</p>`
    : `<p class="bad-line">${icon('x', 16)} Problems found — version ${esc(r.version)}</p>`;
  const p = r.program;
  const prog = p.status === 'skipped'
    ? `Program files: not checked (${esc(p.reason)}).`
    : p.status === 'ok' ? `Program files: all ${num(p.files)} files match the build.`
      : `Program files: ${esc(p.reason || '')}${p.missing.length ? ` ${p.missing.length} missing (${esc(p.missing.slice(0, 3).join(', '))}…)` : ''}${p.changed.length ? ` ${p.changed.length} modified (${esc(p.changed.slice(0, 3).join(', '))}…)` : ''}${p.extra.length ? ` ${p.extra.length} left over from an old version (${esc(p.extra.slice(0, 3).join(', '))}…)` : ''}. Reinstall Photobot to repair it — your library is kept.`;
  const data = r.data.status === 'ok' ? 'Your library data: healthy.' : `Your library data: ${esc(r.data.problems.join('; '))}`;
  return `${head}<p class="small">${prog}<br>${data}<br>Last checked ${esc(when)}.</p>`;
}

export function aiText(ai) {
  if (!ai.enabled) return 'Off.';
  if (ai.error) return `Paused because of an error: ${ai.error}`;
  if (ai.total && ai.done < ai.total) return `Analysing photos in the background: ${num(ai.done)} of ${num(ai.total)} done.`;
  return `Up to date — ${num(ai.done)} photos analysed.`;
}

/** Opens the diagnostics window (also Ctrl+Shift+D anywhere) and copies the report. */
export async function openDiagnostics(ready) {
  const dlg = document.getElementById('diag');
  const ta = document.getElementById('diag-text');
  const note = document.getElementById('diag-note');
  // Screen state is captured before this window opens, so it shows what you were looking at.
  const ui = typeof window.__photobotUiState === 'function' ? window.__photobotUiState() : '';
  const show = (r) => {
    ta.value = r.text;
    const saved = r.file ? ` It is also saved on your Desktop as "Photobot diagnostics.txt".` : '';
    note.textContent = (r.copied ? 'Copied to the clipboard — paste it into your message.'
      : "Couldn't copy automatically: click in the box, press Ctrl+A, then Ctrl+C.") + saved;
    ta.focus();
    ta.select();
  };
  const load = async () => show(await api.diagnostics(ui));
  document.getElementById('diag-close').onclick = () => dlg.close();
  document.getElementById('diag-copy').onclick = load;
  if (!dlg.open) dlg.showModal();
  if (ready && typeof ready.text === 'string') return show(ready);
  ta.value = 'Collecting…';
  await load();
}

export async function renderSettings(el) {
  const [s, info, stats, ai, check] = await Promise.all([api.getSettings(), api.info(), api.stats(), api.aiStatus(), api.installLast()]);
  const themes = [['system', 'Same as Windows'], ['light', 'Light'], ['dark', 'Dark']];
  el.innerHTML = `
    <div class="page-head"><h1>Settings</h1></div>
    <div class="cards2">
      <div class="info-card"><h2>Appearance</h2>
        <div class="chips">${themes.map(([k, l]) => `<button class="chip" aria-pressed="${s.theme === k}" data-set-theme="${k}"><span>${l}</span></button>`).join('')}</div></div>
      <div class="info-card"><h2>Library</h2>
        <p>${num(stats.photos)} photos · ${num(stats.videos)} videos · ${num(stats.favorites)} favorites</p>
        <p class="small" style="word-break:break-all">Index and thumbnails are stored in ${esc(info.dataDir)}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn-outline btn-sm" data-open-data>${icon('folder', 14)}Open data folder</button>
          <button class="btn-outline btn-sm" data-clear-cache>${icon('trash', 14)}Clear thumbnail cache</button></div>
        <p class="small">Thumbnails of photos you delete or remove from Photobot are erased automatically.</p></div>
      <div class="info-card"><h2>${icon('sparkle', 18)} Face recognition &amp; smart tags</h2>
        <div class="switch-row"><span class="t"><b>Recognise people and suggest tags</b><span>Runs entirely on this PC — nothing is uploaded</span></span>
          <button class="switch" role="switch" aria-checked="${!!s.smart}" aria-label="Recognise people and suggest tags" data-smart></button></div>
        <p class="small" id="ai-status">${esc(aiText(ai))}</p>
        <div class="bar" ${ai.enabled && ai.total && ai.done < ai.total ? '' : 'hidden'}><div class="bar-fill" id="ai-bar" style="width:${ai.total ? Math.floor((ai.done / ai.total) * 100) : 0}%"></div></div>
        <div><button class="btn-primary btn-sm" id="ai-retry" data-ai-retry ${ai.enabled && ai.error ? '' : 'hidden'}>Try again</button></div>
        <p class="small">Face prints are biometric data. Photobot keeps them only in its own index on this PC and never writes them into your photos.</p>
        <div><button class="btn-outline btn-sm" data-ai-delete>${icon('trash', 14)}Delete face data</button></div></div>
      <div class="info-card"><h2>Installation</h2>${installHtml(check)}
        <div><button class="btn-outline btn-sm" data-install-check>${icon('shield', 14)}Check now</button></div></div>
      <div class="info-card"><h2>About Photobot</h2>
        <p>Version ${esc(info.version)}</p>
        <p class="small">Keyboard: ← → next/previous · F favorite · R rotate · I info · S slideshow · Del delete · Ctrl+K search · Ctrl+A select all · Esc close</p>
        <p class="small">Place names: GeoNames, licensed CC BY 4.0.</p>
        <div><button class="btn-outline btn-sm" data-diagnostics>${icon('copy', 14)}Copy diagnostics</button></div>
        <p class="small">Copies version, Windows and graphics details, the app's screen state, freezes and the recent error log (no photos, names or file contents) for troubleshooting, and saves it on your Desktop. Shortcut: Ctrl+Shift+D — it works even if the window stops responding.</p></div>
    </div>`;
  el.onclick = async (e) => {
    // Only controls on this page count. <html> carries data-theme when Light or Dark is
    // chosen, so an unscoped closest() would match it for every click (the 0.3-0.4.2 bug
    // where the switch and Copy diagnostics did nothing).
    const hit = (sel) => { const t = e.target.closest(sel); return t && el.contains(t) ? t : null; };
    const th = hit('[data-set-theme]');
    if (th) {
      await api.setSettings({ theme: th.dataset.setTheme });
      applyTheme(th.dataset.setTheme);
      return renderSettings(el);
    }
    if (hit('[data-open-data]')) api.openDataDir();
    // The whole row works, not just the small switch (as in Windows Settings).
    const sm = hit('[data-smart]') || (hit('.switch-row') && el.querySelector('[data-smart]'));
    if (sm && !sm.disabled) {
      const on = sm.getAttribute('aria-checked') !== 'true';
      // Flip at once so the click is visibly taken, then confirm with the app.
      sm.setAttribute('aria-checked', on);
      sm.disabled = true;
      const st = el.querySelector('#ai-status');
      if (st) st.textContent = on ? 'Turning on…' : 'Turning off…';
      try {
        const res = await Promise.race([
          api.setSettings({ smart: on }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Photobot's background process didn't answer within 15 seconds")), 15000)),
        ]);
        if (!!res.smart !== on) throw new Error('the setting was not saved');
        toast(on ? 'Face recognition is on — photos are analysed in the background' : 'Face recognition paused');
        return renderSettings(el);
      } catch (err) {
        sm.setAttribute('aria-checked', !on);
        sm.disabled = false;
        if (st) st.textContent = `Couldn't switch ${on ? 'on' : 'off'}: ${err.message}. Use "Copy diagnostics" below and send it to support.`;
        api.log(`switch failed: ${err.stack || err.message}`).catch(() => {});
        return;
      }
    }
    const ic = hit('[data-install-check]');
    if (ic) {
      ic.disabled = true;
      ic.textContent = 'Checking…';
      const r = await api.installCheck();
      toast(r && r.ok ? 'Installation check passed ✓' : 'The installation check found problems');
      return renderSettings(el);
    }
    if (hit('[data-diagnostics]')) {
      openDiagnostics();
      return;
    }
    if (hit('[data-ai-retry]')) {
      await api.aiRetry();
      toast('Trying again…');
      return renderSettings(el);
    }
    if (hit('[data-ai-delete]')) {
      const ok = await confirmBox({ title: 'Delete face data?', ok: 'Delete', danger: true,
        message: 'All detected faces, face prints and automatic tags are removed, and so are people tagged only by face recognition. Names you typed yourself or that are saved in your photos stay.' });
      if (!ok) return;
      await api.setSettings({ smart: false });
      await api.aiDeleteAll();
      toast('Face data deleted');
      return renderSettings(el);
    }
    if (hit('[data-clear-cache]')) {
      await api.clearCache();
      toast('Thumbnail cache cleared');
    }
  };
  el.onkeydown = null;
}
