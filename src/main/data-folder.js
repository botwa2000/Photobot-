'use strict';
// Where BoniGallery keeps its index and thumbnails, and how it takes over the library of
// Photobot, the name it had before version 1.0.
//
// - Installer / portable version: %APPDATA%\BoniGallery.
// - Microsoft Store version: the package's own LocalCache folder. Windows redirects some
//   %APPDATA% writes of Store apps and not others, which could split a database from its
//   write-ahead log; the package folder is never redirected. Windows removes it when the
//   app is uninstalled, and doesn't include it in backups.
//
// The old folder is only ever read: the index is copied, checked and then put in place in
// one step, so an interrupted start simply begins again.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const STORE_FAMILY = 'Bonifatus.BoniGallery_d1qeh94jwjyq6';
const DB = 'photobot.db';

/** @returns {{dir:string, previous:string[]}} the data folder, and where an earlier version may have left a library */
function dataFolders({ appData, localAppData, store }) {
  const roaming = path.join(appData, 'BoniGallery');
  const old = path.join(appData, 'Photobot');
  if (store) return { dir: path.join(localAppData, 'Packages', STORE_FAMILY, 'LocalCache', 'BoniGallery'), previous: [roaming, old] };
  return { dir: roaming, previous: [old] };
}

/** The earlier library to take over, or null when there is none or this version already has its own. */
function findPrevious({ dir, previous }) {
  if (fs.existsSync(path.join(dir, DB))) return null;
  return previous.find((p) => fs.existsSync(path.join(p, DB))) || null;
}

/** Chromium holds "lockfile" open exclusively while the program using that folder is running. */
function isInUse(folder) {
  try {
    fs.closeSync(fs.openSync(path.join(folder, 'lockfile'), 'r+'));
    return false;
  } catch (e) {
    return e.code !== 'ENOENT';
  }
}

/** Copies the index (with everything still in its write-ahead log) and the window's preferences. */
function takeOver(from, dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, 'taking-over.db');
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(tmp + ext, { force: true });
  fs.copyFileSync(path.join(from, DB), tmp);
  if (fs.existsSync(path.join(from, `${DB}-wal`))) fs.copyFileSync(path.join(from, `${DB}-wal`), `${tmp}-wal`);
  const db = new DatabaseSync(tmp);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
    const check = Object.values(db.prepare('PRAGMA quick_check').get())[0];
    if (check !== 'ok') throw new Error(`the earlier library is damaged: ${check}`);
    const thumbs = path.join(from, 'thumbs');
    if (fs.existsSync(thumbs)) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('previousThumbs', JSON.stringify(thumbs));
    }
  } finally {
    db.close();
  }
  const prefs = path.join(from, 'Local Storage');
  try {
    if (fs.existsSync(prefs)) fs.cpSync(prefs, path.join(dir, 'Local Storage'), { recursive: true });
  } catch {
    /* only view preferences */
  }
  fs.renameSync(tmp, path.join(dir, DB));
}

module.exports = { dataFolders, findPrevious, isInUse, takeOver, STORE_FAMILY };
