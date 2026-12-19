'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PhotoDb } = require('../../src/main/db');
const { PeopleStore, normalize, EMB_LEN } = require('../../src/main/people-store');

// Repeatable "random" numbers.
function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296 - 0.5;
  };
}
const direction = (seed) => {
  const r = rng(seed * 7919 + 13);
  for (let i = 0; i < 20; i++) r();
  return normalize(Float32Array.from({ length: EMB_LEN }, r));
};
/** A face of person `who`; noise 0.5 gives a similarity of about 0.8 between two of their faces. */
function face(who, shot, { noise = 0.5, x = 0.1, w = 0.2, toward = null, share = 0 } = {}) {
  const [a, n] = [direction(who), direction(who * 1000 + shot + 5)];
  const t = toward ? direction(toward) : a;
  return { box: [x, 0.1, w, 0.2], score: 0.9, emb: Float32Array.from(a, (v, i) => v * (1 - share) + t[i] * share + n[i] * noise) };
}

function setup(photos = 60) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-people-'));
  const db = new PhotoDb(path.join(dir, 'a.db'));
  const folder = db.addFolder('/photos');
  const item = (n) => db.upsertItem({
    folderId: folder.id, path: `/photos/${n}.jpg`, name: `${n}.jpg`, ext: 'jpg', kind: 'photo', size: 1, mtime: 1,
    taken: `2024-01-01T10:00:${String(n % 60).padStart(2, '0')}`, keywords: [], people: [],
  }, 1);
  const ids = [];
  db.tx(() => {
    for (let i = 0; i < photos; i++) ids.push(item(i));
  });
  const ps = new PeopleStore(db);
  const add = (i, ...faces) => db.tx(() => ps.storeFaces(ids[i], faces));
  const names = (i) => db.item(ids[i]).people.map((p) => p.name ?? p).sort();
  const person = (name) => ({ kind: 'person', id: ps.personId(name) });
  const facesOf = (name) => ps.clusterFaces('person', ps.personId(name)).faces;
  const done = () => {
    consistent(ps);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { db, ps, ids, add, names, person, facesOf, done };
}

/** The in-memory copy must always equal what a restart would read. */
function consistent(ps) {
  ps.sync();
  const shape = (s) => [...s.faces.values()].map((f) => [f.id, f.item, f.person, f.how, f.person ? null : f.grp, f.rejected]).sort((a, b) => a[0] - b[0]);
  const before = shape(ps);
  const index = (s) => [s.byPerson, s.byGroup].map((m) => [...m].map(([k, v]) => [k, [...v].sort((a, b) => a - b)]).sort((a, b) => a[0] - b[0]));
  const beforeIndex = index(ps);
  ps.load();
  assert.deepEqual(before, shape(ps));
  assert.deepEqual(beforeIndex, index(ps));
}
const state = (db) => JSON.stringify([
  db.db.prepare('SELECT id, person_id, how, grp, rejected FROM faces ORDER BY id').all(),
  db.db.prepare('SELECT * FROM item_people ORDER BY item_id, person_id').all(),
  db.db.prepare('SELECT * FROM people ORDER BY id').all(),
  db.db.prepare('SELECT * FROM faces_apart ORDER BY a, b').all(),
]);

test('similar faces are grouped; a name tags them all and later photos too', () => {
  const t = setup();
  for (let i = 0; i < 5; i++) t.add(i, face(1, i));
  for (let i = 5; i < 8; i++) t.add(i, face(2, i));
  const groups = t.ps.groupsList();
  assert.deepEqual(groups.map((g) => g.n), [5, 3]);
  assert.equal(groups[0].box.length, 4);
  const r = t.ps.nameGroup(groups[0].grp, 'Anna');
  assert.equal(r.photos, 5);
  t.add(10, face(1, 10));
  assert.deepEqual(t.names(10), ['Anna']);
  t.add(11, face(2, 11));
  assert.deepEqual(t.names(11), []);
  t.done();
});

test('nobody is in the same photo twice', () => {
  const t = setup();
  for (let i = 0; i < 4; i++) t.add(i, face(1, i));
  t.ps.nameGroup(t.ps.groupsList()[0].grp, 'Anna');
  t.add(5, face(1, 50, { noise: 0.8 }), face(1, 51, { noise: 0.2, x: 0.6 }));
  const faces = t.ps.facesOf(t.ids[5]);
  assert.deepEqual(faces.map((f) => f.name), [null, 'Anna'], 'the better match wins');
  t.done();
});

test('merging two names, and a name with an unnamed group, keeps faces and photos; undo restores all', () => {
  const t = setup();
  for (let i = 0; i < 4; i++) t.add(i, face(1, i));
  for (let i = 4; i < 7; i++) t.add(i, face(2, i));
  for (let i = 7; i < 9; i++) t.add(i, face(3, i));
  const g = t.ps.groupsList();
  t.ps.nameGroup(g[0].grp, 'Anna');
  t.ps.nameGroup(g[1].grp, 'Anna K.');
  const before = state(t.db);
  const r = t.ps.merge([t.person('Anna'), t.person('Anna K.'), { kind: 'group', id: g[2].grp }], 'Anna');
  assert.equal(r.name, 'Anna');
  assert.equal(r.photos, 9);
  assert.deepEqual(t.db.people().map((p) => [p.name, p.n]), [['Anna', 9]]);
  assert.equal(t.facesOf('Anna').length, 9, 'face prints move too');
  t.add(20, face(2, 20));
  assert.deepEqual(t.names(20), ['Anna'], 'recognised by the faces of either');
  t.db.db.prepare('DELETE FROM faces WHERE item_id = ?').run(t.ids[20]);
  t.db.db.prepare('DELETE FROM item_people WHERE item_id = ?').run(t.ids[20]);
  assert.equal(t.ps.undo(r.undo), true);
  assert.equal(state(t.db), before);
  assert.equal(t.ps.undo(r.undo), false, 'only once');
  t.done();
});

test('merging under a new name, joining unnamed groups, and renaming into an existing person', () => {
  const t = setup();
  for (let i = 0; i < 3; i++) t.add(i, face(1, i));
  for (let i = 3; i < 6; i++) t.add(i, face(2, i));
  for (let i = 6; i < 9; i++) t.add(i, face(3, i));
  const g = t.ps.groupsList();
  const joined = t.ps.merge([{ kind: 'group', id: g[0].grp }, { kind: 'group', id: g[1].grp }], null);
  assert.equal(joined.photos, 6);
  assert.deepEqual(t.ps.groupsList().map((x) => x.n), [6, 3]);
  t.ps.undo(joined.undo);
  t.ps.nameGroup(g[0].grp, 'A');
  t.ps.nameGroup(g[1].grp, 'B');
  t.ps.merge([t.person('A'), t.person('B')], 'Carla');
  assert.deepEqual(t.db.people().map((p) => [p.name, p.n]), [['Carla', 6]]);
  t.ps.nameGroup(g[2].grp, 'D');
  t.ps.rename('D', 'Carla');
  assert.deepEqual(t.db.people().map((p) => [p.name, p.n]), [['Carla', 9]]);
  t.ps.rename('Carla', 'carla');
  assert.equal(t.db.people()[0].name, 'carla', 'changing only capitals works');
  assert.equal(t.facesOf('carla').length, 9);
  t.done();
});

test('splitting: "select similar" finds the other person, moving teaches both', () => {
  const t = setup();
  for (let i = 0; i < 6; i++) t.add(i, face(1, i));
  for (let i = 6; i < 12; i++) t.add(i, face(2, i));
  const g = t.ps.groupsList();
  t.ps.merge([{ kind: 'group', id: g[0].grp }, { kind: 'group', id: g[1].grp }], 'Anna'); // wrongly one person
  const wrong = t.facesOf('Anna').filter((f) => t.ids.indexOf(f.itemId) >= 6);
  const similar = t.ps.similarFaces('person', t.ps.personId('Anna'), [wrong[0].face]);
  assert.deepEqual(similar.sort(), wrong.slice(1).map((f) => f.face).sort());
  const r = t.ps.moveFaces(wrong.map((f) => f.face), 'Berta');
  assert.equal(r.photos, 6);
  assert.deepEqual(t.names(7), ['Berta']);
  t.add(20, face(2, 20));
  t.add(21, face(1, 21));
  assert.deepEqual([t.names(20), t.names(21)], [['Berta'], ['Anna']]);
  t.done();
});

test('"not them" is remembered, also when the photo is analysed again or the person is merged', () => {
  const t = setup();
  for (let i = 0; i < 5; i++) t.add(i, face(1, i));
  t.ps.nameGroup(t.ps.groupsList()[0].grp, 'Anna');
  const id = t.ps.facesOf(t.ids[2])[0].id;
  t.ps.rejectFaces([id]);
  assert.deepEqual(t.names(2), []);
  t.add(2, face(1, 2));
  assert.deepEqual(t.names(2), [], 'still not Anna after re-analysis');
  t.add(9, face(1, 9));
  t.ps.rename('Anna', 'Anna B');
  t.add(2, face(1, 2));
  assert.deepEqual(t.names(2), []);
  // Removing the person in the viewer means the same.
  t.ps.personRemoved(t.ids[3], t.ps.personId('Anna B'));
  t.db.unlinkPerson(t.ids[3], 'Anna B');
  t.add(3, face(1, 3));
  assert.deepEqual(t.names(3), []);
  t.done();
});

test('questions: alike groups are suggested; "different" is remembered; people seen together never are', () => {
  const t = setup();
  const near = (shot, o) => face(2, shot, { toward: 1, share: 0.45, ...o });
  for (let i = 0; i < 5; i++) t.add(i, face(1, i));
  for (let i = 5; i < 10; i++) t.add(i, near(i));
  assert.equal(t.ps.groupsList().length, 2);
  const [s] = t.ps.suggestions();
  assert.ok(s, 'asks');
  assert.equal(s.a.faces.length, 3);
  const r = t.ps.keepApart(s.a, s.b);
  assert.equal(t.ps.suggestions().length, 0);
  t.ps.nameGroup(s.a.id, 'Anna');
  assert.equal(t.ps.suggestions().length, 0, 'the answer survives naming');
  assert.ok(r.undo);

  const u = setup();
  for (let i = 0; i < 5; i++) u.add(i, face(1, i), near(i, { x: 0.6 }));
  assert.equal(u.ps.suggestions().length, 0);
  t.done();
  u.done();
});

test('groups of the same person found apart are joined on their own, not people seen together', () => {
  const t = setup();
  for (let i = 0; i < 4; i++) t.add(i, face(1, i));
  for (let i = 4; i < 8; i++) t.add(i, face(1, i));
  // Pretend the second half started its own group.
  t.db.db.prepare(`UPDATE faces SET grp = 99 WHERE item_id IN (${t.ids.slice(4, 8)})`).run();
  assert.equal(t.ps.consolidate(), 1);
  assert.deepEqual(t.ps.groupsList().map((g) => g.n), [8]);
  t.done();
});

test('strangers can be hidden and shown again; their new faces stay hidden', () => {
  const t = setup();
  for (let i = 0; i < 3; i++) t.add(i, face(1, i));
  const [g] = t.ps.groupsList();
  t.ps.hideGroups([g.grp], true);
  t.add(5, face(1, 5));
  assert.equal(t.ps.groupsList().length, 0);
  assert.equal(t.ps.groupsList({ hidden: true })[0].n, 4);
  assert.equal(t.ps.hiddenCount(), 1);
  t.ps.hideGroups([g.grp], false);
  assert.equal(t.ps.groupsList()[0].n, 4);
  t.done();
});

test('a wrong face can be taken out of an unnamed group for good', () => {
  const t = setup();
  for (let i = 0; i < 5; i++) t.add(i, face(1, i));
  const [g] = t.ps.groupsList();
  const picked = t.ps.clusterFaces('group', g.grp).faces.slice(0, 2).map((f) => f.face);
  const r = t.ps.splitGroup(g.grp, picked);
  assert.deepEqual(t.ps.groupsList().map((x) => x.n), [3, 2]);
  assert.equal(t.ps.consolidate(), 0, 'not joined again');
  t.ps.undo(r.undo);
  assert.deepEqual(t.ps.groupsList().map((x) => x.n), [5]);
  t.done();
});

test('update from the old model: your names survive, wrongly mixed-in faces are let go', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-people-'));
  const file = path.join(dir, 'a.db');
  let db = new PhotoDb(file);
  const folder = db.addFolder('/photos');
  const ids = Array.from({ length: 20 }, (_, n) => db.upsertItem({ folderId: folder.id, path: `/p/${n}.jpg`, name: `${n}.jpg`, ext: 'jpg', kind: 'photo', size: 1, mtime: 1, taken: '2024-01-01T10:00:00', keywords: [], people: [] }, 1));
  let ps = new PeopleStore(db);
  db.setSetting('faceModel', 1);
  // As the old version left it: 1024 numbers, one name over two people, 12 by hand and 4 automatic.
  const old = Buffer.alloc(4096);
  db.db.prepare("INSERT INTO people(id, name) VALUES(7, 'Anna')").run();
  for (let i = 0; i < 16; i++) {
    db.db.prepare("INSERT INTO faces(item_id, x, y, w, h, score, emb, person_id, how) VALUES(?, .1, .1, .2, .2, .9, ?, 7, ?)").run(ids[i], old, i < 12 ? 'user' : 'auto');
    db.db.prepare("INSERT INTO item_people(item_id, person_id, source) VALUES(?, 7, 'face')").run(ids[i]);
  }
  ps = new PeopleStore(db);
  assert.equal(db.people()[0].n, 12, 'automatic matches of the old model are dropped');
  for (let i = 0; i < 20; i++) db.tx(() => ps.storeFaces(ids[i], [face(i < 9 || i > 11 ? 1 : 2, i)]));
  assert.equal(ps.settleLegacy(), true);
  assert.equal(db.people()[0].name, 'Anna');
  const who = (i) => db.item(ids[i]).people.length;
  assert.deepEqual([0, 8, 13, 19].map(who), [1, 1, 1, 1], 'Anna, named or found again');
  assert.deepEqual([9, 10, 11].map(who), [0, 0, 0], 'somebody else');
  assert.deepEqual(ps.groupsList().map((g) => g.n), [3]);
  assert.equal(ps.settleLegacy(), false);
  consistent(ps);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a face goes to a bigger unnamed group if it fits there better (brothers and sisters)', () => {
  const t = setup();
  const sister = (shot) => face(1, shot);
  const brother = (shot) => face(2, shot, { toward: 1, share: 0.4, noise: 0.5 });
  for (let i = 0; i < 10; i++) t.add(i, sister(i));
  for (let i = 10; i < 22; i++) t.add(i, brother(i));
  assert.equal(t.ps.groupsList().length, 2);
  const hers = t.ps.groupsList().find((g) => g.n === 10);
  const r = t.ps.nameGroup(hers.grp, 'Anna');
  assert.equal(r.found, 0, 'her brother is not taken over');
  for (let i = 30; i < 36; i++) t.add(i, brother(i));
  for (let i = 30; i < 36; i++) assert.deepEqual(t.names(i), []);
  t.add(40, sister(40));
  assert.deepEqual(t.names(40), ['Anna']);
  t.done();
});

test('deleting photos and all face data keeps everything in step', () => {
  const t = setup();
  for (let i = 0; i < 5; i++) t.add(i, face(1, i));
  t.ps.nameGroup(t.ps.groupsList()[0].grp, 'Anna');
  t.db.db.prepare('DELETE FROM items WHERE id = ?').run(t.ids[0]);
  assert.equal(t.ps.peopleList()[0].faces, 4);
  t.ps.deleteAll();
  assert.equal(t.db.people().length, 0);
  assert.equal(t.ps.groupsList().length, 0);
  t.done();
});

test('a big library stays quick (this page once froze for 38 minutes)', () => {
  const t = setup(12000);
  const people = 300;
  t.db.tx(() => {
    const ins = t.db.db.prepare('INSERT INTO faces(item_id, x, y, w, h, score, emb, person_id, how, grp) VALUES(?, .1, .1, .2, .2, .9, ?, NULL, NULL, ?)');
    for (let i = 0; i < 12000; i++) {
      const who = i < 6000 ? 1 : 2 + (i % people);
      const v = normalize(face(who, i).emb);
      ins.run(t.ids[i], Buffer.from(v.buffer), who);
    }
  });
  const timed = (label, max, fn) => {
    const s = Date.now();
    const r = fn();
    const ms = Date.now() - s;
    assert.ok(ms < max, `${label} took ${ms} ms`);
    return r;
  };
  timed('reading', 4000, () => t.ps.sync());
  const groups = timed('groups', 2000, () => t.ps.groupsList());
  timed('naming', 6000, () => t.ps.nameGroup(groups[0].grp, 'Anna'));
  timed('people', 2000, () => t.ps.peopleList());
  timed('suggestions', 3000, () => t.ps.suggestions());
  timed('review', 3000, () => t.ps.clusterFaces('person', t.ps.personId('Anna')));
  timed('join groups', 5000, () => t.ps.consolidate());
  t.done();
});
