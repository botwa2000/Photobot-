// Places, Tags, Folders and Settings pages.
import { icon } from './icons.js';
import { api, esc, num, plural, thumbUrl, ask, confirmBox, toast, plus, loadPlus } from './util.js';
import { introduce } from './slides.js';

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

const bg = (id, s = 320) => (id ? `style="background-image:url('${thumbUrl(id, s)}')"` : '');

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
        <span class="muted">BoniGallery scans these folders and all their subfolders. Your files are never moved or changed.</span></div>
      <button class="btn-primary" style="margin-left:auto;height:42px" data-add>${icon('plus')}Add folder</button>
    </div>
    <div class="folder-list">
      ${folders.map((f) => `
        <div class="frow" data-id="${f.id}">
          <span class="fi">${icon('folder', 22)}</span>
          <div class="fb"><b>${esc(f.path)}</b>${detail(f)}</div>
          <span class="status ${statusClass(f)}">${esc(statusLabel(f))}</span>
          <button class="btn-outline btn-sm" data-rescan="${f.id}">${icon('refresh', 14)}Rescan</button>
          <button class="btn-outline btn-sm icon-btn" data-remove="${f.id}" aria-label="Remove folder" title="Remove from BoniGallery">${icon('x', 16)}</button>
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
        message: `${f.path} and its ${num(f.itemCount)} items will be removed from BoniGallery. The files on your disk are not touched.`,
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
      : `Program files: ${esc(p.reason || '')}${p.missing.length ? ` ${p.missing.length} missing (${esc(p.missing.slice(0, 3).join(', '))}…)` : ''}${p.changed.length ? ` ${p.changed.length} modified (${esc(p.changed.slice(0, 3).join(', '))}…)` : ''}${p.extra.length ? ` ${p.extra.length} left over from an old version (${esc(p.extra.slice(0, 3).join(', '))}…)` : ''}. Reinstall BoniGallery to repair it — your library is kept.`;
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
    const saved = r.file ? ` It is also saved on your Desktop as "BoniGallery diagnostics.txt".` : '';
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

/** What the settings say about the activation key (see src/main/keys.js). */
function keyText(k) {
  if (k.status !== 'ok' && plus.on && plus.early) return 'You used BoniGallery before Plus existed. All features stay free for you on this PC.';
  if (k.status !== 'ok' && plus.on) return `Free version, as long as you like, for any number of photos. BoniGallery Plus recognises more than ${plus.free.people} people and compresses more than ${plus.free.compressFiles} files at a time.`;
  if (k.status !== 'ok') return 'BoniGallery is free today, with all features. If you have a key from bonitool.com, enter it here.';
  return k.kind === 'free' ? 'Your key is valid. BoniGallery stays free for you for life.' : `Your key is valid. Paid version for: ${k.apps.join(', ')}.`;
}

/** Saves the key from the field; a wrong one leaves the stored one alone. */
async function saveKey(page, again) {
  const r = await api.setKey(page.querySelector('#key-text').value);
  if (r.status === 'ok') {
    await loadPlus();
    toast('Your key is valid. Thank you!');
    return again();
  }
  const note = page.querySelector('#key-error');
  note.hidden = false;
  note.textContent = r.status === 'other' ? `This key is for ${r.apps.join(', ')}, not for BoniGallery.` : r.status === 'none' ? 'Paste your key first.' : 'This key is not valid. Copy the whole key from the e-mail: it is one long line.';
}

export async function renderSettings(el) {
  const [key, s, info, stats, ai, check] = await Promise.all([api.getKey(), api.getSettings(), api.info(), api.stats(), api.aiStatus(), api.installLast()]);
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
        <p class="small">Thumbnails of photos you delete or remove from BoniGallery are erased automatically.</p></div>
      <div class="info-card"><h2>${icon('sparkle', 18)} Face recognition &amp; smart tags</h2>
        <div class="switch-row"><span class="t"><b>Recognise people and suggest tags</b><span>Runs entirely on this PC — nothing is uploaded</span></span>
          <button class="switch" role="switch" aria-checked="${!!s.smart}" aria-label="Recognise people and suggest tags" data-smart></button></div>
        <p class="small" id="ai-status">${esc(aiText(ai))}</p>
        <div class="bar" ${ai.enabled && ai.total && ai.done < ai.total ? '' : 'hidden'}><div class="bar-fill" id="ai-bar" style="width:${ai.total ? Math.floor((ai.done / ai.total) * 100) : 0}%"></div></div>
        <div><button class="btn-primary btn-sm" id="ai-retry" data-ai-retry ${ai.enabled && ai.error ? '' : 'hidden'}>Try again</button></div>
        <p class="small">Face prints are biometric data. BoniGallery keeps them only in its own index on this PC and never writes them into your photos.</p>
        <div><button class="btn-outline btn-sm" data-ai-delete>${icon('trash', 14)}Delete face data</button></div></div>
      <div class="info-card"><h2>Installation</h2>${installHtml(check)}
        <div><button class="btn-outline btn-sm" data-install-check>${icon('shield', 14)}Check now</button></div></div>
      <div class="info-card"><h2>Activation key</h2>
        <p id="key-state">${esc(keyText(key))}</p>
        <label class="field" style="flex:0 0 auto">Paste the whole key from the e-mail<input id="key-text" maxlength="1000" spellcheck="false" autocomplete="off" placeholder="BONIGALLERY-XXXX-XXXX-XXXX-XXXX"></label>
        <p class="small danger-text" id="key-error" role="alert" hidden></p>
        <div><button class="btn-outline btn-sm" id="key-save">Save key</button>${plus.full ? '' : ' <button class="btn-outline btn-sm" id="plus-site">See BoniGallery Plus</button>'}</div>
        <p class="small">The key is checked on this PC. BoniGallery does not go online for it.</p></div>
      <div class="info-card"><h2>About BoniGallery</h2>
        <p>Version ${esc(info.version)}</p>
        <p class="small">Keyboard: ← → next/previous · F favorite · R rotate · I info · S slideshow · Del delete · Ctrl+K search · Ctrl+A select all · Esc close</p>
        <p class="small">Place names: GeoNames, licensed CC BY 4.0. Videos: FFmpeg, licensed GPL v3.</p>
        <div><button class="btn-outline btn-sm" data-intro-again>Show the introduction</button>
        <button class="btn-outline btn-sm" data-open-text="PRIVACY.txt">Privacy</button>
        <button class="btn-outline btn-sm" data-open-text="THIRD-PARTY-NOTICES.txt">Licences</button>
        <button class="btn-outline btn-sm" data-diagnostics>${icon('copy', 14)}Copy diagnostics</button></div>
        <p class="small">Copies version, Windows and graphics details, the app's screen state, freezes and the recent error log (no photos, names or file contents) for troubleshooting, and saves it on your Desktop. Shortcut: Ctrl+Shift+D — it works even if the window stops responding.</p></div>
    </div>`;
  el.onclick = async (e) => {
    // Only controls on this page count. <html> carries data-theme when Light or Dark is
    // chosen, so an unscoped closest() would match it for every click (the 0.3-0.4.2 bug
    // where the switch and Copy diagnostics did nothing).
    const hit = (sel) => { const t = e.target.closest(sel); return t && el.contains(t) ? t : null; };
    const text = hit('[data-open-text]');
    if (text) return void api.openText(text.dataset.openText);
    if (hit('[data-intro-again]')) return void introduce(await api.getSettings(), api.setSettings, true);
    const th = hit('[data-set-theme]');
    if (th) {
      await api.setSettings({ theme: th.dataset.setTheme });
      applyTheme(th.dataset.setTheme);
      return renderSettings(el);
    }
    if (hit('#plus-site')) return void api.openUrl(plus.url);
    if (hit('#key-save')) return void saveKey(el, () => renderSettings(el));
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
          new Promise((_, reject) => setTimeout(() => reject(new Error("BoniGallery's background process didn't answer within 15 seconds")), 15000)),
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
