'use strict';
// Thumbnail cache.
// - Browser-native photos (JPEG, PNG, WEBP, GIF, BMP, AVIF) are decoded in a hidden,
//   sandboxed Chromium window, never in the privileged main process.
// - Videos: a frame grabbed by the bundled FFmpeg in a separate low-priority process.
// - HEIC, RAW, TIFF use the Windows shell thumbnailer (the same code File Explorer runs
//   on these files), rationed so it never holds up clicks (see os-thumbs.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');
const { shellThumbnail, videoFrame } = require('./os-thumbs');
const { APP_ORIGIN, isTrustedFrame } = require('./security');
const { BROWSER_IMAGE } = require('./metadata');

const MAX_IMAGE_BYTES = 96 * 1024 * 1024;
const JOB_TIMEOUT_MS = 20000;
const IDLE_CLOSE_MS = 30000;
const MAX_DECODE_PIXELS = 120e6;
const MAX_WAITING = 300;
// Each decoder window decodes on one processor core; recognition gets a few of its own.
const BACKGROUND_DECODERS = os.availableParallelism() >= 12 ? 4 : os.availableParallelism() >= 6 ? 2 : 1;
const BACKGROUND_JOBS = BACKGROUND_DECODERS * 2;
const CANCELLED = Symbol('cancelled');

class SandboxedDecoder {
  constructor() {
    this.win = null;
    this.ready = null;
    this.jobs = new Map();
    this.nextId = 1;
    ipcMain.on('thumb:ready', (e) => {
      if (this.isOurs(e)) this.resolveReady?.();
    });
    ipcMain.on('thumb:done', (e, jobId, bytes) => {
      if (!this.isOurs(e)) return;
      const job = this.jobs.get(jobId);
      if (!job) return;
      const buf = bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
      // Accept only a plausible JPEG/PNG of sane size.
      const isJpeg = buf && buf[0] === 0xff && buf[1] === 0xd8;
      const isPng = buf && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      if (!buf || buf.length < 100 || buf.length > MAX_IMAGE_BYTES || !(isJpeg || isPng)) return this.finish(jobId, null);
      this.finish(jobId, buf);
    });
    ipcMain.on('thumb:failed', (e, jobId) => {
      if (this.isOurs(e)) this.finish(jobId, null);
    });
  }

  isOurs(e) {
    return this.win && !this.win.isDestroyed() && e.sender === this.win.webContents && isTrustedFrame(e.senderFrame);
  }

  start() {
    if (this.win && !this.win.isDestroyed()) return this.ready;
    this.win = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'thumb-preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    const restart = () => {
      // The decoder crashed or hung (e.g. on a malicious image): fail its jobs and start fresh.
      for (const id of [...this.jobs.keys()]) this.finish(id, null);
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
      this.win = null;
    };
    this.win.webContents.on('render-process-gone', restart);
    this.win.webContents.on('unresponsive', restart);
    this.win.loadURL(`${APP_ORIGIN}/thumbnailer.html`);
    return this.ready;
  }

  async decode(id, size, format = 'jpeg', quality = 0.84) {
    await this.start();
    const win = this.win;
    if (!win || win.isDestroyed()) return null;
    const jobId = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finish(jobId, null);
        // A job that never returns means the window is stuck: replace it.
        if (this.win === win && !win.isDestroyed()) win.destroy();
        if (this.win === win) this.win = null;
      }, JOB_TIMEOUT_MS);
      this.jobs.set(jobId, { resolve, timer });
      win.webContents.send('thumb:job', { jobId, id, size, format, quality });
    });
  }

  finish(jobId, value) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.delete(jobId);
    clearTimeout(job.timer);
    job.resolve(value);
    // Close the decoder window when it has had nothing to do for a while (frees its
    // process's memory); it is started again on demand.
    clearTimeout(this.idleTimer);
    if (!this.jobs.size) {
      this.idleTimer = setTimeout(() => {
        if (!this.jobs.size && this.win && !this.win.isDestroyed()) this.win.destroy();
        if (!this.jobs.size) this.win = null;
      }, IDLE_CLOSE_MS);
      this.idleTimer.unref?.();
    }
  }

  stop() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
  }
}

class Thumbs {
  constructor(dir, db) {
    this.dir = dir;
    this.db = db;
    fs.mkdirSync(dir, { recursive: true });
    this.previous = null; // an earlier version's thumbnails, see adoptFrom()
    this.inflight = new Map();
    this.active = 0;
    this.waiting = [];
    this.background = { active: 0, waiting: [] }; // for face recognition: in order, never dropped
    this.failed = new Set();
    this.decoder = new SandboxedDecoder();
    this.backgroundDecoders = Array.from({ length: BACKGROUND_DECODERS }, () => new SandboxedDecoder());
  }

  cacheFile(id, mtime, size) {
    return path.join(this.dir, String(id % 256).padStart(3, '0'), `${id}-${mtime}-${size}.jpg`);
  }

  /**
   * Uses the thumbnails an earlier version made: hard links, so they take no extra space and
   * either folder can be deleted without the other. Needed ones first, the rest little by little.
   */
  adoptFrom(dir, finished) {
    this.previous = dir;
    if (!dir) return;
    (async () => {
      const valid = this.db.allIds();
      for (const sub of await fs.promises.readdir(dir).catch(() => [])) {
        if (!/^\d{3}$/.test(sub)) continue;
        for (const f of await fs.promises.readdir(path.join(dir, sub)).catch(() => [])) {
          if (this.previous !== dir || this.stopped) return; // cache cleared, or closing: continues next time
          if (/^\d+-[\d.]+-\d+\.jpg$/.test(f) && valid.has(parseInt(f, 10))) await this.adopt(path.join(this.dir, sub, f));
        }
      }
      this.previous = null;
      finished();
    })().catch((e) => console.error('taking over thumbnails', e));
  }

  async adopt(out) {
    if (!this.previous) return false;
    const from = path.join(this.previous, path.relative(this.dir, out));
    try {
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      await fs.promises.link(from, out).catch((e) => {
        if (e.code === 'EEXIST') return null;
        if (e.code === 'ENOENT') throw e;
        return fs.promises.copyFile(from, out); // another drive, or a file system without links
      });
      return true;
    } catch {
      return false;
    }
  }

  /** @returns {Promise<string|null>} path of a JPEG thumbnail, or null if none can be made. */
  async get(id, size, background = false) {
    const it = this.db.itemPath(id);
    if (!it) return null;
    const out = this.cacheFile(id, it.mtime, size);
    if (this.failed.has(out)) return null;
    try {
      await fs.promises.access(out);
      return out;
    } catch {
      if (await this.adopt(out)) return out;
    }
    if (this.inflight.has(out)) {
      const made = await this.inflight.get(out);
      // The request it joined may have been dropped with the photo grid; recognition still needs it.
      return made || !background || this.failed.has(out) ? made : this.get(id, size, true);
    }
    const p = (background ? this.limitBackground : this.limit).call(this, () => this.make(id, it, out, size, background)).then((ok) => {
      this.inflight.delete(out);
      if (ok === false) this.failed.add(out); // CANCELLED is not a failure: asked again later, it is made
      return ok === true ? out : null;
    });
    this.inflight.set(out, p);
    return p;
  }

  limit(fn) {
    return new Promise((resolve) => {
      const run = async () => {
        this.active++;
        try {
          resolve(await fn());
        } catch {
          resolve(false);
        } finally {
          this.active--;
          const next = this.waiting.pop(); // newest first: what's on screen now
          if (next) next();
        }
      };
      run.cancel = () => resolve(CANCELLED);
      if (this.active < 3) run();
      else {
        this.waiting.push(run);
        // Scrolling fast queues thousands of requests; only the latest ones are still on screen.
        while (this.waiting.length > MAX_WAITING) this.waiting.shift().cancel();
      }
    });
  }

  limitBackground(fn) {
    const b = this.background;
    return new Promise((resolve) => {
      const run = async () => {
        b.active++;
        try {
          resolve(await fn());
        } catch {
          resolve(false);
        } finally {
          b.active--;
          b.waiting.shift()?.();
        }
      };
      if (b.active < BACKGROUND_JOBS) run();
      else b.waiting.push(run);
    });
  }

  /** Drops queued (not yet started) thumbnail jobs, e.g. when the photo grid is left. */
  cancelPending() {
    const n = this.waiting.length;
    for (const run of this.waiting.splice(0)) run.cancel();
    return n;
  }

  async make(id, it, out, size, background = false) {
    let jpeg = null;
    const tooBig = it.width && it.height && it.width * it.height > MAX_DECODE_PIXELS;
    if (it.kind === 'photo' && BROWSER_IMAGE.has(it.ext) && !tooBig) {
      const decoder = background ? this.backgroundDecoders.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a)) : this.decoder;
      jpeg = await decoder.decode(id, size);
    }
    if (!jpeg && it.kind === 'video') jpeg = await videoFrame(it.path, size);
    if (!jpeg) {
      const img = await shellThumbnail(it.path, size);
      if (img) jpeg = img.toJPEG(84);
    }
    if (!jpeg) return false;
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await fs.promises.writeFile(out, jpeg, { mode: 0o600 });
    return true;
  }

  /** Deletes cached thumbnails of items that are no longer in the library (privacy). */
  async prune(validIds) {
    let removed = 0;
    for (const sub of await fs.promises.readdir(this.dir).catch(() => [])) {
      const subdir = path.join(this.dir, sub);
      for (const f of await fs.promises.readdir(subdir).catch(() => [])) {
        const id = parseInt(f, 10);
        if (!validIds.has(id)) {
          await fs.promises.unlink(path.join(subdir, f)).catch(() => {});
          removed++;
        }
      }
    }
    return removed;
  }

  async removeIds(ids) {
    for (const id of ids) {
      const subdir = path.join(this.dir, String(id % 256).padStart(3, '0'));
      for (const f of await fs.promises.readdir(subdir).catch(() => [])) {
        if (f.startsWith(`${id}-`)) await fs.promises.unlink(path.join(subdir, f)).catch(() => {});
      }
    }
  }

  async clear() {
    this.previous = null;
    this.db.setSetting('previousThumbs', null);
    await fs.promises.rm(this.dir, { recursive: true, force: true });
    await fs.promises.mkdir(this.dir, { recursive: true });
    this.failed.clear();
  }

  /** A large PNG/JPEG rendering of a photo for the clipboard, made in the sandbox (or by Windows). */
  async render(id, size = 4096) {
    const it = this.db.itemPath(id);
    if (!it || it.kind !== 'photo') return null;
    const tooBig = it.width && it.height && it.width * it.height > MAX_DECODE_PIXELS;
    if (BROWSER_IMAGE.has(it.ext) && !tooBig) {
      const png = await this.decoder.decode(id, size, 'png');
      if (png) return png;
    }
    const img = await shellThumbnail(it.path, size);
    return img ? img.toPNG() : null;
  }

  stop() {
    this.stopped = true;
    for (const d of [this.decoder, ...this.backgroundDecoders]) d.stop();
  }
}

module.exports = { Thumbs, MAX_DECODE_PIXELS };
