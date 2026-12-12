'use strict';
// On-device face recognition and automatic tag suggestions (opt-in).
//
// A hidden, sandboxed window runs the models (see renderer/js/analyzer.js) on each
// photo's thumbnail and returns face boxes, face prints (embeddings) and object
// labels. Everything stays in Photobot's local database; nothing leaves the PC.
//
// How people are recognised:
//  1. Seeds: a photo already tagged with exactly one person (by you, or saved in the
//     file by Windows Photo Gallery, Lightroom, Picasa…) that shows exactly one face
//     teaches Photobot that person's face.
//  2. A new face that closely matches a known person is tagged automatically.
//  3. Other faces are grouped with similar faces; you name a group once on the
//     People page and every photo in it is tagged.
const path = require('path');
const { EventEmitter } = require('events');
const { BrowserWindow, ipcMain } = require('electron');
const { APP_ORIGIN, isTrustedFrame } = require('./security');
const { RateMeter } = require('./rate');

const VERSION = 1; // bump to re-analyse everything after model/logic changes
const AUTO_MATCH = 0.65; // similarity to a known person needed to tag automatically (conservative)
const GROUP_MATCH = 0.6; // similarity needed to put unknown faces in the same "Who is this?" group
const JOB_TIMEOUT_MS = 60000;
const EMB_LEN = 1024;

// COCO object labels → friendly tags. Labels not listed are not used as tags.
const OBJECT_TAGS = {
  bicycle: 'bicycle', car: 'car', motorcycle: 'motorbike', airplane: 'airplane', bus: 'bus', train: 'train', truck: 'truck', boat: 'boat',
  bird: 'bird', cat: 'cat', dog: 'dog', horse: 'horse', sheep: 'sheep', cow: 'cow', elephant: 'elephant', bear: 'bear', zebra: 'zebra', giraffe: 'giraffe',
  umbrella: 'umbrella', frisbee: 'frisbee', skis: 'skiing', snowboard: 'snowboarding', 'sports ball': 'ball', kite: 'kite',
  'baseball bat': 'baseball', skateboard: 'skateboard', surfboard: 'surfing', 'tennis racket': 'tennis',
  'wine glass': 'wine', cup: 'coffee', pizza: 'pizza', cake: 'cake', donut: 'donut', sandwich: 'food', 'hot dog': 'food', banana: 'fruit', apple: 'fruit', orange: 'fruit', broccoli: 'food', carrot: 'food',
  'potted plant': 'plants', 'teddy bear': 'toys', 'traffic light': 'street', 'fire hydrant': 'street', 'stop sign': 'street', bench: 'park',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS faces (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  score REAL,
  emb BLOB NOT NULL,
  person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  how TEXT,               -- 'seed' | 'auto' | 'user'
  grp INTEGER,            -- group of similar unknown faces
  rejected TEXT DEFAULT '' -- people this face was confirmed NOT to be (|id|id|)
);
CREATE INDEX IF NOT EXISTS faces_item ON faces(item_id);
CREATE INDEX IF NOT EXISTS faces_person ON faces(person_id);
CREATE INDEX IF NOT EXISTS faces_grp ON faces(grp);
CREATE TABLE IF NOT EXISTS ai_done (item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, version INTEGER NOT NULL);
`;

/** Face print from a database BLOB (copied, so alignment never matters). */
function toVec(blob) {
  const bytes = new Uint8Array(blob);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/**
 * Similarity 0..1 of two face prints, computed exactly like the Human library's own
 * matcher (squared Euclidean distance × 25, square-rooted, mapped from 0.2…0.8 to 0…1).
 */
function similarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  const root = Math.sqrt(25 * sum);
  return Math.max(0, Math.min(1, (1 - root / 100 - 0.2) / 0.6));
}

/**
 * A person or group is remembered as a set of example face prints (different angles,
 * ages, lighting). A new face is compared with those examples, not with an average,
 * which keeps different people from blurring into one "average face".
 */
class FaceSet {
  constructor(max = 40) {
    this.max = max;
    this.list = [];
    this.n = 0;
  }

  add(v) {
    this.n++;
    if (this.list.length < this.max) this.list.push(v);
    else this.list[this.n % this.max] = v; // keep a rolling sample
  }

  /** Mean of the 3 best similarities (or fewer, if there are fewer examples). */
  score(v) {
    const top = [0, 0, 0];
    for (const e of this.list) {
      const s = similarity(v, e);
      if (s > top[2]) {
        top[2] = s;
        top.sort((a, b) => b - a);
      }
    }
    const k = Math.min(3, this.list.length);
    return k ? top.slice(0, k).reduce((a, b) => a + b, 0) / k : 0;
  }
}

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
    };
    this.win.webContents.on('render-process-gone', restart);
    this.win.loadURL(`${APP_ORIGIN}/analyzer.html`);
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
        console.error(`face analysis timed out on item ${id}`);
        this.finish(jobId, null);
        if (this.win === win && !win.isDestroyed()) win.destroy();
        if (this.win === win) this.win = null;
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
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

/** Checks a result coming back from the analyzer window before storing it. */
function validateResult(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.faces) || !Array.isArray(r.objects)) return null;
  const unit = (x) => Number.isFinite(x) && x >= -0.1 && x <= 1.1;
  const faces = [];
  for (const f of r.faces.slice(0, 50)) {
    if (!f || !Array.isArray(f.box) || f.box.length !== 4 || !f.box.every(unit)) continue;
    const emb = ArrayBuffer.isView(f.emb) && f.emb.length === EMB_LEN ? Float32Array.from(f.emb) : null;
    if (!emb || emb.length !== EMB_LEN || !emb.every(Number.isFinite)) continue;
    faces.push({ box: f.box.map((x) => Math.min(1, Math.max(0, x))), score: Number.isFinite(f.score) ? f.score : 0, emb });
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
    this.raw.exec(SCHEMA);
    this.window = new AnalyzerWindow();
    this.running = false;
    this.stopRequested = false;
    this.rate = new RateMeter(); // photos per second, timed here (see rate.js)
    this.people = new Map(); // person_id → FaceSet
    this.groups = new Map(); // grp → FaceSet
    this.nextGroup = 1;
    this.loadModels();
  }

  // ---------- in-memory recognition state ----------
  loadModels() {
    this.people.clear();
    this.groups.clear();
    let maxGrp = 0;
    for (const f of this.raw.prepare('SELECT person_id, grp, emb FROM faces WHERE person_id IS NOT NULL OR grp IS NOT NULL').all()) {
      const v = toVec(f.emb);
      if (f.person_id) {
        if (!this.people.has(f.person_id)) this.people.set(f.person_id, new FaceSet());
        this.people.get(f.person_id).add(v);
      } else if (f.grp) {
        if (!this.groups.has(f.grp)) this.groups.set(f.grp, new FaceSet());
        this.groups.get(f.grp).add(v);
        maxGrp = Math.max(maxGrp, f.grp);
      }
    }
    this.nextGroup = maxGrp + 1;
  }

  best(map, v, skip = () => false) {
    let bestId = null;
    let bestS = -1;
    for (const [id, c] of map) {
      if (skip(id)) continue;
      const s = c.score(v);
      if (s > bestS) {
        bestS = s;
        bestId = id;
      }
    }
    return { id: bestId, s: bestS };
  }

  // ---------- background analysis ----------
  status() {
    const total = this.raw.prepare("SELECT COUNT(*) AS n FROM items WHERE kind = 'photo'").get().n;
    const done = this.raw.prepare("SELECT COUNT(*) AS n FROM ai_done d JOIN items i ON i.id = d.item_id WHERE d.version = ? AND i.kind = 'photo'").get(VERSION).n;
    return { enabled: !!this.getSettings().smart, running: this.running, total, done, perSec: this.running ? this.rate.perSec() : 0, error: this.window.lastError || null };
  }

  start() {
    if (this.running || !this.getSettings().smart) return;
    this.running = true;
    this.stopRequested = false;
    this.rate.reset();
    this.loop().catch((e) => console.error('recognition', e.message)).finally(() => {
      this.running = false;
      this.emit('progress', this.status());
    });
  }

  stop() {
    this.stopRequested = true;
    this.window.stop();
  }

  async loop() {
    const next = this.raw.prepare(`SELECT i.id FROM items i LEFT JOIN ai_done d ON d.item_id = i.id
      WHERE i.kind = 'photo' AND (d.version IS NULL OR d.version < ?) ORDER BY i.taken DESC LIMIT 50`);
    let lastEmit = 0;
    let changed = false;
    let failures = 0;
    while (!this.stopRequested && this.getSettings().smart) {
      const batch = next.all(VERSION);
      if (!batch.length) break;
      for (const { id } of batch) {
        if (this.stopRequested) break;
        const raw = await this.window.analyze(id);
        const res = validateResult(raw);
        if (!res) {
          // Not marked as done, so it's retried later. Many failures in a row mean the
          // analyzer itself can't run here: pause and report instead of spinning.
          if (++failures >= 5) {
            this.window.lastError = this.window.lastError || 'analysis failed';
            this.stopRequested = true;
            break;
          }
          continue;
        }
        failures = 0;
        this.window.lastError = null;
        this.store(id, res);
        this.rate.tick();
        changed = changed || !!(res && (res.faces.length || res.objects.length));
        if (Date.now() - lastEmit > 1000) {
          this.emit('progress', this.status());
          if (changed) this.emit('changed');
          changed = false;
          lastEmit = Date.now();
        }
      }
    }
    this.window.stop();
    this.emit('changed');
  }

  /** Saves one photo's faces and tags and recognises who is in it. */
  store(itemId, { faces, objects }) {
    const db = this.db;
    if (!db.itemPath(itemId)) return;
    db.tx(() => {
      this.raw.prepare('DELETE FROM faces WHERE item_id = ? AND how IS NOT \'user\'').run(itemId);
      this.raw.prepare("DELETE FROM item_tags WHERE item_id = ? AND source = 'auto'").run(itemId);
      // Tags from recognised objects.
      const tags = new Set();
      for (const o of objects) {
        const t = OBJECT_TAGS[o.label];
        if (t && o.score >= 0.45) tags.add(t);
      }
      for (const t of tags) db.linkTag(itemId, t, 'auto');
      // Faces.
      const named = this.raw.prepare(`SELECT p.id, p.name FROM item_people ip JOIN people p ON p.id = ip.person_id
        WHERE ip.item_id = ? AND ip.source IN ('file', 'user')`).all(itemId);
      const ins = this.raw.prepare('INSERT INTO faces(item_id, x, y, w, h, score, emb, person_id, how, grp) VALUES(?,?,?,?,?,?,?,?,?,?)');
      faces.forEach((f) => {
        let personId = null;
        let how = null;
        let grp = null;
        if (faces.length === 1 && named.length === 1) {
          personId = named[0].id; // seed: one face, one known name
          how = 'seed';
        } else {
          const m = this.best(this.people, f.emb);
          if (m.id && m.s >= AUTO_MATCH) {
            personId = m.id;
            how = 'auto';
          }
        }
        if (personId) {
          if (!this.people.has(personId)) this.people.set(personId, new FaceSet());
          this.people.get(personId).add(f.emb);
          if (how === 'auto') db.linkPerson(itemId, this.personName(personId), 'face');
        } else {
          const g = this.best(this.groups, f.emb);
          grp = g.id && g.s >= GROUP_MATCH ? g.id : this.nextGroup++;
          if (!this.groups.has(grp)) this.groups.set(grp, new FaceSet());
          this.groups.get(grp).add(f.emb);
        }
        ins.run(itemId, f.box[0], f.box[1], f.box[2], f.box[3], f.score, Buffer.from(f.emb.buffer), personId, how, grp);
      });
      this.raw.prepare('INSERT INTO ai_done(item_id, version) VALUES(?, ?) ON CONFLICT(item_id) DO UPDATE SET version = excluded.version').run(itemId, VERSION);
    });
  }

  personName(id) {
    return this.raw.prepare('SELECT name FROM people WHERE id = ?').get(id)?.name;
  }

  // ---------- user actions ----------
  /** Unnamed groups of similar faces, biggest first, with a sample face for each. */
  groupsList(limit = 60) {
    return this.raw.prepare(`SELECT grp, COUNT(DISTINCT item_id) AS n,
        (SELECT f2.id FROM faces f2 WHERE f2.grp = f.grp ORDER BY f2.w * f2.h DESC LIMIT 1) AS face
      FROM faces f WHERE person_id IS NULL AND grp IS NOT NULL GROUP BY grp HAVING n >= 2 ORDER BY n DESC LIMIT ?`).all(limit)
      .map((r) => ({ ...r, ...this.faceBox(r.face) }));
  }

  faceBox(faceId) {
    const f = this.raw.prepare('SELECT id, item_id AS itemId, x, y, w, h FROM faces WHERE id = ?').get(faceId);
    return f ? { face: f.id, itemId: f.itemId, box: [f.x, f.y, f.w, f.h] } : {};
  }

  /** Faces in one photo (for the viewer). */
  facesOf(itemId) {
    return this.raw.prepare(`SELECT f.id, f.x, f.y, f.w, f.h, f.how, f.grp, p.name FROM faces f LEFT JOIN people p ON p.id = f.person_id
      WHERE f.item_id = ? ORDER BY f.x`).all(itemId);
  }

  /** Cover face per person, for People page portraits. */
  personFaces() {
    const out = {};
    for (const r of this.raw.prepare(`SELECT p.name, f.id FROM people p JOIN faces f ON f.person_id = p.id
        WHERE f.id = (SELECT f2.id FROM faces f2 WHERE f2.person_id = p.id ORDER BY (f2.how = 'user') DESC, f2.w * f2.h DESC LIMIT 1)`).all()) {
      out[r.name] = this.faceBox(r.id);
    }
    return out;
  }

  /** Names a whole group: every photo in it is tagged with that person. */
  nameGroup(grp, name) {
    const db = this.db;
    db.tx(() => {
      this.raw.prepare('INSERT OR IGNORE INTO people(name) VALUES(?)').run(name);
      const pid = this.raw.prepare('SELECT id FROM people WHERE name = ?').get(name).id;
      const faces = this.raw.prepare('SELECT id, item_id FROM faces WHERE grp = ? AND person_id IS NULL').all(grp);
      for (const f of faces) {
        this.raw.prepare("UPDATE faces SET person_id = ?, how = 'user', grp = NULL WHERE id = ?").run(pid, f.id);
        db.linkPerson(f.item_id, name, 'face');
      }
    });
    this.loadModels();
    this.reassign();
  }

  /** Names a single face (viewer). */
  nameFace(faceId, name) {
    const f = this.raw.prepare('SELECT id, item_id FROM faces WHERE id = ?').get(faceId);
    if (!f) return;
    this.db.tx(() => {
      this.raw.prepare('INSERT OR IGNORE INTO people(name) VALUES(?)').run(name);
      const pid = this.raw.prepare('SELECT id FROM people WHERE name = ?').get(name).id;
      this.raw.prepare("UPDATE faces SET person_id = ?, how = 'user', grp = NULL WHERE id = ?").run(pid, f.id);
      this.db.linkPerson(f.item_id, name, 'face');
    });
    this.loadModels();
    this.reassign();
  }

  /** "That's not them": detaches a face from a person and remembers it. */
  rejectFace(faceId) {
    const f = this.raw.prepare('SELECT id, item_id, person_id FROM faces WHERE id = ?').get(faceId);
    if (!f || !f.person_id) return;
    this.db.tx(() => {
      this.raw.prepare("UPDATE faces SET rejected = rejected || ? || '|', person_id = NULL, how = NULL, grp = ? WHERE id = ?")
        .run(`|${f.person_id}`, this.nextGroup++, f.id);
      const other = this.raw.prepare('SELECT 1 FROM faces WHERE item_id = ? AND person_id = ? LIMIT 1').get(f.item_id, f.person_id);
      if (!other) this.raw.prepare("DELETE FROM item_people WHERE item_id = ? AND person_id = ? AND source = 'face'").run(f.item_id, f.person_id);
    });
    this.db.pruneOrphans();
    this.loadModels();
  }

  /** After you name someone, look again at unnamed faces that now match. */
  reassign() {
    const rows = this.raw.prepare('SELECT id, item_id, emb, rejected FROM faces WHERE person_id IS NULL').all();
    const updates = [];
    for (const r of rows) {
      const v = toVec(r.emb);
      const m = this.best(this.people, v, (pid) => r.rejected.includes(`|${pid}|`));
      if (m.id && m.s >= AUTO_MATCH) updates.push([r, m.id]);
    }
    if (!updates.length) return 0;
    this.db.tx(() => {
      for (const [r, pid] of updates) {
        this.raw.prepare("UPDATE faces SET person_id = ?, how = 'auto', grp = NULL WHERE id = ?").run(pid, r.id);
        this.db.linkPerson(r.item_id, this.personName(pid), 'face');
      }
    });
    this.loadModels();
    return updates.length;
  }

  /** Removes all face data and automatic tags (privacy). */
  deleteAll() {
    this.stop();
    this.db.tx(() => {
      this.raw.exec('DELETE FROM faces; DELETE FROM ai_done;');
      this.raw.prepare("DELETE FROM item_people WHERE source = 'face'").run();
      this.raw.prepare("DELETE FROM item_tags WHERE source = 'auto'").run();
    });
    this.db.pruneOrphans();
    this.loadModels();
  }
}

module.exports = { Recognizer, FaceSet, similarity, normalize, validateResult, OBJECT_TAGS, AUTO_MATCH, GROUP_MATCH };
