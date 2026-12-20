'use strict';
// Print, copy and "edit with" for photos and videos.
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');
const { BrowserWindow, clipboard, ClipboardItem, shell } = require('electron');
const { kindOf } = require('./metadata');
const { APP_ORIGIN } = require('./security');

// Editors BoniGallery offers when installed (found via Windows "App Paths", the
// registry list Windows itself uses to start programs by name).
const KNOWN_EDITORS = [
  { match: /^mspaint\.exe$/i, name: 'Paint', photos: true },
  { match: /^paintdotnet\.exe$/i, name: 'Paint.NET', photos: true },
  { match: /^gimp(-[\d.]+)?\.exe$/i, name: 'GIMP', photos: true },
  { match: /^photoshop\.exe$/i, name: 'Adobe Photoshop', photos: true },
  { match: /^lightroom\.exe$/i, name: 'Adobe Lightroom', photos: true },
  { match: /^affinityphoto2?\.exe$/i, name: 'Affinity Photo', photos: true },
  { match: /^krita\.exe$/i, name: 'Krita', photos: true },
  { match: /^vlc\.exe$/i, name: 'VLC', videos: true },
  { match: /^shotcut\.exe$/i, name: 'Shotcut', videos: true },
];

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? '' : String(out)));
  });
}

let editorCache = null;

/** @returns {Promise<Array<{id:string,name:string,photos:boolean,videos:boolean}>>} */
async function listEditors() {
  if (editorCache) return editorCache.map(({ exe, ...e }) => e);
  const found = new Map();
  if (process.platform === 'win32') {
    for (const root of ['HKCU', 'HKLM']) {
      const base = `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths`;
      const out = await reg(['query', base]);
      for (const line of out.split(/\r?\n/)) {
        const key = line.trim();
        if (!key.toUpperCase().startsWith(base.toUpperCase() + '\\')) continue;
        const name = key.slice(base.length + 1);
        const known = KNOWN_EDITORS.find((k) => k.match.test(name));
        if (!known || found.has(known.name)) continue;
        const val = await reg(['query', key, '/ve']);
        const m = /REG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(val);
        let exe = m ? m[1].trim().replace(/^"|"$/g, '') : '';
        exe = exe.replace(/%([^%]+)%/g, (_, v) => process.env[v] || '');
        if (exe && path.isAbsolute(exe) && fs.existsSync(exe)) found.set(known.name, { ...known, exe });
      }
    }
    // Paint ships with Windows (on Windows 11 as an app alias that isn't always in App Paths).
    if (!found.has('Paint')) {
      const alias = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'mspaint.exe');
      const classic = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'mspaint.exe');
      const exe = [alias, classic].find((p) => fs.existsSync(p));
      if (exe) found.set('Paint', { ...KNOWN_EDITORS[0], exe });
    }
  }
  editorCache = [...found.values()].map((e, i) => ({ id: `e${i}`, name: e.name, photos: !!e.photos, videos: !!e.videos, exe: e.exe }));
  return editorCache.map(({ exe, ...e }) => e);
}

/**
 * Opens a media file in an editor. `editorId` is one of listEditors()' ids, 'default'
 * (the Windows default app) or 'choose' (the Windows "Open with" dialog). Programs are
 * started directly with the file as a single argument — never through a shell.
 */
async function openWith(item, editorId) {
  if (!item || item.path.includes('\0') || !kindOf(item.path)) return 'not allowed';
  if (editorId === 'default') return shell.openPath(item.path);
  if (process.platform !== 'win32') return shell.openPath(item.path);
  if (editorId === 'choose') {
    spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', item.path], {
      detached: true, stdio: 'ignore', windowsHide: false,
    }).unref();
    return '';
  }
  await listEditors();
  const ed = editorCache.find((e) => e.id === editorId);
  if (!ed) return 'unknown editor';
  spawn(ed.exe, [item.path], { detached: true, stdio: 'ignore', shell: false }).unref();
  return '';
}

/**
 * Copies one item. Photos go on the clipboard as a picture (paste into chats,
 * documents, Paint…), rendered in the sandbox; on Windows the file itself is added
 * too, so pasting into a folder copies the original. Videos are copied as a file.
 */
async function copyItem(item, thumbs) {
  if (!item || !kindOf(item.path) || item.path.includes('\0')) return false;
  const entry = {};
  if (item.kind === 'photo') {
    const png = await thumbs.render(item.id, 4096);
    if (!png) return false;
    entry['image/png'] = new Blob([new Uint8Array(png)], { type: 'image/png' });
  }
  if (process.platform === 'win32') {
    entry['electron application/osclipboard;format="FileNameW"'] = new Blob([Buffer.from(`${item.path}\0`, 'utf16le')]);
  } else if (item.kind !== 'photo') {
    entry['text/plain'] = item.path;
  }
  await clipboard.write([new ClipboardItem(entry)]);
  return true;
}

/**
 * Prints photos with the Windows print dialog: a hidden, sandboxed window lays them
 * out one per page, then the system dialog lets the user pick printer and options.
 */
function printItems(items, parent) {
  return new Promise((resolve) => {
    const list = items.filter((it) => it && it.kind === 'photo').slice(0, 200);
    if (!list.length) return resolve({ printed: false, reason: 'no photos' });
    const win = new BrowserWindow({
      show: false,
      parent,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false },
    });
    const spec = list.map((it) => `${it.id}.${it.native ? 'n' : 't'}.${it.rotation || 0}`).join(',');
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ printed: false, reason: 'timeout' }), 120000);
    win.webContents.on('page-title-updated', (_e, title) => {
      if (title !== 'ready') return;
      win.webContents.print({ silent: false, printBackground: false }, (ok, reason) => finish({ printed: ok, reason }));
    });
    win.webContents.on('render-process-gone', () => finish({ printed: false, reason: 'crashed' }));
    win.loadURL(`${APP_ORIGIN}/print.html#${spec}`);
  });
}

module.exports = { listEditors, openWith, copyItem, printItems };
