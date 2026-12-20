'use strict';
// Installation check: after every install or update (and on demand) BoniGallery verifies
//  - program files: each file in the install folder against the SHA-256 manifest written
//    at build time (scripts/manifest.js) → missing, modified and leftover files;
//  - your data: the index database's integrity, its links, and that the thumbnail
//    cache is writable.
// Inside Electron the normal fs module treats app.asar as a folder; original-fs reads it as
// the plain file on disk, which is what has to be verified.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST = 'install-manifest.json';

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function* walk(dir, base = dir) {
  for (const ent of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) yield* walk(full, base);
    else if (ent.isFile() || ent.isSymbolicLink()) yield path.relative(base, full).split(path.sep).join('/');
  }
}

/**
 * Compares an app folder with its manifest.
 * @returns {{status:'ok'|'problems'|'skipped', reason?:string, files?:number, missing:string[], changed:string[], extra:string[]}}
 */
async function checkProgramFiles({ appDir, resourcesDir, version, productName, isPackaged }) {
  const res = { status: 'ok', missing: [], changed: [], extra: [] };
  if (!isPackaged) return { ...res, status: 'skipped', reason: 'development build' };
  let manifest;
  try {
    manifest = JSON.parse(await fs.promises.readFile(path.join(resourcesDir, MANIFEST), 'utf8'));
  } catch {
    return { ...res, status: 'skipped', reason: 'this build has no installation manifest' };
  }
  if (manifest.version !== version) {
    return { ...res, status: 'problems', reason: `the file list belongs to version ${manifest.version}, but version ${version} is running — files from two versions are mixed` };
  }
  // Files the Windows installer adds itself.
  const allowedExtra = new Set([`Uninstall ${productName}.exe`, `resources/${MANIFEST}`, 'resources/elevate.exe']);
  const seen = new Set();
  for await (const rel of walk(appDir)) {
    seen.add(rel);
    const want = manifest.files[rel];
    if (!want) {
      if (!allowedExtra.has(rel)) res.extra.push(rel);
      continue;
    }
    try {
      const st = await fs.promises.stat(path.join(appDir, rel));
      if (st.size !== want.size || (await hashFile(path.join(appDir, rel))) !== want.sha256) res.changed.push(rel);
    } catch {
      res.changed.push(rel);
    }
  }
  for (const rel of Object.keys(manifest.files)) if (!seen.has(rel)) res.missing.push(rel);
  res.files = Object.keys(manifest.files).length;
  if (res.missing.length || res.changed.length || res.extra.length) res.status = 'problems';
  for (const k of ['missing', 'changed', 'extra']) res[k] = res[k].slice(0, 50);
  return res;
}

/** Checks the index database and the thumbnail cache. */
async function checkData({ db, thumbsDir }) {
  const res = { status: 'ok', problems: [] };
  try {
    const rows = db.db.prepare('PRAGMA quick_check').all();
    const msg = rows.map((r) => Object.values(r)[0]).join('; ');
    if (msg !== 'ok') res.problems.push(`database: ${msg.slice(0, 300)}`);
  } catch (e) {
    res.problems.push(`database could not be checked: ${e.message}`);
  }
  try {
    const bad = db.db.prepare('PRAGMA foreign_key_check').all().length;
    if (bad) res.problems.push(`database: ${bad} broken links`);
  } catch (e) {
    res.problems.push(`database links could not be checked: ${e.message}`);
  }
  try {
    const probe = path.join(thumbsDir, `.write-test-${process.pid}`);
    await fs.promises.writeFile(probe, 'ok');
    await fs.promises.unlink(probe);
  } catch (e) {
    res.problems.push(`thumbnail cache is not writable: ${e.message}`);
  }
  if (res.problems.length) res.status = 'problems';
  return res;
}

async function runInstallCheck({ app, db, thumbsDir, previousVersion }) {
  const started = Date.now();
  const program = await checkProgramFiles({
    appDir: path.dirname(process.execPath),
    resourcesDir: process.resourcesPath,
    version: app.getVersion(),
    productName: app.getName(),
    isPackaged: app.isPackaged,
  });
  const data = await checkData({ db, thumbsDir });
  return {
    version: app.getVersion(),
    previousVersion: previousVersion || null,
    checkedAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    ok: program.status !== 'problems' && data.status === 'ok',
    program,
    data,
  };
}

module.exports = { runInstallCheck, checkProgramFiles, checkData, MANIFEST };
