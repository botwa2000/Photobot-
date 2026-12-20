'use strict';
// On-device face recognition and automatic tag suggestions (opt-in).
//
// A hidden, sandboxed window runs the models (see renderer/js/analyzer.js) on each
// photo's thumbnail and returns face boxes, face prints (embeddings) and object
// labels. Everything stays in BoniGallery's local database; nothing leaves the PC.
// Who is who is decided in people-store.js.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { BrowserWindow, ipcMain } = require('electron');
const { APP_ORIGIN, isTrustedFrame } = require('./security');
const { RateMeter } = require('./rate');
const { PeopleStore, FaceSet, similarity, normalize, EMB_LEN, AUTO_MATCH, GROUP_MATCH } = require('./people-store');

const VERSION = 2; // bump to re-analyse everything after model/logic changes
const JOB_TIMEOUT_MS = 60000;
const PARALLEL = 10; // photos in the works at once: loading, finding faces and finding objects overlap
const MAX_FAILURES = 30; // in a row: the analyzer itself can't run here
const CONSOLIDATE_EVERY = 1500; // photos
const CHANGED_EVERY_MS = 60000; // pages reload their lists when this fires, so not for every photo

// COCO object labels → friendly tags. Labels not listed are not used as tags.
const OBJECT_TAGS = {
  bicycle: 'bicycle', car: 'car', motorcycle: 'motorbike', airplane: 'airplane', bus: 'bus', train: 'train', truck: 'truck', boat: 'boat',
  bird: 'bird', cat: 'cat', dog: 'dog', horse: 'horse', sheep: 'sheep', cow: 'cow', elephant: 'elephant', bear: 'bear', zebra: 'zebra', giraffe: 'giraffe',
  umbrella: 'umbrella', frisbee: 'frisbee', skis: 'skiing', snowboard: 'snowboarding', 'sports ball': 'ball', kite: 'kite',
  'baseball bat': 'baseball', skateboard: 'skateboard', surfboard: 'surfing', 'tennis racket': 'tennis',
  'wine glass': 'wine', cup: 'coffee', pizza: 'pizza', cake: 'cake', donut: 'donut', sandwich: 'food', 'hot dog': 'food', banana: 'fruit', apple: 'fruit', orange: 'fruit', broccoli: 'food', carrot: 'food',
  'potted plant': 'plants', 'teddy bear': 'toys', 'traffic light': 'street', 'fire hydrant': 'street', 'stop sign': 'street', bench: 'park',
};

class AnalyzerWindow {
  constructor() {
    this.win = null;
    this.jobs = new Map();
    this.nextId = 1;
    ipcMain.on('ai:ready', (e) => this.isOurs(e) && this.resolveReady?.());
    ipcMain.on('ai:done', (e, jobId, result) => this.isOurs(e) && this.finish(jobId, result));
    ipcMain.on('ai:failed', (e, jobId, reason) => {
      if (this.isOurs(e)) {
        this.lastError = typeof reason === 'string' ? reason.slice(0, 200) : 'failed';
        console.error('face analysis failed:', this.lastError);
        this.finish(jobId, null);
      }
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
        preload: path.join(__dirname, '..', 'preload', 'analyzer-preload.js'),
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
    const restart = (_e, details) => {
      this.lastError = `the analyzer crashed (${details?.reason || 'unknown'})`;
      console.error(this.lastError);
      for (const id of [...this.jobs.keys()]) this.finish(id, null);
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
      this.win = null;
      this.resolveReady?.();
    };
    this.win.webContents.on('render-process-gone', restart);
    this.win.loadURL(`${APP_ORIGIN}/analyzer.html${this.hung ? '?safe' : ''}`);
    return this.ready;
  }

  async analyze(id) {
    await this.start();
    const win = this.win;
    if (!win || win.isDestroyed()) return null;
    const jobId = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.lastError = 'the analyzer stopped responding';
        this.hung = true; // perhaps the graphics driver: use the older, safer way from now on
        console.error(`face analysis timed out on item ${id}`);
        if (this.win === win) this.stop(); // a stuck window fails all its jobs; they are tried again
        else this.finish(jobId, null);
      }, JOB_TIMEOUT_MS);
      this.jobs.set(jobId, { resolve, timer });
      win.webContents.send('ai:job', { jobId, id });
    });
  }

  finish(jobId, value) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobs.delete(jobId);
    clearTimeout(job.timer);
    job.resolve(value);
  }

  stop() {
    for (const id of [...this.jobs.keys()]) this.finish(id, null);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.resolveReady?.(); // nobody waits for a window that is gone
  }
}

/** Checks a result coming back from the analyzer window before storing it. */
function validateResult(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.faces) || !Array.isArray(r.objects)) return null;
  const unit = (x) => Number.isFinite(x) && x >= -0.5 && x <= 1.5;
  const faces = [];
  for (const f of r.faces.slice(0, 50)) {
    if (!f || !Array.isArray(f.box) || f.box.length !== 4 || !f.box.every(unit)) continue;
    const emb = ArrayBuffer.isView(f.emb) && f.emb.length === EMB_LEN ? Float32Array.from(f.emb) : null;
    if (!emb || emb.length !== EMB_LEN || !emb.every(Number.isFinite)) continue;
    const [x, y] = [Math.min(1, Math.max(0, f.box[0])), Math.min(1, Math.max(0, f.box[1]))];
    const [x2, y2] = [Math.min(1, f.box[0] + f.box[2]), Math.min(1, f.box[1] + f.box[3])];
    if (x2 <= x || y2 <= y) continue;
    faces.push({ box: [x, y, x2 - x, y2 - y], score: Number.isFinite(f.score) ? f.score : 0, emb });
  }
  const objects = r.objects.slice(0, 30)
    .filter((o) => o && typeof o.label === 'string' && o.label.length < 40 && Number.isFinite(o.score))
    .map((o) => ({ label: o.label, score: o.score }));
  return { faces, objects };
}

class Recognizer extends EventEmitter {
  constructor(db, getSettings) {
    super();
    this.db = db;
    this.getSettings = getSettings;
    this.raw = db.db;
    this.people = new PeopleStore(db);
    this.window = new AnalyzerWindow();
    this.running = false;
    this.stopRequested = false;
    this.rate = new RateMeter(); // photos per second, timed here (see rate.js)
    this.counts = null;
  }

  // ---------- background analysis ----------
  /** Counting 130,000 photos takes a while, so it is done now and then; `done` is kept up in between. */
  count() {
    if (!this.counts || Date.now() - this.counts.at > (this.running ? 30000 : 1000)) {
      const total = this.raw.prepare("SELECT COUNT(*) AS n FROM items WHERE kind = 'photo'").get().n;
      const done = this.raw.prepare("SELECT COUNT(*) AS n FROM ai_done d JOIN items i ON i.id = d.item_id WHERE d.version = ? AND i.kind = 'photo'").get(VERSION).n;
      this.counts = { total, done, at: Date.now() };
    }
    return this.counts;
  }

  status() {
    const { total, done } = this.count();
    return { enabled: !!this.getSettings().smart, running: this.running, total, done: Math.min(done, total), perSec: this.running ? this.rate.perSec() : 0, error: this.window.lastError || null };
  }

  start() {
    if (this.closed || this.running || !this.getSettings().smart) return;
    this.running = true;
    this.stopRequested = false;
    this.rate.reset();
    this.loop().catch((e) => console.error('recognition', e.message)).finally(() => {
      this.running = false;
      this.counts = null;
      this.emit('progress', this.status());
    });
  }

  stop() {
    this.stopRequested = true;
    this.window.stop();
  }

  /** BoniGallery is closing: nothing may open the hidden window again. */
  close() {
    this.closed = true;
    this.stop();
  }

  async loop() {
    // Photos with names from before a model update first, so known people are known for the rest.
    const todo = this.raw.prepare(`SELECT i.id, EXISTS (SELECT 1 FROM faces f WHERE f.item_id = i.id AND f.how = 'legacy') AS legacy
      FROM items i LEFT JOIN ai_done d ON d.item_id = i.id
      WHERE i.kind = 'photo' AND (d.version IS NULL OR d.version < ?) ORDER BY legacy DESC, i.taken DESC`);
    const tries = new Map();
    const s = { failures: 0, changed: false, lastEmit: 0, lastChanged: Date.now(), since: 0 };
    const run = (ids) => this.runAll(ids.filter((id) => (tries.get(id) || 0) < 2), tries, s);
    let settled = false;
    while (!this.stopRequested && this.getSettings().smart) {
      const rows = todo.all(VERSION).filter((r) => (tries.get(r.id) || 0) < 2);
      if (!rows.length) break;
      if (!settled) {
        await run(rows.filter((r) => r.legacy).map((r) => r.id));
        if (this.stopRequested) break;
        settled = true;
        if (this.people.settleLegacy()) this.emit('changed');
        continue;
      }
      await run(rows.map((r) => r.id));
    }
    if (!this.stopRequested) while (this.people.consolidate());
    this.window.stop();
    this.emit('changed');
  }

  /** Analyses photos, several at a time. */
  async runAll(ids, tries, s) {
    let next = 0;
    const worker = async () => {
      while (next < ids.length && !this.stopRequested && this.getSettings().smart) {
        const id = ids[next++];
        const raw = await this.window.analyze(id);
        if (this.stopRequested) return;
        const res = raw?.unreadable === true ? this.unreadable(id) : validateResult(raw);
        if (res === undefined) {
          tries.set(id, 2); // its drive is not connected: next time
          continue;
        }
        if (!res) {
          // Not marked as done, so it's retried later. Many failures in a row mean the
          // analyzer itself can't run here: pause and report instead of spinning.
          tries.set(id, (tries.get(id) || 0) + 1);
          if (++s.failures >= MAX_FAILURES) {
            this.window.lastError = this.window.lastError || 'analysis failed';
            this.stopRequested = true;
            this.window.stop();
          }
          continue;
        }
        s.failures = 0;
        this.window.lastError = null;
        this.store(id, res);
        this.rate.tick();
        if (this.counts) this.counts.done++;
        s.changed = s.changed || res.faces.length > 0 || res.objects.length > 0;
        if (++s.since >= CONSOLIDATE_EVERY) {
          s.since = 0;
          this.people.consolidate();
        }
        const now = Date.now();
        if (now - s.lastEmit > 1000) {
          s.lastEmit = now;
          this.emit('progress', this.status());
        }
        if (s.changed && now - s.lastChanged > CHANGED_EVERY_MS) {
          s.lastChanged = now;
          s.changed = false;
          this.emit('changed');
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }

  /** A picture that can't be shown has no faces; if its file is missing, it is left for later. */
  unreadable(id) {
    const it = this.db.itemPath(id);
    return it && fs.existsSync(it.path) ? { faces: [], objects: [] } : undefined;
  }

  /** Saves one photo's faces and tags and recognises who is in it. */
  store(itemId, { faces, objects }) {
    const db = this.db;
    if (!db.itemPath(itemId)) return;
    this.people.safely(() => {
      db.st("DELETE FROM item_tags WHERE item_id = ? AND source = 'auto'").run(itemId);
      // Tags from recognised objects.
      const tags = new Set();
      for (const o of objects) {
        const t = OBJECT_TAGS[o.label];
        if (t && o.score >= 0.45) tags.add(t);
      }
      for (const t of tags) db.linkTag(itemId, t, 'auto');
      this.people.storeFaces(itemId, faces);
      db.st('INSERT INTO ai_done(item_id, version) VALUES(?, ?) ON CONFLICT(item_id) DO UPDATE SET version = excluded.version').run(itemId, VERSION);
    });
  }

  /** Removes all face data and automatic tags (privacy). */
  deleteAll() {
    this.stop();
    this.people.deleteAll();
    this.raw.prepare("DELETE FROM item_tags WHERE source = 'auto'").run();
    this.db.pruneOrphans();
    this.counts = null;
  }
}

module.exports = { Recognizer, FaceSet, similarity, normalize, validateResult, OBJECT_TAGS, AUTO_MATCH, GROUP_MATCH, EMB_LEN };
