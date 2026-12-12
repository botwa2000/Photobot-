'use strict';
// Finds photos and videos in the library folders (and all their subfolders),
// reads their metadata and keeps the index up to date while files change.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { kindOf, extOf, fallbackDate } = require('./metadata');
const { MetaPool } = require('./meta-pool');
const { reverseGeocode } = require('./geo');

const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '@eadir', '.thumbnails',
  '$windows.~bt', '$windows.~ws', 'windows', 'appdata', '.git']);
const MIN_IMAGE_BYTES = 20 * 1024;

function shouldSkipDir(name) {
  return name.startsWith('.') || name.startsWith('$') || SKIP_DIRS.has(name.toLowerCase());
}

class Scanner extends EventEmitter {
  /**
   * @param {import('./db').PhotoDb} db
   * @param {() => {types: Record<string, boolean>, skipSmall: boolean, watch: boolean}} getOptions
   */
  constructor(db, getOptions) {
    super();
    this.db = db;
    this.getOptions = getOptions;
    this.queue = [];
    this.running = null;
    this.cancelled = new Set();
    this.watchers = new Map();
    this.pending = new Map();
    this.scanCounter = Date.now() % 1e9;
    this.progress = new Map();
    this.meta = new MetaPool(2);
  }

  isWanted(file, size) {
    const kind = kindOf(file);
    if (!kind) return null;
    const opts = this.getOptions();
    const ext = extOf(file);
    const group = typeGroup(ext);
    if (opts.types && opts.types[group] === false) return null;
    if (kind === 'photo' && opts.skipSmall !== false && size !== undefined && size < MIN_IMAGE_BYTES && ext !== 'gif') return null;
    return kind;
  }

  status() {
    return [...this.progress.values()];
  }

  scanFolder(folderId) {
    if (this.running?.folderId === folderId || this.queue.includes(folderId)) return;
    this.queue.push(folderId);
    this.progress.set(folderId, { folderId, phase: 'queued', done: 0, total: 0, found: 0 });
    this.emit('progress', this.progress.get(folderId));
    this.pump();
  }

  scanAll() {
    for (const f of this.db.listFolders()) this.scanFolder(f.id);
  }

  cancel(folderId) {
    this.queue = this.queue.filter((id) => id !== folderId);
    this.cancelled.add(folderId);
    this.progress.delete(folderId);
    this.unwatch(folderId);
  }

  async pump() {
    if (this.running || !this.queue.length) return;
    const folderId = this.queue.shift();
    this.running = { folderId };
    try {
      await this.runScan(folderId);
    } catch (e) {
      this.emit('error', e);
    } finally {
      this.running = null;
      this.cancelled.delete(folderId);
      setImmediate(() => this.pump());
    }
  }

  async runScan(folderId) {
    const folder = this.db.getFolder(folderId);
    if (!folder) return;
    const prog = { folderId, phase: 'counting', done: 0, total: 0, found: 0 };
    this.progress.set(folderId, prog);
    const emit = () => this.emit('progress', { ...prog });
    emit();

    if (!(await isDir(folder.path))) {
      this.db.setFolderStatus(folderId, 'offline');
      this.progress.delete(folderId);
      this.emit('progress', { folderId, phase: 'offline' });
      this.emit('changed', { folderId });
      return;
    }
    this.db.setFolderStatus(folderId, 'scanning');

    // Pass 1: list every media file (fast; only directory reads + stat).
    const files = [];
    let lastEmit = 0;
    for await (const f of walk(folder.path)) {
      if (this.cancelled.has(folderId)) return;
      files.push(f);
      if (Date.now() - lastEmit > 300) {
        prog.total = files.length;
        emit();
        lastEmit = Date.now();
      }
    }
    prog.phase = 'reading';
    prog.total = files.length;
    emit();

    // Pass 2: read metadata for new/changed files only.
    // Unchanged files need no database write at all, so a re-scan of a big, unchanged
    // library costs almost nothing. Whatever is left in `known` afterwards is gone from disk.
    const scanId = ++this.scanCounter;
    const known = this.db.folderIndex(folderId);
    const todo = [];
    for (const f of files) {
      const k = known.get(f.path);
      if (k) {
        known.delete(f.path);
        if (k.size === f.size && k.mtime === f.mtime) continue;
      }
      todo.push(f);
    }
    const vanished = [...known.values()].map((r) => r.id);
    known.clear();
    files.length = 0;
    prog.done = prog.total - todo.length;
    emit();

    let batch = [];
    const flush = () => {
      if (!batch.length) return;
      const recs = batch;
      batch = [];
      this.db.tx(() => {
        for (const r of recs) this.db.upsertItem(r, scanId);
      });
      this.emit('changed', { folderId });
    };
    let lastFlush = Date.now();
    await runPool(todo, 4, async (f) => {
      if (this.cancelled.has(folderId)) return;
      const rec = await this.buildRecord(folderId, f);
      if (rec) {
        batch.push(rec);
        prog.found++;
      }
      prog.done++;
      if (Date.now() - lastEmit > 250) {
        emit();
        lastEmit = Date.now();
      }
      if (batch.length >= 200 || Date.now() - lastFlush > 1500) {
        flush();
        lastFlush = Date.now();
      }
    });
    if (this.cancelled.has(folderId)) return;
    flush();
    // Delete in small transactions so clicks are never held up for long.
    for (let i = 0; i < vanished.length; i += 2000) {
      if (this.cancelled.has(folderId)) return;
      this.db.tx(() => this.db.deleteIds(vanished.slice(i, i + 2000)));
      await new Promise((r) => setImmediate(r));
    }
    if (vanished.length) this.db.pruneOrphans();
    this.db.setFolderStatus(folderId, 'ready', { scanned: true });
    this.progress.delete(folderId);
    this.emit('progress', { folderId, phase: 'done', found: prog.found, total: prog.total });
    this.emit('changed', { folderId });
    if (this.getOptions().watch !== false) this.watch(folderId);
  }

  async buildRecord(folderId, f) {
    const kind = this.isWanted(f.path, f.size);
    if (!kind) return null;
    // Parsed in a resource-limited worker thread (see meta-pool.js).
    const meta = await this.meta.read(f.path, f.stat);
    if (!meta.taken) Object.assign(meta, fallbackDate(f.path, f.stat));
    let city = null;
    let country = null;
    if (meta.lat != null && meta.lon != null) {
      const g = reverseGeocode(meta.lat, meta.lon);
      if (g) {
        city = g.city;
        country = g.country;
      }
    }
    return {
      ...meta,
      folderId,
      path: f.path,
      name: path.basename(f.path),
      ext: extOf(f.path),
      kind,
      size: f.size,
      mtime: f.mtime,
      taken: meta.taken || '1970-01-01T00:00:00',
      city,
      country,
      fav: meta.rating >= 4 ? 1 : 0,
    };
  }

  // ---------- watching for changes ----------
  watchAll() {
    if (this.getOptions().watch === false) return;
    for (const f of this.db.listFolders()) if (f.status !== 'offline') this.watch(f.id);
  }

  unwatchAll() {
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
  }

  watch(folderId) {
    if (this.watchers.has(folderId)) return;
    const folder = this.db.getFolder(folderId);
    if (!folder) return;
    try {
      const w = fs.watch(folder.path, { recursive: true }, (_evt, rel) => {
        if (!rel) return;
        const full = path.join(folder.path, rel.toString());
        const back = path.relative(folder.path, full);
        if (back.startsWith('..') || path.isAbsolute(back)) return;
        let set = this.pending.get(folderId);
        if (!set) this.pending.set(folderId, (set = new Set()));
        set.add(full);
        clearTimeout(this['t' + folderId]);
        this['t' + folderId] = setTimeout(() => this.applyChanges(folderId), 2000);
      });
      w.on('error', () => this.unwatch(folderId));
      this.watchers.set(folderId, w);
    } catch {
      /* recursive watching unsupported here: rely on rescans */
    }
  }

  unwatch(folderId) {
    const w = this.watchers.get(folderId);
    if (w) w.close();
    this.watchers.delete(folderId);
  }

  async applyChanges(folderId) {
    const set = this.pending.get(folderId);
    this.pending.delete(folderId);
    if (!set || !set.size) return;
    if (set.size > 500 || this.running?.folderId === folderId) {
      this.scanFolder(folderId);
      return;
    }
    const recs = [];
    const removed = [];
    for (const p of set) {
      let st = null;
      try {
        st = await fs.promises.stat(p);
      } catch {
        removed.push(p);
        continue;
      }
      const lst = await fs.promises.lstat(p).catch(() => null);
      if (!lst || lst.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        // A new or renamed folder: scan its contents.
        for await (const f of walk(p)) {
          const r = await this.buildRecord(folderId, f);
          if (r) recs.push(r);
        }
      } else if (st.isFile() && kindOf(p)) {
        const r = await this.buildRecord(folderId, fileInfo(p, st));
        if (r) recs.push(r);
      }
    }
    const scanId = ++this.scanCounter;
    this.db.tx(() => {
      for (const r of recs) this.db.upsertItem(r, scanId);
      for (const p of removed) {
        if (this.db.deleteItemByPath(p)) continue;
        // A whole subfolder disappeared.
        const prefix = p.endsWith(path.sep) ? p : p + path.sep;
        this.db.db.prepare("DELETE FROM items WHERE folder_id = ? AND substr(path, 1, ?) = ?").run(folderId, prefix.length, prefix);
      }
      this.db.pruneOrphans();
    });
    this.db.setFolderStatus(folderId, 'ready', { scanned: true });
    this.emit('changed', { folderId });
  }
}

function typeGroup(ext) {
  if (['jpg', 'jpeg', 'jpe', 'jfif'].includes(ext)) return 'jpg';
  if (['heic', 'heif', 'avif'].includes(ext)) return 'heic';
  if (['tif', 'tiff'].includes(ext)) return 'tiff';
  if (['dng', 'cr2', 'cr3', 'nef', 'arw', 'orf', 'rw2', 'raf', 'srw', 'pef'].includes(ext)) return 'raw';
  if (['mp4', 'm4v'].includes(ext)) return 'mp4';
  if (['mov'].includes(ext)) return 'mov';
  if (['png', 'gif', 'webp', 'bmp'].includes(ext)) return ext;
  return 'othervideo';
}

function fileInfo(p, st) {
  return { path: p, size: st.size, mtime: Math.floor(st.mtimeMs), stat: st };
}

async function isDir(p) {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

const MAX_DEPTH = 64;

/**
 * Recursively yields media files under `root`, skipping hidden/system folders.
 * Symbolic links and NTFS junctions are never followed (they can point outside the
 * library or form endless loops, e.g. the "GhostTree" trick), depth is capped, and
 * each real directory is visited once.
 */
const STAT_BATCH = 32;

async function* walk(root) {
  const stack = [{ dir: root, depth: 0 }];
  const seen = new Set();
  while (stack.length) {
    const { dir, depth } = stack.pop();
    try {
      const st = await fs.promises.stat(dir, { bigint: true });
      const key = `${st.dev}:${st.ino}`;
      if (st.ino !== 0n && seen.has(key)) continue;
      seen.add(key);
    } catch {
      continue;
    }
    let handle;
    try {
      handle = await fs.promises.opendir(dir);
    } catch {
      continue;
    }
    const media = [];
    for await (const ent of handle) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!shouldSkipDir(ent.name) && depth < MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 });
      } else if (ent.isFile() && kindOf(ent.name)) media.push(full);
    }
    // Size and date of the files in this folder, many at a time (much faster on big
    // folders and network drives than one after the other).
    for (let i = 0; i < media.length; i += STAT_BATCH) {
      const sts = await Promise.all(media.slice(i, i + STAT_BATCH).map((f) => fs.promises.lstat(f).catch(() => null)));
      for (let j = 0; j < sts.length; j++) if (sts[j] && sts[j].isFile()) yield fileInfo(media[i + j], sts[j]);
    }
  }
}

async function runPool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

module.exports = { Scanner, walk, typeGroup, shouldSkipDir };
