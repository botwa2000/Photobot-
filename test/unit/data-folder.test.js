const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { dataFolders, findPrevious, isInUse, takeOver, STORE_FAMILY } = require('../../src/main/data-folder');

function oldLibrary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-data-'));
  const old = path.join(root, 'Photobot');
  fs.mkdirSync(path.join(old, 'thumbs', '001'), { recursive: true });
  fs.writeFileSync(path.join(old, 'thumbs', '001', '1-5-320.jpg'), 'x');
  const db = new DatabaseSync(path.join(old, 'photobot.db'));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE people (name TEXT); INSERT INTO people VALUES ('Anna')");
  return { root, old, db, f: dataFolders({ appData: root, localAppData: root, store: false }) };
}

test('the Store version uses its own package folder, and both find the old library', () => {
  const store = dataFolders({ appData: 'R', localAppData: 'L', store: true });
  assert.equal(store.dir, path.join('L', 'Packages', STORE_FAMILY, 'LocalCache', 'BoniGallery'));
  assert.deepEqual(store.previous, [path.join('R', 'BoniGallery'), path.join('R', 'Photobot')]);
  assert.equal(dataFolders({ appData: 'R', localAppData: 'L', store: false }).dir, path.join('R', 'BoniGallery'));
});

test('takes over names that are still in the write-ahead log, once, without touching the old folder', () => {
  const { root, old, db, f } = oldLibrary(); // db stays open: its data is only in the -wal file
  const before = fs.readFileSync(path.join(old, 'photobot.db'));
  assert.equal(findPrevious(f), old);
  takeOver(old, f.dir);
  const now = new DatabaseSync(path.join(f.dir, 'photobot.db'));
  assert.equal(now.prepare('SELECT name FROM people').get().name, 'Anna');
  assert.equal(JSON.parse(now.prepare("SELECT value FROM settings WHERE key='previousThumbs'").get().value), path.join(old, 'thumbs'));
  now.close();
  assert.deepEqual(fs.readFileSync(path.join(old, 'photobot.db')), before);
  assert.equal(findPrevious(f), null);
  assert.deepEqual(fs.readdirSync(f.dir), ['photobot.db']);
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('a damaged old library is not put in place', () => {
  const { root, old, db, f } = oldLibrary();
  db.close();
  fs.writeFileSync(path.join(old, 'photobot.db'), Buffer.alloc(8192, 7));
  assert.throws(() => takeOver(old, f.dir));
  assert.ok(!fs.existsSync(path.join(f.dir, 'photobot.db')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('an old folder without a lock file is not in use', () => {
  const { root, old, db } = oldLibrary();
  assert.equal(isInUse(old), false);
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
