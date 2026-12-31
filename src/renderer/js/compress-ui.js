// "Compress" dialog: choose quality and where results go, then follow progress.
import { icon } from './icons.js';
import { api, esc, num, formatBytes, toast, plus } from './util.js';

const LEVEL_TEXT = {
  high: { title: 'High quality', photo: 'Photos up to 4096 px, JPEG 90%', video: 'Videos keep their resolution (up to 4K)', note: 'Looks the same. Typically saves 40–60%.' },
  mid: { title: 'Medium', photo: 'Photos up to 2560 px, JPEG 80%', video: 'Videos up to 1080p', note: 'Great on screens. Typically saves 70–85%.' },
  low: { title: 'Small files', photo: 'Photos up to 1600 px, JPEG 65%', video: 'Videos up to 720p', note: 'For sharing and archiving. Typically saves 85–95%.' },
};

let dlg = null;

function ensureDialog() {
  if (dlg) return dlg;
  dlg = document.createElement('dialog');
  dlg.id = 'compress';
  dlg.className = 'dialog compress';
  document.body.appendChild(dlg);
  return dlg;
}

/** Opens the compress dialog for these library items ({id, kind, size}). */
export async function openCompress(all, onDone) {
  const d = ensureDialog();
  const info = await api.compressInfo();
  if (info.status && info.status.running) return showProgress(info.status, onDone);
  const max = plus.full ? Infinity : plus.free.compressFiles;
  const items = all.slice(0, max);
  const photos = items.filter((i) => i.kind === 'photo');
  const videos = items.filter((i) => i.kind === 'video');
  const bytes = (list) => list.reduce((n, i) => n + (i.size || 0), 0);
  const total = bytes(items);
  let level = localStorage.getItem('pb.compressLevel') || 'mid';
  let mode = 'copy';
  let outDir = info.outDir;
  const estimate = (lv) => bytes(photos) * info.levels[lv].photoFactor + bytes(videos) * info.levels[lv].videoFactor;

  const render = () => {
    d.innerHTML = `
      <h2>${icon('compress', 20)} Compress ${items.length === 1 ? 'this item' : `${num(items.length)} items`}</h2>
      <p class="muted small">${num(photos.length)} photo${photos.length === 1 ? '' : 's'} · ${num(videos.length)} video${videos.length === 1 ? '' : 's'} · ${formatBytes(total)} now</p>
      ${videos.length && !info.video ? '<p class="bad-line small">The video encoder is missing from this installation — videos will be skipped.</p>' : ''}
      ${all.length > max ? `<p class="small">The free version compresses ${num(max)} files at a time: these are the first ${num(max)} of ${num(all.length)}. <button type="button" class="link-btn" data-plus>BoniGallery Plus does all at once</button></p>` : ''}
      <div class="levels" role="radiogroup" aria-label="Quality">
        ${Object.keys(LEVEL_TEXT).map((k) => `
          <button type="button" role="radio" aria-checked="${k === level}" class="level" data-level="${k}">
            <b>${LEVEL_TEXT[k].title}</b>
            <span>${photos.length ? LEVEL_TEXT[k].photo : ''}${photos.length && videos.length ? '<br>' : ''}${videos.length ? LEVEL_TEXT[k].video : ''}</span>
            <span class="muted">${LEVEL_TEXT[k].note}</span>
            <span class="est">≈ ${formatBytes(estimate(k))} <small>(estimate)</small></span>
          </button>`).join('')}
      </div>
      <div class="where" role="radiogroup" aria-label="Where to save">
        <label class="opt"><input type="radio" name="cmode" value="copy" ${mode === 'copy' ? 'checked' : ''}>
          <span><b>Save compressed copies</b> in <span class="path">${esc(outDir)}</span> <button type="button" class="link-btn" data-choose>Change…</button><br>
          <span class="muted small">Your originals stay untouched.</span></span></label>
        <label class="opt"><input type="radio" name="cmode" value="replace" ${mode === 'replace' ? 'checked' : ''}>
          <span><b>Replace the originals</b><br><span class="muted small">Frees disk space. Each original goes to the Recycle Bin only after its compressed version is saved.</span></span></label>
      </div>
      <p class="muted small">Dates, places, camera, tags and people are kept. Files that wouldn't get smaller are left as they are.</p>
      <div class="dialog-actions"><button type="button" class="btn-outline" data-cancel>Cancel</button><button type="button" class="btn-primary" data-go>${icon('compress', 16)}Compress</button></div>`;
  };
  render();
  d.onclick = async (e) => {
    const lv = e.target.closest('[data-level]');
    if (lv) {
      level = lv.dataset.level;
      localStorage.setItem('pb.compressLevel', level);
      return render();
    }
    if (e.target.closest('[data-plus]')) return void api.openUrl(plus.url);
    if (e.target.closest('[data-choose]')) {
      e.preventDefault();
      outDir = await api.compressChooseDir();
      return render();
    }
    if (e.target.closest('[data-cancel]')) return d.close();
    if (e.target.closest('[data-go]')) {
      const st = await api.compressStart(items.map((i) => i.id), level, mode);
      if (!st) return; // replace was not confirmed
      showProgress(st, onDone);
    }
  };
  d.onchange = (e) => {
    if (e.target.name === 'cmode') {
      mode = e.target.value;
      render();
    }
  };
  if (!d.open) d.showModal();
}

let unsubscribe = null;

function showProgress(st, onDone) {
  const d = ensureDialog();
  const draw = (s) => {
    const pct = s.total ? Math.floor(((s.done + (s.running ? s.currentProgress || 0 : 0)) / s.total) * 100) : 100;
    const saved = s.bytesBefore - s.bytesAfter;
    d.innerHTML = `
      <h2>${icon('compress', 20)} ${s.running ? 'Compressing…' : s.cancelled ? 'Compression stopped' : 'Compression finished'}</h2>
      <div class="bar"><div class="bar-fill" style="width:${pct}%"></div></div>
      <p class="small">${num(s.done)} of ${num(s.total)}${s.running && s.current ? ` · ${esc(s.current)}` : ''}</p>
      <p>${saved > 0 ? `Saved <b>${formatBytes(saved)}</b> (${formatBytes(s.bytesBefore)} → ${formatBytes(s.bytesAfter)}).` : 'Nothing saved yet.'}</p>
      <p class="small muted">${num(s.compressed)} compressed · ${num(s.skipped)} already compact (kept) · ${num(s.failed)} failed</p>
      ${s.failures.length ? `<details><summary class="small">Show problems</summary><pre class="small">${esc(s.failures.join('\n'))}</pre></details>` : ''}
      <div class="dialog-actions">
        ${s.running ? '<button type="button" class="btn-outline" data-stop>Stop</button><button type="button" class="btn-primary" data-hide>Hide</button>'
          : `${s.mode === 'copy' ? `<button type="button" class="btn-outline" data-open>${icon('folder', 16)}Open folder</button>` : ''}<button type="button" class="btn-primary" data-hide>Done</button>`}
      </div>`;
  };
  draw(st);
  if (unsubscribe) unsubscribe();
  unsubscribe = api.on('compress:progress', (s) => {
    if (d.open) draw(s);
    if (!s.running) {
      unsubscribe();
      unsubscribe = null;
      toast(s.cancelled ? 'Compression stopped' : `Compression finished — saved ${formatBytes(Math.max(0, s.bytesBefore - s.bytesAfter))}`);
      onDone?.(s);
    }
  });
  d.onclick = (e) => {
    if (e.target.closest('[data-stop]')) api.compressCancel();
    if (e.target.closest('[data-hide]')) d.close();
    if (e.target.closest('[data-open]')) api.compressOpenDir();
  };
  d.onchange = null;
  if (!d.open) d.showModal();
}
