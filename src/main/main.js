'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, nativeTheme, Menu, session, clipboard } = require('electron');
const { PhotoDb } = require('./db');
const { Scanner } = require('./scanner');
const { Thumbs, MAX_DECODE_PIXELS } = require('./thumbs');
const { BROWSER_IMAGE, BROWSER_VIDEO, kindOf } = require('./metadata');
const sec = require('./security');
const actions = require('./actions');
const { Recognizer } = require('./recognition');
const { runInstallCheck } = require('./installcheck');
const { Compressor, LEVELS, ffmpegPath } = require('./compress');
const osThumbs = require('./os-thumbs');
const keys = require('./keys');
const plus = require('./plus');
const { Watchdog } = require('./watchdog');
const { dataFolders, findPrevious, isInUse, takeOver } = require('./data-folder');

const { v } = sec;

// Tests (and power users) can point BoniGallery at a separate data folder.
const folders = dataFolders({
  appData: app.getPath('appData'),
  localAppData: process.env.LOCALAPPDATA || app.getPath('appData'),
  store: !!process.windowsStore,
});
if (process.env.PHOTOBOT_DATA_DIR) {
  folders.dir = path.resolve(process.env.PHOTOBOT_DATA_DIR);
  folders.previous = process.env.PHOTOBOT_PREVIOUS_DIR ? [path.resolve(process.env.PHOTOBOT_PREVIOUS_DIR)] : [];
}
fs.mkdirSync(folders.dir, { recursive: true, mode: 0o700 });
app.setPath('userData', folders.dir);
// Lets the freeze watchdog read the call stack of a page that stopped answering.
app.commandLine.appendSwitch('enable-features', 'DocumentPolicyIncludeJSCallStacksInCrashReports');

// app://  serves the UI (instead of file://, checklist item 18).
// pb://   serves thumbnails and indexed media to the UI. No fetch() support: pages
//         can only use these URLs in <img>/<video>, never read them from script.
protocol.registerSchemesAsPrivileged([
  // supportFetchAPI lets the hidden analyzer load its model files; app:// only serves BoniGallery's own code.
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'pb', privileges: { standard: true, secure: true, stream: true, corsEnabled: true } },
]);

const DEFAULT_SETTINGS = {
  introHidden: false,
  theme: 'system',
  watch: true,
  skipSmall: true,
  smart: false, // on-device face recognition and automatic tags (opt-in)
  types: { jpg: true, png: true, heic: true, webp: true, gif: true, bmp: false, tiff: true, raw: true, mp4: true, mov: true, othervideo: true },
};

let win = null;
let db = null;
let scanner = null;
let thumbs = null;
let recognizer = null;
let compressor = null;
let watchdog = null;
let linkedKey = null; // what came of a key from an app link, until the window asks
let logInfo = () => {};

function settings() {
  const s = db.getSetting('settings', {});
  return { ...DEFAULT_SETTINGS, ...s, types: { ...DEFAULT_SETTINGS.types, ...(s.types || {}) } };
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (takeLinkedKey(argv)) send('key:linked');
    }
  });
  // Before anything else is opened, so the library of the earlier version is in place.
  app.whenReady().then(() => takeOverPrevious() && start());
}

/** Checks a key and keeps it when it is right; a wrong one leaves the stored one alone. */
function saveKey(text) {
  const r = keys.check(text);
  if (r.status === 'ok') db.setSetting('activationKey', keys.clean(text));
  return r;
}
/** The button in the e-mail opens BoniGallery with the key. */
function takeLinkedKey(argv) {
  const key = plus.keyInLink(argv);
  if (key) linkedKey = saveKey(key);
  return !!key;
}
const plusState = () => plus.state(db.getSetting('activationKey', null), db.getSetting('early', null));

app.on('window-all-closed', () => {
  scanner?.unwatchAll();
  thumbs?.stop();
  app.quit();
});

/** Errors also go to photobot.log in the data folder (kept under 1 MB) for troubleshooting. */
function startLog(dataDir) {
  const file = path.join(dataDir, 'photobot.log');
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.old`);
  } catch {
    /* no log yet */
  }
  const write = (level, args) => {
    const line = `${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    fs.appendFile(file, line, { mode: 0o600 }, () => {});
  };
  const origError = console.error;
  console.error = (...a) => {
    origError(...a);
    write('ERROR', a);
  };
  logInfo = (msg) => write('INFO', [msg]);
  process.on('uncaughtException', (e) => write('FATAL', [e]));
  process.on('unhandledRejection', (e) => write('ERROR', ['unhandled rejection', e instanceof Error ? e : String(e)]));
  write('INFO', [`BoniGallery ${app.getVersion()} started on ${process.platform} ${process.getSystemVersion?.() || ''}`]);
}

/** @returns {boolean} false when the person chose to quit instead */
function takeOverPrevious() {
  const from = findPrevious(folders);
  if (!from) return true;
  while (isInUse(from)) {
    const choice = dialog.showMessageBoxSync({
      type: 'info', buttons: ['Try again', 'Quit'], defaultId: 0, cancelId: 1, noLink: true, title: 'BoniGallery',
      message: 'Please close Photobot first',
      detail: 'Photobot is now called BoniGallery. Once Photobot is closed, BoniGallery takes over your library with all names, tags and favorites.',
    });
    if (choice !== 0) {
      app.quit();
      return false;
    }
  }
  try {
    takeOver(from, folders.dir);
  } catch (e) {
    // Never start with an empty library in its place: nothing was changed, so it can be tried again.
    dialog.showMessageBoxSync({
      type: 'error', buttons: ['Quit'], title: 'BoniGallery', message: "Your earlier library couldn't be taken over",
      detail: `${e.message}\n\nNothing was changed. It is still in ${from}`,
    });
    app.quit();
    return false;
  }
  return true;
}

function start() {
  sec.hardenApp(app, session);
  const dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  startLog(dataDir);
  osThumbs.setLogger((m) => logInfo(m));
  db = new PhotoDb(path.join(dataDir, 'photobot.db'));
  db.setSetting('early', plus.early(db.getSetting('early', null), db.getSetting('installedVersion', null) || db.listFolders().length));
  takeLinkedKey(process.argv);
  try {
    fs.chmodSync(path.join(dataDir, 'photobot.db'), 0o600);
  } catch {
    /* Windows: %APPDATA% is already private to the user */
  }
  thumbs = new Thumbs(path.join(dataDir, 'thumbs'), db);
  thumbs.adoptFrom(db.getSetting('previousThumbs', null), () => db.setSetting('previousThumbs', null));
  scanner = new Scanner(db, settings);
  recognizer = new Recognizer(db, settings);
  compressor = new Compressor({ db, thumbs });
  compressor.on('progress', (p) => send('compress:progress', p));
  compressor.on('finished', (job) => {
    // Pick up new/replaced files even when watching is off.
    const dirs = [...job.changedDirs, ...(job.mode === 'copy' ? [job.outDir] : [])];
    for (const f of db.listFolders()) if (dirs.some((d) => isInside(d, f.path))) scanner.scanFolder(f.id);
  });
  recognizer.on('progress', (p) => send('ai:progress', p));
  recognizer.on('changed', () => send('library:changed'));
  nativeTheme.themeSource = settings().theme;

  registerProtocols();
  registerIpc();

  let changedTimer = null;
  scanner.on('progress', (p) => {
    send('scan:progress', p);
    if (p.phase === 'done') {
      prunePrivateCache();
      recognizer.start();
    }
  });
  scanner.on('changed', () => {
    recognizer.start(); // picks up newly found photos while a long scan is still running
    if (changedTimer) return;
    changedTimer = setTimeout(() => {
      changedTimer = null;
      send('library:changed');
    }, 800);
  });
  scanner.on('error', (e) => console.error('scan error', e.message));

  Menu.setApplicationMenu(null);
  createWindow();
  watchdog = new Watchdog({
    log: (m) => logInfo(m),
    getWindow: () => win,
    context: () => `thumbnails ${thumbs.active} running/${thumbs.waiting.length} queued, OS thumbnails ${JSON.stringify(osThumbs.stats())}, scanning ${scanner.status().length}`,
  });
  watchdog.start();

  // First run: start with the default photo folder(s) if they exist on this PC.
  if (!db.getSetting('initialized', false)) {
    db.setSetting('initialized', true);
    for (const p of defaultFolders()) {
      try {
        if (fs.statSync(p).isDirectory()) db.addFolder(path.resolve(p));
      } catch {
        /* not on this PC */
      }
    }
  }

  // After an install or update: verify program files and data (see installcheck.js).
  setTimeout(() => {
    const previous = db.getSetting('installedVersion', null);
    if (previous !== app.getVersion() || process.env.PHOTOBOT_FORCE_INSTALL_CHECK) installCheck(previous, true);
  }, 3000);

  // Catch up with anything that changed while BoniGallery was closed, and drop
  // thumbnails of photos that are gone.
  setTimeout(() => {
    scanner.scanAll();
    prunePrivateCache();
    recognizer.start();
  }, 1500);
}

async function installCheck(previous, announce) {
  try {
    const report = await runInstallCheck({ app, db, thumbsDir: path.join(app.getPath('userData'), 'thumbs'), previousVersion: previous });
    db.setSetting('installCheck', report);
    db.setSetting('installedVersion', app.getVersion());
    if (!report.ok) console.error('installation check found problems', JSON.stringify(report));
    if (announce) send('install:checked', report);
    return report;
  } catch (e) {
    console.error('installation check failed', e);
    return null;
  }
}

const prunePrivateCache = debounce(() => {
  thumbs.prune(db.allIds()).catch(() => {});
}, 3000);

function createWindow() {
  const bounds = sanitizeBounds(db.getSetting('window', null));
  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'BoniGallery',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111418' : '#F6F7F9',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  if (db.getSetting('maximized', false)) win.maximize();
  win.once('ready-to-show', () => win.show());
  if (process.env.PHOTOBOT_SELFTEST) win.webContents.once('did-finish-load', () => selfTest(process.env.PHOTOBOT_SELFTEST).catch((e) => console.error('self-test', e)));
  win.loadURL(`${sec.APP_ORIGIN}/index.html`);

  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) win.webContents.toggleDevTools();
    // Diagnostics are produced here, in the main process, so the shortcut works even if
    // the page itself has stopped responding.
    if (input.type === 'keyDown' && input.control && input.shift && (input.key === 'D' || input.key === 'd')) {
      e.preventDefault();
      diagnosticsFromShortcut().catch((err) => console.error('diagnostics', err));
    }
  });
  // Background Windows thumbnails pause while the person is clicking or typing.
  win.webContents.on('input-event', (_e, input) => {
    if (/Down|Up|Wheel|Char|Tap/.test(input.type)) osThumbs.noteInput();
  });
  win.webContents.on('unresponsive', () => watchdog?.record('Windows reports the window as not responding'));
  win.webContents.on('responsive', () => watchdog?.record('window responsive again'));
  // If the window's renderer crashes, reload it rather than leaving a blank window.
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit' && win && !win.isDestroyed()) setTimeout(() => win?.loadURL(`${sec.APP_ORIGIN}/index.html`), 500);
  });
  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    db.setSetting('maximized', win.isMaximized());
    if (!win.isMaximized() && !win.isMinimized()) db.setSetting('window', win.getBounds());
  };
  win.on('resize', debounce(saveBounds, 500));
  win.on('move', debounce(saveBounds, 500));
  win.on('close', saveBounds);
  win.on('closed', () => {
    recognizer?.close(); // or its hidden window keeps the program running
    win = null;
  });
}

function sanitizeBounds(b) {
  const ok = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
  if (!b || !ok(b.width, 900, 16000) || !ok(b.height, 600, 16000)) return { width: 1400, height: 900 };
  const out = { width: b.width, height: b.height };
  if (ok(b.x, -16000, 16000) && ok(b.y, -16000, 16000)) Object.assign(out, { x: b.x, y: b.y });
  return out;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function withHeaders(res, extra = {}) {
  const headers = new Headers(res.headers);
  for (const [k, val] of Object.entries({ ...sec.SECURITY_HEADERS, ...extra })) headers.set(k, val);
  if (extra['Access-Control-Allow-Origin']) headers.delete('Cross-Origin-Resource-Policy');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const notFound = () => new Response('not found', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });

function registerProtocols() {
  // The UI's own files. Anything outside src/renderer is refused (path traversal guard).
  protocol.handle('app', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
    const file = sec.resolveAppFile(req.url);
    if (!file) return notFound();
    const res = await net.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true }).catch(() => null);
    if (!res || !res.ok) return notFound();
    if (['analyzer.html', 'face-worker.js'].includes(path.basename(file))) {
      return withHeaders(res, { 'Content-Security-Policy': sec.ANALYZER_CSP });
    }
    return withHeaders(res);
  });

  // pb://thumb/<id>?s=<px> → cached JPEG thumbnail
  // pb://file/<id>         → original photo/video. Only items in the index can be read, and only by
  //                          the app's own pages; there is no way to name an arbitrary path.
  protocol.handle('pb', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
    if (req.initiatorOrigin !== undefined && req.initiatorOrigin !== sec.APP_ORIGIN) return new Response('forbidden', { status: 403 });
    const url = new URL(req.url);
    if (!/^\/\d{1,15}$/.test(url.pathname)) return notFound();
    const id = Number(url.pathname.slice(1));
    // CORS is granted to the app's own origin only (needed so the sandboxed thumbnailer may
    // export what it decoded); any other origin is refused above.
    const mediaHeaders = { 'Content-Security-Policy': "default-src 'none'; sandbox", 'Access-Control-Allow-Origin': sec.APP_ORIGIN, Vary: 'Origin' };
    if (url.host === 'thumb') {
      const size = Math.min(4096, Math.max(64, parseInt(url.searchParams.get('s') || '480', 10) || 480));
      const file = await thumbs.get(id, size, url.searchParams.get('bg') === '1');
      if (!file) return notFound();
      const res = await net.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true });
      return withHeaders(res, { ...mediaHeaders, 'Content-Type': 'image/jpeg' });
    }
    if (url.host === 'file') {
      const it = db.itemPath(id);
      if (!it || !kindOf(it.path)) return notFound();
      const headers = {};
      const range = req.headers.get('range');
      if (range && /^bytes=\d*-\d*$/.test(range)) headers.range = range;
      const res = await net.fetch(pathToFileURL(it.path).toString(), { bypassCustomProtocolHandlers: true, headers }).catch(() => null);
      if (!res) return notFound();
      return withHeaders(res, mediaHeaders);
    }
    return notFound();
  });
}

/**
 * Every IPC handler checks that the call comes from the app's own page and validates
 * its arguments before touching the database or the file system (checklist item 17).
 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!sec.isTrustedFrame(e.senderFrame, [win?.webContents])) throw new Error('untrusted sender');
    const t = Date.now();
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof sec.ValidationError) throw new Error(`invalid request: ${err.message}`);
      throw err;
    } finally {
      const ms = Date.now() - t;
      if (ms > 250) logInfo(`slow request ${channel}: ${ms} ms`);
    }
  });
}

function registerIpc() {
  handle('library:query', (filter, groupBy) => {
    const f = v.filter(filter);
    const g = v.oneOf(groupBy, ['month', 'day', 'all', 'year']);
    const items = db.queryRows(f);
    let places = {};
    if (g === 'month') places = db.groupPlaces(f, 7);
    else if (g === 'day') places = db.groupPlaces(f, 10);
    return { items, places };
  });
  handle('library:years', (filter) => db.years(v.filter(filter)));
  handle('library:stats', () => db.stats());

  handle('item:get', (id) => {
    const it = db.item(v.id(id));
    if (!it) return null;
    it.native = it.kind === 'photo' ? BROWSER_IMAGE.has(it.ext) : BROWSER_VIDEO.has(it.ext);
    // Don't let the window decode gigantic images (pixel-flood DoS): show a preview instead.
    if (it.kind === 'photo' && it.width && it.height && it.width * it.height > MAX_DECODE_PIXELS) it.native = false;
    return it;
  });
  handle('items:setFav', (ids, fav) => {
    const list = v.ids(ids);
    const on = v.bool(fav);
    db.tx(() => list.forEach((id) => db.setFavorite(id, on)));
  });
  handle('item:rotate', (id, rotation) => db.setRotation(v.id(id), v.rotation(rotation)));
  handle('items:rotateBy', (ids, delta) => {
    const list = v.ids(ids);
    const d = v.oneOf(delta, [90, -90, 180]);
    db.tx(() => list.forEach((id) => db.rotateBy(id, d)));
  });
  handle('items:print', (ids) => {
    const list = v.ids(ids, 200).map((id) => {
      const it = db.itemPath(id);
      if (!it) return null;
      const big = it.width && it.height && it.width * it.height > MAX_DECODE_PIXELS;
      const rot = db.item(id)?.rotation || 0;
      return { ...it, rotation: rot, native: it.kind === 'photo' && BROWSER_IMAGE.has(it.ext) && !big };
    });
    return actions.printItems(list, win);
  });
  handle('item:copy', (id) => actions.copyItem(db.itemPath(v.id(id)), thumbs));
  handle('editors:list', () => actions.listEditors());
  handle('item:openWith', (id, editorId) => actions.openWith(db.itemPath(v.id(id)), v.str(editorId, 20)));
  handle('items:addTag', (ids, name) => {
    const list = v.ids(ids);
    const n = v.str(name, 60);
    db.tx(() => list.forEach((id) => db.linkTag(id, n)));
  });
  handle('item:removeTag', (id, name) => db.unlinkTag(v.id(id), v.str(name, 60)));
  handle('items:addPerson', (ids, name) => {
    const list = v.ids(ids);
    const n = v.str(name, 80);
    db.tx(() => list.forEach((id) => db.linkPerson(id, n)));
  });
  handle('item:removePerson', (id, name) => {
    const [item, who] = [v.id(id), v.str(name, 80)];
    const pid = recognizer.people.personId(who);
    if (pid) recognizer.people.personRemoved(item, pid);
    db.unlinkPerson(item, who);
  });
  handle('person:rename', (from, to) => changed(recognizer.people.rename(v.str(from, 80), v.str(to, 80))));
  handle('item:showInFolder', (id) => {
    const it = db.itemPath(v.id(id));
    if (it && !it.path.includes('\0')) shell.showItemInFolder(it.path);
  });
  handle('item:openExternal', async (id) => {
    // Opens the photo/video with the user's default app. Only indexed media files
    // (checked by extension again here) can be opened, never other file types.
    const it = db.itemPath(v.id(id));
    if (!it || it.path.includes('\0') || !kindOf(it.path)) return 'not allowed';
    return shell.openPath(it.path);
  });
  handle('app:openUrl', (url) => (sec.openExternalSafe(v.str(url, 2000)) ? 'ok' : 'blocked'));
  handle('items:trash', async (ids) => {
    const list = v.ids(ids, 10000);
    const n = list.length;
    if (!n) return { deleted: 0 };
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Move to Recycle Bin', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Delete',
      message: n === 1 ? 'Move this item to the Recycle Bin?' : `Move ${n} items to the Recycle Bin?`,
      detail: 'You can restore them from the Recycle Bin.',
    });
    if (response !== 0) return { deleted: 0 };
    let deleted = 0;
    const gone = [];
    for (const id of list) {
      const it = db.itemPath(id);
      if (!it || !kindOf(it.path)) continue;
      try {
        await shell.trashItem(it.path);
        db.deleteItemByPath(it.path);
        gone.push(id);
        deleted++;
      } catch (e) {
        console.error('trash failed', e.message);
      }
    }
    db.pruneOrphans();
    await thumbs.removeIds(gone);
    send('library:changed');
    return { deleted };
  });

  handle('browse:people', () => db.people());
  handle('browse:places', () => db.places());
  handle('browse:tags', () => db.tags());
  handle('browse:cameras', () => db.cameras());
  handle('search:suggest', (q) => db.suggest(v.str(q, 100, { allowEmpty: true })));

  handle('folders:list', () => {
    const status = new Map(scanner.status().map((p) => [p.folderId, p]));
    return db.listFolders().map((f) => ({ ...f, progress: status.get(f.id) || null }));
  });
  handle('folders:add', async (paths) => {
    let list;
    if (paths === undefined || paths === null || (Array.isArray(paths) && paths.length === 0)) {
      // Chosen by the user in the system dialog: network folders are allowed here.
      const r = await dialog.showOpenDialog(win, { title: 'Add a folder to BoniGallery', properties: ['openDirectory', 'multiSelections'] });
      if (r.canceled) return [];
      list = r.filePaths.map((p) => path.resolve(p));
    } else if (paths === 'pictures') {
      list = [app.getPath('pictures')];
    } else {
      list = v.folderPaths(paths);
    }
    const added = [];
    for (const p of list) {
      let st;
      try {
        st = fs.statSync(p);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      const norm = path.resolve(p);
      // Avoid adding a folder that is already covered by (or covers) another library folder.
      const existing = db.listFolders();
      if (existing.some((f) => isInside(norm, f.path))) continue;
      for (const f of existing) {
        if (isInside(f.path, norm)) {
          scanner.cancel(f.id);
          db.removeFolder(f.id);
        }
      }
      const f = db.addFolder(norm);
      added.push(f);
      scanner.scanFolder(f.id);
    }
    return added;
  });
  handle('folders:remove', (id) => {
    const fid = v.id(id);
    scanner.cancel(fid);
    db.removeFolder(fid);
    prunePrivateCache();
    send('library:changed');
  });
  handle('folders:rescan', (id) => (id ? scanner.scanFolder(v.id(id)) : scanner.scanAll()));

  // Tests drive the window without the introduction in front of it.
  const skipIntro = !!(process.env.PHOTOBOT_SKIP_INTRO || process.env.PHOTOBOT_SELFTEST);
  handle('settings:get', () => (skipIntro ? { ...settings(), introHidden: true } : settings()));
  handle('settings:set', (patch) => {
    const p = v.settingsPatch(patch);
    const next = { ...settings(), ...p };
    if (p.types) next.types = { ...settings().types, ...p.types };
    db.setSetting('settings', next);
    if ('theme' in p) nativeTheme.themeSource = next.theme;
    if ('smart' in p) {
      // Answer the switch first; start/stop the analyzer right after, separately, so a
      // problem there can never leave the switch unresponsive. Problems are reported.
      setImmediate(() => {
        try {
          if (next.smart) recognizer.start();
          else recognizer.stop();
        } catch (err) {
          recognizer.window.lastError = `could not start: ${err.message}`;
          console.error('face recognition could not start', err);
        }
        try {
          send('ai:progress', recognizer.status());
        } catch (err) {
          console.error('face recognition status failed', err);
        }
      });
    }
    if ('watch' in p) {
      if (next.watch) scanner.watchAll();
      else scanner.unwatchAll();
    }
    return next;
  });
  // The stored key is checked again at every use, so editing the database gains nothing.
  handle('key:get', () => keys.check(db.getSetting('activationKey', null)));
  handle('key:set', (text) => {
    return saveKey(v.str(text, 1000, { allowEmpty: true }));
  });
  handle('key:linked', () => {
    const r = linkedKey;
    linkedKey = null;
    return r;
  });
  handle('plus:get', plusState);
  handle('ai:status', () => recognizer.status());
  // People: each action answers with {undo: id, …}; ai:undo takes the newest one back.
  const who = recognizer.people;
  const changed = (r) => {
    send('library:changed');
    return r;
  };
  /** The free version names a few people; adding faces to someone already named is never limited. */
  const named = (name, run) => {
    const p = plusState();
    return !p.full && name && !who.isNamed(name) && who.namedPeople() >= p.free.people ? { limit: true } : changed(run());
  };
  handle('ai:groups', (hidden) => who.groupsList({ hidden: hidden === true }));
  handle('ai:people', () => who.peopleList());
  handle('ai:hiddenCount', () => who.hiddenCount());
  handle('ai:faces', (id) => who.facesOf(v.id(id)));
  handle('ai:suggestions', () => who.suggestions());
  handle('ai:cluster', (c) => who.clusterFaces(...Object.values(v.cluster(c))));
  handle('ai:similar', (c, ids) => who.similarFaces(...Object.values(v.cluster(c)), v.ids(ids, 20000)));
  handle('ai:nameGroup', (grp, name) => {
    const [g, n] = [v.id(grp), v.str(name, 80)];
    return named(n, () => who.nameGroup(g, n));
  });
  handle('ai:merge', (parts, name) => {
    const [p, n] = [v.clusters(parts), v.optStr(name, 80)];
    return named(p.some((x) => x.kind === 'person') ? null : n, () => who.merge(p, n));
  });
  handle('ai:moveFaces', (ids, name) => {
    const [list, n] = [v.ids(ids, 20000), v.str(name, 80)];
    return named(n, () => who.moveFaces(list, n));
  });
  handle('ai:rejectFaces', (ids) => changed(who.rejectFaces(v.ids(ids, 20000))));
  handle('ai:splitGroup', (grp, ids) => changed(who.splitGroup(v.id(grp), v.ids(ids, 20000))));
  handle('ai:keepApart', (a, b) => who.keepApart(v.cluster(a), v.cluster(b)));
  handle('ai:hideGroups', (ids, hidden) => who.hideGroups(v.ids(ids, 1000), v.bool(hidden)));
  handle('ai:undo', (id) => changed(who.undo(v.id(id))));
  handle('ai:retry', () => {
    recognizer.window.lastError = null;
    recognizer.start();
    send('ai:progress', recognizer.status());
  });
  handle('ai:deleteAll', () => {
    recognizer.deleteAll();
    send('library:changed');
  });
  const compressDir = () => db.getSetting('compressDir', null) || process.env.PHOTOBOT_COMPRESS_DIR || defaultCompressDir();
  handle('compress:info', () => ({ outDir: compressDir(), video: !!ffmpegPath(), levels: LEVELS, status: compressor.status() }));
  handle('compress:chooseDir', async () => {
    // The output folder is only ever chosen in the system dialog, never sent by the window.
    const r = await dialog.showOpenDialog(win, { title: 'Save compressed copies to…', defaultPath: compressDir(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return compressDir();
    db.setSetting('compressDir', path.resolve(r.filePaths[0]));
    return compressDir();
  });
  handle('compress:start', async (ids, level, mode) => {
    const list = v.ids(ids, 100000);
    const lv = v.oneOf(level, Object.keys(LEVELS));
    const md = v.oneOf(mode, ['copy', 'replace']);
    const p = plusState();
    if (!p.full && list.length > p.free.compressFiles) throw new Error('too many files for the free version');
    if (md === 'replace') {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Compress and replace', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Replace originals?',
        message: `Replace ${list.length === 1 ? 'this original' : `${list.length} originals`} with compressed versions?`,
        detail: 'Each original is moved to the Recycle Bin only after its compressed version has been saved. Files that would not get smaller are left as they are.',
      });
      if (response !== 0) return null;
    }
    return compressor.start({ ids: list, level: lv, mode: md, outDir: compressDir() });
  });
  handle('compress:cancel', () => compressor.cancel());
  handle('compress:openDir', () => shell.openPath(compressDir()));
  handle('app:openText', (which) => {
    const name = v.oneOf(which, ['PRIVACY.txt', 'THIRD-PARTY-NOTICES.txt']);
    return shell.openPath(app.isPackaged ? path.join(process.resourcesPath, name) : path.join(__dirname, '..', '..', name.replace('PRIVACY.txt', 'PRIVACY.md')));
  });
  handle('install:check', () => installCheck(db.getSetting('installedVersion', null), false));
  handle('install:last', () => db.getSetting('installCheck', null));
  handle('app:log', (msg) => {
    console.error('[window]', v.str(String(msg), 4000, { allowEmpty: true }));
  });
  handle('app:diagnostics', async (ui) => saveDiagnostics(typeof ui === 'string' ? ui : ''));
  ipcMain.on('ui:alive', (e) => {
    if (sec.isTrustedFrame(e.senderFrame, [win?.webContents])) watchdog?.alive();
  });
  handle('thumbs:cancel', () => thumbs.cancelPending());
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dataDir: app.getPath('userData') }));
  handle('app:openDataDir', () => shell.openPath(app.getPath('userData')));
  handle('app:clearCache', async () => {
    await thumbs.clear();
    return true;
  });
}

/**
 * Self-test of the real UI (used by CI against the installed, fully hardened build,
 * where no debugger can attach): clicks the face-recognition switch and "Copy
 * diagnostics" with real mouse events and writes what happened to a JSON file.
 */
async function selfTest(outFile) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const out = { steps: [], errors: [] };
  const step = (name, data) => out.steps.push({ name, t: Date.now(), ...data });
  const clickAt = async (selector) => {
    const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), top: document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.outerHTML.slice(0, 120) || null }; })()`);
    if (!r) return { found: false };
    win.focus();
    win.webContents.focus();
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      win.webContents.sendInputEvent({ type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
      await wait(60);
    }
    return { found: true, ...r };
  };
  try {
    await wait(4000);
    await js(`window.__selftestErrors = []; addEventListener('error', (e) => __selftestErrors.push(String(e.message))); addEventListener('unhandledrejection', (e) => __selftestErrors.push(String(e.reason && (e.reason.stack || e.reason.message) || e.reason)));`);
    step('open settings', await clickAt('.nav-item[data-route="settings"]'));
    await wait(2500);
    // Light/Dark put data-theme on <html>; 0.3-0.4.2 then treated every Settings click as
    // a theme click. Test with Dark chosen, as many people have it.
    step('choose dark theme', await clickAt('.chip[data-set-theme="dark"]'));
    await wait(1500);
    step('settings shown', { switchState: await js(`document.querySelector('[data-smart]')?.getAttribute('aria-checked') ?? 'missing'`), status: await js(`document.querySelector('#ai-status')?.textContent`) });
    step('click switch', await clickAt('[data-smart]'));
    for (const ms of [300, 3000, 10000]) {
      await wait(ms);
      step(`after switch +${ms}ms`, {
        switchState: await js(`document.querySelector('[data-smart]')?.getAttribute('aria-checked') ?? 'missing'`),
        disabled: await js(`!!document.querySelector('[data-smart]')?.disabled`),
        status: await js(`document.querySelector('#ai-status')?.textContent`),
        toast: await js(`document.querySelector('#toast')?.hidden ? '' : document.querySelector('#toast')?.textContent`),
        savedSmart: settings().smart,
        ai: recognizer.status(),
      });
    }
    await clipboard.writeText('');
    step('click diagnostics', await clickAt('[data-diagnostics]'));
    await wait(4000);
    step('after diagnostics', { clipboardChars: (await clipboard.readText()).length, dialogOpen: await js(`!!document.querySelector('#diag[open]')`), toast: await js(`document.querySelector('#toast')?.textContent`) });
    out.errors = await js('window.__selftestErrors');
  } catch (e) {
    out.errors.push(`self-test: ${e.stack || e.message}`);
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  app.quit();
}

/**
 * Builds the report, copies it to the clipboard and saves it as "BoniGallery diagnostics.txt"
 * on the Desktop, so it can be sent even if copying fails.
 */
async function saveDiagnostics(ui) {
  const text = `${await diagnostics()}\n--- screen state ---\n${String(ui).slice(0, 20000) || '(the window did not answer)'}`;
  // Electron 45's clipboard is asynchronous: wait for it and report failures.
  let copied = false;
  try {
    await clipboard.writeText(text);
    copied = (await clipboard.readText()) === text;
  } catch (e) {
    console.error('copying diagnostics failed', e);
  }
  let file = null;
  try {
    file = path.join(app.getPath('desktop'), 'BoniGallery diagnostics.txt');
    await fs.promises.writeFile(file, text.replace(/\n/g, '\r\n'), 'utf8');
  } catch (e) {
    console.error('saving diagnostics failed', e);
    file = null;
  }
  logInfo(`diagnostics created (copied=${copied}, saved=${!!file})`);
  return { text, copied, file };
}

/** Ctrl+Shift+D: works even when the page is stuck — then the report opens in Notepad. */
async function diagnosticsFromShortcut() {
  const ask = win.webContents.executeJavaScript('typeof window.__photobotUiState === "function" ? window.__photobotUiState() : ""', true);
  const ui = await Promise.race([ask.catch(() => ''), new Promise((r) => setTimeout(() => r(null), 1500))]);
  const r = await saveDiagnostics(ui ?? '');
  if (ui !== null && win && !win.isDestroyed()) win.webContents.send('diag:show', r);
  else if (r.file) shell.openPath(r.file);
}

/** A support report the user can paste: versions, graphics, recognition state and recent log lines. */
async function diagnostics() {
  const home = app.getPath('home');
  const redact = (s) => String(s).split(home).join('%USERPROFILE%');
  let gpu = {};
  try {
    const info = await app.getGPUInfo('basic');
    gpu = (info.gpuDevice || []).map((d) => `${d.active ? '*' : ' '} vendor ${d.vendorId} device ${d.deviceId} driver ${d.driverVersion || '?'}`);
  } catch {
    gpu = ['unavailable'];
  }
  let ai = {};
  try {
    ai = recognizer.status();
  } catch (e) {
    ai = { error: e.message };
  }
  let logTail = '';
  try {
    logTail = fs.readFileSync(path.join(app.getPath('userData'), 'photobot.log'), 'utf8').split('\n').slice(-40).join('\n');
  } catch {
    logTail = '(no log)';
  }
  const s = settings();
  return redact([
    `BoniGallery ${app.getVersion()} (${app.isPackaged ? 'installed' : 'development'})`,
    `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}, Node ${process.versions.node}`,
    `Windows ${process.getSystemVersion?.() || process.platform} ${process.arch}`,
    `GPU features: ${JSON.stringify(app.getGPUFeatureStatus())}`,
    `GPU devices: ${[].concat(gpu).join(' | ')}`,
    `Library: ${JSON.stringify(db.stats())}, folders ${db.listFolders().length}, scanning ${scanner.status().length}`,
    `Settings: smart=${s.smart} watch=${s.watch} theme=${s.theme}`,
    `Recognition: ${JSON.stringify(ai)}`,
    `Last installation check: ${JSON.stringify(db.getSetting('installCheck', null))}`,
    `Thumbnails: ${thumbs.active} running, ${thumbs.waiting.length} queued; OS thumbnails ${JSON.stringify(osThumbs.stats())}`,
    '--- responsiveness ---',
    watchdog ? watchdog.summary() : '(watchdog not running)',
    '--- log ---',
    logTail,
  ].join('\n'));
}

function defaultCompressDir() {
  const old = path.join(app.getPath('pictures'), 'Photobot compressed'); // from before the new name
  return fs.existsSync(old) ? old : path.join(app.getPath('pictures'), 'BoniGallery compressed');
}

/** Folders added on first start: none (the welcome page asks), unless PHOTOBOT_DEFAULT_FOLDERS (separated by ';') names some. */
function defaultFolders() {
  return (process.env.PHOTOBOT_DEFAULT_FOLDERS || '').split(';').filter(Boolean);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}
