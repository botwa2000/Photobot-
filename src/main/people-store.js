'use strict';
// Who is who: stores faces, recognises people, and does everything the People page offers
// (name, merge, split, "not them", hide, undo). No windows or models here, so it is unit
// tested directly (test/unit/people-store.test.js).
//
// How people are recognised:
//  1. Seeds: a photo already tagged with exactly one person (by you, or saved in the file
//     by Windows Photo Gallery, Lightroom, Picasa…) that shows exactly one face teaches
//     BoniGallery that person's face.
//  2. A new face that closely matches a known person is tagged automatically.
//  3. Other faces are grouped with similar faces; you name a group once on the People page.
//  A face goes to whoever it fits best, also if that is a bigger unnamed group: brothers and
//  sisters look alike, and one of them is usually named first.
//  Nobody is in the same photo twice: of two faces that match Anna, only the better one is Anna.
//
// The database is the only truth. The in-memory copy used for matching is kept in step by
// SQL triggers that note every changed face (also when a photo is deleted elsewhere).

const FACE_MODEL = 2; // 1: Human "faceres" (1024 numbers), 2: SFace (128 numbers)
const EMB_LEN = 128;

// Cosine similarities, chosen on a real family library (hard cases: relatives, same scene):
// at 0.60 about 0.4 % of pairs of different people pass; at 0.55 about 2 %.
const AUTO_MATCH = 0.6; // to tag a face as a known person
const GROUP_MATCH = 0.6; // to put unknown faces in the same group
const LEARN_MATCH = 0.7; // an automatically tagged face this sure also becomes an example
const SAME_CLUSTER = 0.5; // average similarity at which two unnamed groups are joined on their own
const SUGGEST_CLUSTER = 0.34; // … and at which BoniGallery asks "Same person?"
const RIVAL_MIN = 8; // unnamed groups with this many faces compete with named people for a face
const MAX_UNDO = 20;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS faces (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  score REAL,
  emb BLOB NOT NULL,
  person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  how TEXT,               -- 'seed' | 'auto' | 'user' | 'legacy' (named with the old model) | 'hidden'
  grp INTEGER,            -- group of similar unknown faces
  rejected TEXT DEFAULT '' -- people this face was confirmed NOT to be (|id|id|)
);
CREATE INDEX IF NOT EXISTS faces_item ON faces(item_id);
CREATE INDEX IF NOT EXISTS faces_person ON faces(person_id);
CREATE INDEX IF NOT EXISTS faces_grp ON faces(grp);
CREATE TABLE IF NOT EXISTS ai_done (item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, version INTEGER NOT NULL);
-- "These two are different people" answers, kept between example faces so they survive renames and merges.
CREATE TABLE IF NOT EXISTS faces_apart (
  a INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  PRIMARY KEY (a, b)
) WITHOUT ROWID;
CREATE TEMP TABLE IF NOT EXISTS face_log (id INTEGER PRIMARY KEY);
CREATE TEMP TRIGGER IF NOT EXISTS face_ins AFTER INSERT ON main.faces BEGIN INSERT OR IGNORE INTO face_log VALUES (new.id); END;
CREATE TEMP TRIGGER IF NOT EXISTS face_upd AFTER UPDATE ON main.faces BEGIN INSERT OR IGNORE INTO face_log VALUES (new.id); END;
CREATE TEMP TRIGGER IF NOT EXISTS face_del AFTER DELETE ON main.faces BEGIN INSERT OR IGNORE INTO face_log VALUES (old.id); END;
`;

const ROW = 'f.id, f.item_id AS item, f.x, f.y, f.w, f.h, f.score, f.person_id AS person, f.how, f.grp, f.rejected, f.emb';

/** Face print from a database BLOB (copied, so alignment never matters); null if from another model. */
function toVec(blob) {
  if (blob.byteLength !== EMB_LEN * 4) return null;
  const bytes = new Uint8Array(blob);
  return new Float32Array(bytes.buffer, 0, EMB_LEN);
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Cosine similarity of two normalized face prints (1 = identical). */
function similarity(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function iou(a, b) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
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

  /** Mean of the 3 best similarities (or fewer, if there are fewer examples). `others`: skip v itself and copies of it. */
  score(v, others = false) {
    let a = -1;
    let b = -1;
    let c = -1;
    for (const e of this.list) {
      const s = similarity(v, e);
      if (others && s > 0.97) continue;
      if (s > a) {
        c = b;
        b = a;
        a = s;
      } else if (s > b) {
        c = b;
        b = s;
      } else if (s > c) c = s;
    }
    if (a === -1) return 0;
    return b === -1 ? a : c === -1 ? (a + b) / 2 : (a + b + c) / 3;
  }

  /** Average of the examples. The dot product of two of these is the average similarity of all pairs. */
  mean() {
    const m = new Float32Array(EMB_LEN);
    for (const v of this.list) for (let i = 0; i < EMB_LEN; i++) m[i] += v[i] / this.list.length;
    return m;
  }
}

const isSure = (f) => f.how === 'user' || f.how === 'seed';

class PeopleStore {
  constructor(db) {
    this.db = db;
    this.raw = db.db;
    this.raw.exec(SCHEMA);
    this.undoStack = [];
    this.migrate();
    this.load();
  }

  st(sql) {
    return this.db.st(sql);
  }

  /** The old model's automatic matches are dropped; names you gave are kept and re-checked (settleLegacy). */
  migrate() {
    if (this.db.getSetting('faceModel', 1) === FACE_MODEL) return;
    this.db.tx(() => {
      this.raw.exec(`
        DELETE FROM faces WHERE how IS NOT 'user' OR person_id IS NULL;
        UPDATE faces SET how = 'legacy', grp = NULL;
        DELETE FROM item_people WHERE source = 'face'
          AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.item_id = item_people.item_id AND f.person_id = item_people.person_id);
      `);
      this.db.pruneOrphans();
      this.db.setSetting('faceModel', FACE_MODEL);
    });
  }

  // ---------- in-memory copy ----------
  load() {
    this.faces = new Map(); // face id → {id, item, box, size, person, how, grp, rejected, v}
    this.byPerson = new Map(); // person id → Set of face ids
    this.byGroup = new Map();
    this.people = new Map(); // person id → FaceSet
    this.groups = new Map();
    this.nextGroup = 1;
    // The statement needs a reference (st keeps one): Node may otherwise collect it half-way through.
    for (const r of this.st(`SELECT ${ROW} FROM faces f`).iterate()) this.put(r);
    this.raw.exec('DELETE FROM temp.face_log');
    for (const id of this.byPerson.keys()) this.rebuild('person', id);
    for (const id of this.byGroup.keys()) this.rebuild('group', id);
  }

  put(r) {
    const v = toVec(r.emb);
    const f = { id: r.id, item: r.item, box: [r.x, r.y, r.w, r.h], size: r.w * r.h, person: r.person, how: r.how, grp: r.grp, rejected: r.rejected || '', v };
    this.faces.set(f.id, f);
    const add = (map, key) => {
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(f.id);
    };
    if (f.person) add(this.byPerson, f.person);
    else if (f.grp) add(this.byGroup, f.grp);
    if (f.grp >= this.nextGroup) this.nextGroup = f.grp + 1;
    return f;
  }

  drop(id) {
    const f = this.faces.get(id);
    if (!f) return null;
    this.faces.delete(id);
    const [map, key] = f.person ? [this.byPerson, f.person] : [this.byGroup, f.grp];
    const set = map.get(key);
    if (set) {
      set.delete(id);
      if (!set.size) map.delete(key);
    }
    return f;
  }

  /** Brings the in-memory copy in line with everything that changed in the database. */
  sync() {
    const ids = this.st('SELECT id FROM temp.face_log').all();
    if (!ids.length) return;
    this.raw.exec('DELETE FROM temp.face_log');
    const get = this.st(`SELECT ${ROW} FROM faces f WHERE f.id = ?`);
    const stale = { person: new Set(), group: new Set() };
    const note = (f) => {
      if (f?.person) stale.person.add(f.person);
      else if (f?.grp) stale.group.add(f.grp);
    };
    for (const { id } of ids) {
      note(this.drop(id));
      const r = get.get(id);
      if (r) note(this.put(r));
    }
    for (const p of stale.person) this.rebuild('person', p);
    for (const g of stale.group) this.rebuild('group', g);
  }

  /** Example faces of a person/group: confirmed ones first, spread evenly if there are many. */
  rebuild(kind, id) {
    const [index, sets] = kind === 'person' ? [this.byPerson, this.people] : [this.byGroup, this.groups];
    const members = index.get(id);
    if (!members) {
      sets.delete(id);
      return;
    }
    const all = [...members].map((x) => this.faces.get(x)).filter((f) => f.v);
    const sure = all.filter(isSure);
    const pickFrom = kind === 'person' && sure.length ? sure : all;
    const set = new FaceSet();
    const step = Math.max(1, pickFrom.length / set.max);
    for (let i = 0; i < pickFrom.length && set.list.length < set.max; i += step) set.add(pickFrom[Math.floor(i)].v);
    if (pickFrom === sure && set.list.length < set.max && all.length > sure.length) {
      // Few confirmed faces: very sure automatic matches help (as they do while analysing).
      const auto = all.filter((f) => !isSure(f));
      const skip = Math.max(1, auto.length / 400);
      for (let i = 0; i < auto.length && set.list.length < set.max; i += skip) {
        const v = auto[Math.floor(i)].v;
        if (set.score(v) >= LEARN_MATCH) set.add(v);
      }
    }
    set.n = set.list.length;
    if (set.list.length) sets.set(id, set);
    else sets.delete(id);
  }

  learn(sets, id, v) {
    if (!sets.has(id)) sets.set(id, new FaceSet());
    sets.get(id).add(v);
  }

  /** One transaction; if it fails, the in-memory copy is read again from the database. */
  safely(fn) {
    try {
      return this.db.tx(fn);
    } catch (e) {
      this.load();
      throw e;
    }
  }

  /** Bigger unnamed groups; with a person, only those that look like them (the others never win). */
  rivals(pid = null) {
    const mean = pid && this.people.get(pid)?.mean();
    const out = [];
    for (const [g, members] of this.byGroup) {
      const set = members.size >= RIVAL_MIN && this.groups.get(g);
      if (set && (!mean || similarity(set.mean(), mean) >= 0.25)) out.push([g, set]);
    }
    return out;
  }

  /** How well the best of those groups fits a face. */
  rivalScore(v, rivals) {
    let best = 0;
    for (const [, set] of rivals) best = Math.max(best, set.score(v, true));
    return best;
  }

  // ---------- storing what the analyzer found ----------
  /**
   * Gives each face of one photo its best owner, best match first, so that nobody is in
   * the photo twice. faces: [{v, rejected?}]; taken: ids already used. → Map(index → {id, s})
   */
  assign(faces, sets, min, taken = new Set()) {
    const cand = [];
    faces.forEach((f, i) => {
      for (const [id, set] of sets) {
        if (taken.has(id) || f.rejected?.includes(`|${id}|`)) continue;
        const s = set.score(f.v);
        if (s >= min) cand.push({ i, id, s });
      }
    });
    cand.sort((a, b) => b.s - a.s);
    const out = new Map();
    const used = new Set(taken);
    for (const c of cand) {
      if (out.has(c.i) || used.has(c.id)) continue;
      out.set(c.i, c);
      used.add(c.id);
    }
    return out;
  }

  /** Saves one photo's faces and recognises who is in it. Returns true if anybody was found. */
  storeFaces(itemId, found) {
    this.sync();
    const old = this.st('SELECT id, x, y, w, h, person_id AS person, how, rejected FROM faces WHERE item_id = ?').all(itemId);
    const named = this.st(`SELECT p.id FROM item_people ip JOIN people p ON p.id = ip.person_id
      WHERE ip.item_id = ? AND ip.source IN ('file', 'user')`).all(itemId);
    const faces = found.map((f) => ({ box: f.box, score: f.score, v: normalize(f.emb), person: null, how: null, grp: null, rejected: '' }));
    const taken = new Set();
    // What you said about a face earlier stays with the face at the same spot.
    for (const o of old) {
      if (!['user', 'legacy', 'hidden'].includes(o.how) && !o.rejected) continue;
      let best = null;
      let bestIou = 0.3;
      for (const f of faces) {
        const s = f.kept ? 0 : iou(f.box, [o.x, o.y, o.w, o.h]);
        if (s > bestIou) {
          bestIou = s;
          best = f;
        }
      }
      if (!best) continue;
      best.kept = true;
      best.rejected = o.rejected || '';
      if (o.person && o.how !== 'auto' && !taken.has(o.person)) {
        best.person = o.person;
        best.how = o.how;
        taken.add(o.person);
      }
    }
    if (faces.length === 1 && named.length === 1 && !faces[0].person) {
      faces[0].person = named[0].id; // seed: one face, one known name
      faces[0].how = 'seed';
      taken.add(named[0].id);
    }
    const open = faces.filter((f) => !f.person);
    const rivals = open.length && this.people.size ? this.rivals() : [];
    for (const [i, m] of this.assign(open, this.people, AUTO_MATCH, taken)) {
      if (this.rivalScore(open[i].v, rivals) > m.s) continue;
      open[i].person = m.id;
      open[i].how = 'auto';
      open[i].s = m.s;
    }
    const unknown = open.filter((f) => !f.person);
    const groups = this.assign(unknown, this.groups, GROUP_MATCH);
    unknown.forEach((f, i) => {
      f.grp = groups.has(i) ? groups.get(i).id : this.nextGroup++;
      // Faces like the ones you hid stay hidden.
      const first = this.byGroup.get(f.grp)?.values().next().value;
      if (first && this.faces.get(first).how === 'hidden') f.how = 'hidden';
    });
    const ins = this.st('INSERT INTO faces(item_id, x, y, w, h, score, emb, person_id, how, grp, rejected) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    this.st('DELETE FROM faces WHERE item_id = ?').run(itemId);
    this.raw.exec('DELETE FROM temp.face_log');
    for (const o of old) {
      const was = this.drop(o.id);
      if (was?.person) this.rebuild('person', was.person);
      else if (was?.grp) this.rebuild('group', was.grp);
    }
    for (const f of faces) {
      const emb = Buffer.from(f.v.buffer, f.v.byteOffset, f.v.byteLength);
      const id = Number(ins.run(itemId, ...f.box, f.score, emb, f.person, f.how, f.grp, f.rejected).lastInsertRowid);
      this.put({ id, item: itemId, x: f.box[0], y: f.box[1], w: f.box[2], h: f.box[3], person: f.person, how: f.how, grp: f.grp, rejected: f.rejected, emb });
      if (!f.person) this.learn(this.groups, f.grp, f.v);
      else if (isSure(f) || f.s >= LEARN_MATCH) this.learn(this.people, f.person, f.v);
    }
    this.raw.exec('DELETE FROM temp.face_log');
    this.relink([itemId]);
    return faces.length > 0;
  }

  /** Makes "who is in this photo" match its faces (only links that came from faces are touched). */
  relink(itemIds) {
    const add = this.st(`INSERT OR IGNORE INTO item_people(item_id, person_id, source)
      SELECT DISTINCT item_id, person_id, 'face' FROM faces WHERE item_id = ? AND person_id IS NOT NULL`);
    const del = this.st(`DELETE FROM item_people WHERE item_id = ? AND source = 'face'
      AND person_id NOT IN (SELECT person_id FROM faces WHERE item_id = item_people.item_id AND person_id IS NOT NULL)`);
    for (const id of itemIds) {
      del.run(id);
      add.run(id);
    }
  }

  // ---------- improving groups in the background ----------
  itemsOf(kind, id) {
    const set = (kind === 'person' ? this.byPerson : this.byGroup).get(id);
    const out = new Set();
    for (const f of set || []) out.add(this.faces.get(f).item);
    return out;
  }

  /** In how many photos both appear (the same person can't). */
  together(a, b) {
    const x = (a.items ||= this.itemsOf(a.kind, a.id));
    const y = (b.items ||= this.itemsOf(b.kind, b.id));
    const [small, big] = x.size < y.size ? [x, y] : [y, x];
    let n = 0;
    for (const i of small) if (big.has(i)) n++;
    return n;
  }

  clusters({ people = true, minFaces = 2 } = {}) {
    const out = [];
    const list = (kind, index, sets) => {
      for (const [id, members] of index) {
        if (kind === 'group' && (members.size < minFaces || this.isHidden(id))) continue;
        const set = sets.get(id);
        if (set) out.push({ kind, id, n: members.size, mean: set.mean() });
      }
    };
    if (people) list('person', this.byPerson, this.people);
    list('group', this.byGroup, this.groups);
    return out;
  }

  apartKeys() {
    const key = (id) => {
      const f = this.faces.get(id);
      return f ? (f.person ? `p${f.person}` : `g${f.grp}`) : null;
    };
    const out = new Set();
    for (const { a, b } of this.st('SELECT a, b FROM faces_apart').all()) {
      out.add(`${key(a)}/${key(b)}`);
      out.add(`${key(b)}/${key(a)}`);
    }
    return out;
  }

  keyOf(c) {
    return `${c.kind === 'person' ? 'p' : 'g'}${c.id}`;
  }

  /** Pairs of people/groups that look alike, most alike first. */
  alikePairs(clusters, min) {
    const apart = this.apartKeys();
    const pairs = [];
    for (let i = 0; i < clusters.length; i++) {
      for (let j = 0; j < i; j++) {
        const s = similarity(clusters[i].mean, clusters[j].mean);
        if (s >= min && !apart.has(`${this.keyOf(clusters[i])}/${this.keyOf(clusters[j])}`)) pairs.push({ a: clusters[j], b: clusters[i], s });
      }
    }
    return pairs.sort((x, y) => y.s - x.s);
  }

  /** Joins unnamed groups that are clearly the same person, so you aren't asked twice. */
  consolidate() {
    this.sync();
    // The biggest groups are enough: small ones follow as they grow.
    const list = this.clusters({ people: false }).sort((a, b) => b.n - a.n).slice(0, 1500);
    let joined = 0;
    const gone = new Set();
    this.db.tx(() => {
      for (const { a, b } of this.alikePairs(list, SAME_CLUSTER)) {
        if (gone.has(a.id) || gone.has(b.id) || this.together(a, b)) continue;
        const [into, from] = a.n >= b.n ? [a, b] : [b, a];
        this.st('UPDATE faces SET grp = ? WHERE grp = ? AND person_id IS NULL').run(into.id, from.id);
        gone.add(from.id);
        gone.add(into.id); // its average changed: look at it again next time
        this.sync();
        joined++;
      }
      // Groups have grown since: some automatic matches may fit one of them better.
      for (const pid of [...this.byPerson.keys()]) this.recheck(pid);
    });
    return joined;
  }

  /** "Same person?" questions for the People page. */
  suggestions(limit = 12) {
    this.sync();
    const list = this.clusters({ minFaces: 3 }).sort((a, b) => (a.kind === b.kind ? b.n - a.n : a.kind === 'person' ? -1 : 1)).slice(0, 400);
    const out = [];
    const asked = new Map();
    for (const { a, b, s } of this.alikePairs(list, SUGGEST_CLUSTER)) {
      if (out.length >= limit) break;
      // At most two questions about the same face at a time.
      if ((asked.get(a) || 0) >= 2 || (asked.get(b) || 0) >= 2) continue;
      if (this.together(a, b) > Math.min(a.n, b.n) * 0.03) continue;
      asked.set(a, (asked.get(a) || 0) + 1);
      asked.set(b, (asked.get(b) || 0) + 1);
      const side = (c) => ({ kind: c.kind, id: c.id, n: this.itemsOf(c.kind, c.id).size, name: c.kind === 'person' ? this.personName(c.id) : null, faces: this.samples(c.kind, c.id, 3) });
      const [first, second] = a.kind === 'person' || (b.kind !== 'person' && a.n >= b.n) ? [a, b] : [b, a];
      out.push({ a: side(first), b: side(second), s: Math.round(s * 100) / 100 });
    }
    return out;
  }

  /**
   * After an update to a better model: names given with the old one covered whole groups
   * that could be mixed up. Keeps the faces that really look alike; the others become
   * unnamed groups again (and may come back as "Same person?" questions).
   */
  settleLegacy() {
    this.sync();
    const people = this.st("SELECT DISTINCT person_id AS id FROM faces WHERE how = 'legacy' AND person_id IS NOT NULL").all();
    if (!people.length) return false;
    this.db.tx(() => {
      for (const { id } of people) {
        const mine = [...(this.byPerson.get(id) || [])].map((x) => this.faces.get(x)).filter((f) => f.how === 'legacy' && f.v)
          .sort((a, b) => b.size - a.size); // clear faces first
        const parts = [];
        for (const f of mine) {
          let best = null;
          let bestS = GROUP_MATCH;
          for (const p of parts) {
            const s = p.set.score(f.v);
            if (s > bestS) {
              bestS = s;
              best = p;
            }
          }
          if (!best) parts.push((best = { set: new FaceSet(), faces: [] }));
          best.set.add(f.v);
          best.faces.push(f);
        }
        parts.sort((a, b) => b.faces.length - a.faces.length);
        const main = parts[0]?.set.mean();
        for (const p of parts) {
          const keep = mine.length <= 3 || p === parts[0] || similarity(p.set.mean(), main) >= SAME_CLUSTER;
          const grp = keep ? null : this.nextGroup++;
          for (const f of p.faces) {
            if (keep) this.st("UPDATE faces SET how = 'user' WHERE id = ?").run(f.id);
            else this.st('UPDATE faces SET how = NULL, person_id = NULL, grp = ? WHERE id = ?').run(grp, f.id);
          }
        }
        this.relink(new Set(mine.map((f) => f.item)));
      }
      this.sync();
      for (const { id } of people) this.reassign(id);
      this.db.pruneOrphans();
    });
    this.sync();
    return true;
  }

  // ---------- what the pages show ----------
  personName(id) {
    return this.st('SELECT name FROM people WHERE id = ?').get(id)?.name;
  }

  personId(name) {
    return this.st('SELECT id FROM people WHERE name = ?').get(name)?.id ?? null;
  }

  faceInfo(f) {
    return { face: f.id, itemId: f.item, box: f.box };
  }

  /** A few clear faces of a person/group, biggest first, from different photos. */
  samples(kind, id, n) {
    const faces = [...((kind === 'person' ? this.byPerson : this.byGroup).get(id) || [])].map((x) => this.faces.get(x));
    const set = (kind === 'person' ? this.people : this.groups).get(id);
    const mean = set?.mean();
    const rank = (f) => Math.min(f.size, 0.06) * 8 + (mean && f.v ? similarity(f.v, mean) : 0) + (isSure(f) ? 0.1 : 0);
    const top = [];
    for (const f of faces) {
      const r = rank(f);
      if (top.length < n || r > top[top.length - 1].r) {
        top.push({ f, r });
        top.sort((a, b) => b.r - a.r);
        if (top.length > n) top.pop();
      }
    }
    return top.map((t) => this.faceInfo(t.f));
  }

  isHidden(grp) {
    const first = this.byGroup.get(grp)?.values().next().value;
    return first !== undefined && this.faces.get(first).how === 'hidden';
  }

  /** Unnamed groups of similar faces, biggest first, with a sample face for each. */
  groupsList({ limit = 60, hidden = false } = {}) {
    this.sync();
    const out = [];
    for (const [grp, members] of this.byGroup) {
      if (members.size < 2 || this.isHidden(grp) !== hidden) continue;
      const n = this.itemsOf('group', grp).size;
      if (n >= 2) out.push({ grp, n });
    }
    return out.sort((a, b) => b.n - a.n).slice(0, limit).map((g) => ({ ...g, ...this.samples('group', g.grp, 1)[0] }));
  }

  hiddenCount() {
    let n = 0;
    for (const [grp, members] of this.byGroup) if (members.size >= 2 && this.isHidden(grp)) n++;
    return n;
  }

  /** Everybody with a name: id, name, number of photos, cover photo, cover face. */
  peopleList() {
    this.sync();
    return this.db.people().map((p) => ({ ...p, faces: this.byPerson.get(p.id)?.size || 0, portrait: this.samples('person', p.id, 1)[0] || null }));
  }

  /** Faces in one photo (for the viewer). */
  facesOf(itemId) {
    return this.st(`SELECT f.id, f.x, f.y, f.w, f.h, f.how, f.grp, p.name FROM faces f LEFT JOIN people p ON p.id = f.person_id
      WHERE f.item_id = ? ORDER BY f.x`).all(itemId);
  }

  /** All faces of a person or group for the review page; `sure` is how well each fits (0..1). */
  clusterFaces(kind, id, max = 20000) {
    this.sync();
    const members = (kind === 'person' ? this.byPerson : this.byGroup).get(id);
    if (!members) return null;
    const set = (kind === 'person' ? this.people : this.groups).get(id);
    const taken = new Map(this.st(`SELECT i.id, i.taken FROM items i WHERE i.id IN (SELECT item_id FROM faces WHERE ${kind === 'person' ? 'person_id' : 'grp'} = ?)`).all(id).map((r) => [r.id, r.taken]));
    const faces = [...members].slice(0, max).map((x) => {
      const f = this.faces.get(x);
      return { ...this.faceInfo(f), taken: taken.get(f.item) || '', sure: f.v && set ? Math.round(set.score(f.v) * 1000) / 1000 : 0, confirmed: isSure(f) };
    });
    return { kind, id, name: kind === 'person' ? this.personName(id) : null, total: members.size, photos: this.itemsOf(kind, id).size, faces };
  }

  /** Other faces of the same person/group that look more like the picked ones than like the rest. */
  similarFaces(kind, id, picked) {
    this.sync();
    const all = [...((kind === 'person' ? this.byPerson : this.byGroup).get(id) || [])].map((x) => this.faces.get(x)).filter((f) => f.v);
    const chosen = new Set(picked);
    const sel = all.filter((f) => chosen.has(f.id));
    const rest = all.filter((f) => !chosen.has(f.id));
    if (!sel.length || !rest.length) return [];
    const yes = new FaceSet();
    for (const f of sel) yes.add(f.v);
    // Two rounds: the first finds sure ones, the second compares with what is really left over.
    let out = new Set();
    for (let round = 0; round < 2; round++) {
      const no = new FaceSet(60);
      const others = rest.filter((f) => !out.has(f.id));
      const step = Math.max(1, others.length / 60);
      for (let i = 0; i < others.length; i += step) no.add(others[Math.floor(i)].v);
      const noMean = normalize(no.mean());
      const yesMean = normalize(yes.mean());
      out = new Set(rest.filter((f) => yes.score(f.v) >= 0.5 && similarity(f.v, yesMean) > similarity(f.v, noMean)).map((f) => f.id));
    }
    return [...out];
  }

  // ---------- what you can do ----------
  /** Runs one user action as a single step that can be undone. */
  act(label, fn) {
    this.sync();
    const faces = new Map();
    for (const f of this.faces.values()) faces.set(f.id, [f.person, f.how, f.grp, f.rejected]);
    this.raw.exec(`DROP TABLE IF EXISTS temp.was_ip; DROP TABLE IF EXISTS temp.was_people; DROP TABLE IF EXISTS temp.was_apart;
      CREATE TEMP TABLE was_ip AS SELECT item_id, person_id, source FROM item_people;
      CREATE TEMP TABLE was_people AS SELECT id, name FROM people;
      CREATE TEMP TABLE was_apart AS SELECT a, b FROM faces_apart;`);
    const result = this.safely(() => {
      const r = fn();
      this.sync();
      this.db.pruneOrphans();
      return r;
    });
    this.sync();
    const ip = 'SELECT item_id, person_id, source FROM';
    const step = {
      id: (this.lastUndo = (this.lastUndo || 0) + 1),
      label,
      faces: [...this.faces.values()].filter((f) => {
        const w = faces.get(f.id);
        return w && (w[0] !== f.person || w[1] !== f.how || w[2] !== f.grp || w[3] !== f.rejected);
      }).map((f) => [f.id, ...faces.get(f.id)]),
      linksAdded: this.raw.prepare(`${ip} item_people EXCEPT ${ip} temp.was_ip`).all(),
      linksGone: this.raw.prepare(`${ip} temp.was_ip EXCEPT ${ip} item_people`).all(),
      peopleGone: this.raw.prepare('SELECT id, name FROM temp.was_people EXCEPT SELECT id, name FROM people').all(),
      apartAdded: this.raw.prepare('SELECT a, b FROM faces_apart EXCEPT SELECT a, b FROM temp.was_apart').all(),
    };
    this.raw.exec('DROP TABLE temp.was_ip; DROP TABLE temp.was_people; DROP TABLE temp.was_apart;');
    this.undoStack.push(step);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    return { undo: step.id, ...result };
  }

  /** Takes back the newest action (only the newest: later steps build on earlier ones). */
  undo(id) {
    const step = this.undoStack[this.undoStack.length - 1];
    if (!step || step.id !== id) return false;
    this.undoStack.pop();
    this.db.tx(() => {
      const person = this.st('INSERT INTO people(id, name) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name');
      for (const p of step.peopleGone) person.run(p.id, p.name);
      for (const l of step.linksAdded) this.st('DELETE FROM item_people WHERE item_id = ? AND person_id = ?').run(l.item_id, l.person_id);
      for (const l of step.linksGone) {
        this.st('INSERT OR REPLACE INTO item_people(item_id, person_id, source) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM items WHERE id = ?)')
          .run(l.item_id, l.person_id, l.source, l.item_id);
      }
      for (const [fid, p, how, grp, rejected] of step.faces) this.st('UPDATE faces SET person_id = ?, how = ?, grp = ?, rejected = ? WHERE id = ?').run(p, how, grp, rejected, fid);
      for (const a of step.apartAdded) this.st('DELETE FROM faces_apart WHERE a = ? AND b = ?').run(a.a, a.b);
      this.db.pruneOrphans();
    });
    this.sync();
    return true;
  }

  ensurePerson(name) {
    this.st('INSERT OR IGNORE INTO people(name) VALUES(?)').run(name);
    return this.personId(name);
  }

  /** People you named by their faces, and whether this name would be another one. */
  namedPeople() {
    return this.st("SELECT count(DISTINCT person_id) AS n FROM faces WHERE how = 'user' AND person_id IS NOT NULL").get().n;
  }
  isNamed(name) {
    return !!this.st("SELECT 1 FROM faces f JOIN people p ON p.id = f.person_id WHERE p.name = ? AND f.how = 'user' LIMIT 1").get(name);
  }

  /** Confirms faces as a person (you said so). */
  giveFaces(ids, pid) {
    const items = new Set();
    const up = this.st("UPDATE faces SET person_id = ?, how = 'user', grp = NULL, rejected = replace(rejected, ?, '') WHERE id = ?");
    for (const id of ids) {
      const f = this.faces.get(id);
      if (!f) continue;
      items.add(f.item);
      up.run(pid, `|${pid}|`, id);
    }
    this.relink(items);
    this.sync();
    return items.size;
  }

  /** Renames a person; if the new name is someone else's, the two become one person. */
  rename(from, to) {
    const pid = this.personId(from);
    if (!pid) return { photos: 0 };
    const other = this.personId(to);
    if (other && other !== pid) return this.merge([{ kind: 'person', id: other }, { kind: 'person', id: pid }], to);
    return this.act('rename', () => {
      this.st('UPDATE people SET name = ? WHERE id = ?').run(to, pid);
      return { name: to };
    });
  }

  /** Names a whole group: every photo in it is tagged with that person. */
  nameGroup(grp, name) {
    return this.act('name', () => {
      const ids = [...(this.byGroup.get(grp) || [])];
      if (!ids.length) return { photos: 0 };
      const pid = this.ensurePerson(name);
      const photos = this.giveFaces(ids, pid);
      return { photos, found: this.reassign(pid) };
    });
  }

  /**
   * Makes several people and/or unnamed groups one person. `name` may be one of theirs,
   * a new name, or null to join unnamed groups without naming them yet.
   */
  merge(parts, name) {
    return this.act('merge', () => {
      const people = [...new Set(parts.filter((p) => p.kind === 'person').map((p) => p.id))].filter((id) => this.personName(id));
      const groups = [...new Set(parts.filter((p) => p.kind === 'group').map((p) => p.id))].filter((id) => this.byGroup.has(id));
      if (people.length + groups.length < 1) return { photos: 0 };
      if (!name && !people.length) {
        for (const g of groups.slice(1)) this.st('UPDATE faces SET grp = ? WHERE grp = ? AND person_id IS NULL').run(groups[0], g);
        this.sync();
        return { photos: this.itemsOf('group', groups[0]).size };
      }
      const keepName = name || this.personName(people[0]);
      let into = this.personId(keepName);
      if (!into && people.length) {
        // A new name for an existing person: rename the first one and merge into it.
        into = people[0];
        this.st('UPDATE people SET name = ? WHERE id = ?').run(keepName, into);
      } else if (!into) into = this.ensurePerson(keepName);
      for (const g of groups) this.giveFaces([...(this.byGroup.get(g) || [])], into);
      for (const p of people) {
        if (p === into) continue;
        // Earlier "not Anna" answers about either name keep their meaning for the merged person.
        this.st("UPDATE faces SET rejected = replace(rejected, ?, ?) WHERE rejected LIKE ? AND (person_id IS NULL OR person_id <> ?)").run(`|${p}|`, `|${into}|`, `%|${p}|%`, into);
        this.st('UPDATE faces SET person_id = ? WHERE person_id = ?').run(into, p);
        this.st('INSERT OR IGNORE INTO item_people(item_id, person_id, source) SELECT item_id, ?, source FROM item_people WHERE person_id = ?').run(into, p);
        this.st('DELETE FROM people WHERE id = ?').run(p);
      }
      this.sync();
      return { name: this.personName(into), photos: this.itemsOf('person', into).size, found: this.reassign(into) };
    });
  }

  /** Splits: moves faces to someone else (existing or new name). */
  moveFaces(ids, name) {
    return this.act('move', () => {
      const target = this.ensurePerson(name);
      const from = new Set();
      for (const id of ids) {
        const f = this.faces.get(id);
        if (f?.person && f.person !== target) {
          from.add(f.person);
          this.reject(f);
        }
      }
      const photos = this.giveFaces(ids, target);
      const moved = this.byPerson.get(target)?.size || 0;
      for (const p of from) this.recheck(p);
      return { photos, faces: moved, found: this.reassign(target) };
    });
  }

  reject(f) {
    if (!f.person || f.rejected.includes(`|${f.person}|`)) return;
    this.st("UPDATE faces SET rejected = rejected || ? WHERE id = ?").run(`|${f.person}|`, f.id);
  }

  /** "That's not them": takes faces off a person, remembers it, and groups them by likeness. */
  rejectFaces(ids) {
    return this.act('reject', () => {
      const faces = ids.map((id) => this.faces.get(id)).filter((f) => f && f.person);
      const people = new Set(faces.map((f) => f.person));
      const items = new Set(faces.map((f) => f.item));
      const fresh = new Map();
      for (const f of faces) {
        this.reject(f);
        let grp = null;
        if (f.v) {
          const near = this.assign([f], fresh, 0.5).get(0) || this.assign([f], this.groups, GROUP_MATCH).get(0);
          grp = near ? near.id : null;
        }
        grp = grp || this.nextGroup++;
        if (f.v) this.learn(fresh, grp, f.v);
        this.st('UPDATE faces SET person_id = NULL, how = NULL, grp = ? WHERE id = ?').run(grp, f.id);
      }
      this.relink(items);
      this.sync();
      for (const p of people) this.recheck(p);
      return { photos: items.size };
    });
  }

  /** Takes faces out of an unnamed group (they were mixed in by mistake). */
  splitGroup(grp, ids) {
    return this.act('split', () => {
      const g = this.nextGroup++;
      let keep = null;
      const mine = ids.filter((id) => this.faces.get(id)?.grp === grp && !this.faces.get(id).person);
      for (const id of this.byGroup.get(grp) || []) {
        if (!mine.includes(id)) {
          keep = id;
          break;
        }
      }
      for (const id of mine) this.st('UPDATE faces SET grp = ? WHERE id = ?').run(g, id);
      if (keep && mine.length) this.st('INSERT OR IGNORE INTO faces_apart(a, b) VALUES(?, ?)').run(keep, mine[0]);
      return { grp: g, faces: mine.length };
    });
  }

  /** "Different people": never ask about this pair again, and never join them automatically. */
  keepApart(a, b) {
    return this.act('apart', () => {
      const one = (c) => this.samples(c.kind, c.id, 3).map((s) => s.face);
      const [x, y] = [one(a), one(b)];
      for (let i = 0; i < Math.min(x.length, y.length); i++) this.st('INSERT OR IGNORE INTO faces_apart(a, b) VALUES(?, ?)').run(x[i], y[i]);
      return {};
    });
  }

  /** Strangers: not shown under "Who is this?" any more (or shown again). */
  hideGroups(grps, hidden) {
    return this.act('hide', () => {
      for (const g of grps) this.st('UPDATE faces SET how = ? WHERE grp = ? AND person_id IS NULL').run(hidden ? 'hidden' : null, g);
      return {};
    });
  }

  /** A person was removed from a photo by hand: their face there isn't them either. */
  personRemoved(itemId, pid) {
    this.sync();
    const ids = [...(this.byPerson.get(pid) || [])].filter((id) => this.faces.get(id).item === itemId);
    if (ids.length) this.rejectFaces(ids);
  }

  /** Looks again at unnamed faces (after someone was named or corrected) for this one person. */
  reassign(pid) {
    const set = this.people.get(pid);
    if (!set) return 0;
    const inPhoto = this.itemsOf('person', pid);
    const rivals = this.rivals(pid);
    const best = new Map(); // photo → best face
    for (const f of this.faces.values()) {
      if (f.person || !f.v || f.how === 'hidden' || inPhoto.has(f.item) || f.rejected.includes(`|${pid}|`)) continue;
      const s = set.score(f.v);
      if (s >= AUTO_MATCH && s > (best.get(f.item)?.s ?? 0) && this.rivalScore(f.v, rivals) <= s) best.set(f.item, { f, s });
    }
    const up = this.st("UPDATE faces SET person_id = ?, how = 'auto', grp = NULL WHERE id = ?");
    for (const { f } of best.values()) up.run(pid, f.id);
    this.relink(best.keys());
    this.sync();
    return best.size;
  }

  /** After a correction: automatic matches that no longer fit this person are let go. */
  recheck(pid) {
    const set = this.people.get(pid);
    const members = [...(this.byPerson.get(pid) || [])].map((x) => this.faces.get(x));
    if (!set || !members.some(isSure)) return 0;
    const items = new Set();
    const rivals = this.rivals(pid);
    for (const f of members) {
      if (f.how !== 'auto' || !f.v) continue;
      const s = set.score(f.v, true);
      if (s >= AUTO_MATCH - 0.05 && this.rivalScore(f.v, rivals) <= s + 0.02) continue;
      const near = this.assign([f], this.groups, GROUP_MATCH).get(0);
      this.st('UPDATE faces SET person_id = NULL, how = NULL, grp = ? WHERE id = ?').run(near ? near.id : this.nextGroup++, f.id);
      items.add(f.item);
    }
    this.relink(items);
    this.sync();
    return items.size;
  }

  /** Removes all face data (privacy). */
  deleteAll() {
    this.db.tx(() => {
      this.raw.exec("DELETE FROM faces_apart; DELETE FROM faces; DELETE FROM ai_done; DELETE FROM item_people WHERE source = 'face';");
      this.db.pruneOrphans();
    });
    this.undoStack = [];
    this.load();
  }
}

module.exports = { PeopleStore, FaceSet, similarity, normalize, EMB_LEN, AUTO_MATCH, GROUP_MATCH, FACE_MODEL };
