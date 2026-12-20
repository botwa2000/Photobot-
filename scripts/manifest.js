'use strict';
// Writes resources/install-manifest.json: the SHA-256 of every file in the packaged
// app folder. BoniGallery compares its installation against it (src/main/installcheck.js)
// to prove an install or update is complete, unmodified and free of leftovers.
//
// Runs as electron-builder's `artifactBuildStarted` hook, i.e. after the app folder is
// final (fuses flipped, signed) and right before the installer archives it.
// Can also be run by hand: node scripts/manifest.js dist/win-unpacked
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NAME = 'install-manifest.json';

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
    else if (ent.isFile()) yield path.relative(base, full).split(path.sep).join('/');
  }
}

async function writeManifest(appDir, version) {
  const resources = path.join(appDir, 'resources');
  const out = path.join(resources, NAME);
  const files = {};
  for await (const rel of walk(appDir)) {
    if (rel === `resources/${NAME}`) continue;
    files[rel] = { sha256: await hashFile(path.join(appDir, rel)), size: fs.statSync(path.join(appDir, rel)).size };
  }
  // Another artifact may be packing this folder right now: leave an up-to-date list alone.
  try {
    const have = JSON.parse(fs.readFileSync(out, 'utf8'));
    if (JSON.stringify(have.files) === JSON.stringify(files)) return have;
  } catch {
    /* none yet */
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const manifest = { app: 'BoniGallery', version: version || pkg.version, created: new Date().toISOString(), files };
  fs.writeFileSync(out, JSON.stringify(manifest, null, 1));
  console.log(`  • install manifest: ${Object.keys(files).length} files → ${path.relative(process.cwd(), out)}`);
  return manifest;
}

// electron-builder hook: called once per artifact (installer, portable, Store package).
module.exports = async function artifactBuildStarted(event) {
  if (!event || !event.file || !/\.(exe|appx|msix)$/i.test(event.file)) return;
  const appDir = path.join(path.dirname(event.file), 'win-unpacked');
  if (fs.existsSync(path.join(appDir, 'resources'))) await writeManifest(appDir);
};
module.exports.writeManifest = writeManifest;
module.exports.hashFile = hashFile;
module.exports.MANIFEST_NAME = NAME;

if (require.main === module) {
  writeManifest(path.resolve(process.argv[2])).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
