// Checks the real, fully-fused release build (no debugger can be attached to it):
//  1. it starts and creates its index,
//  2. ELECTRON_RUN_AS_NODE does not turn it into a Node.js interpreter,
//  3. it really works: scans a library, serves its UI and makes thumbnails in the sandbox,
//  4. (Windows/macOS) a modified app.asar is refused by ASAR integrity validation.
// Usage: node test/release-check.js --exe dist/win-unpacked/BoniGallery.exe
const { spawn } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exe = path.resolve(process.argv[process.argv.indexOf('--exe') + 1]);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'photobot-rel-'));
const extraArgs = process.platform === 'linux' ? ['--no-sandbox'] : [];

function run(exePath, { env = {}, args = [], ms = 12000, until = null } = {}) {
  return new Promise((resolve) => {
    const data = fs.mkdtempSync(path.join(TMP, 'data-'));
    const p = spawn(exePath, [...extraArgs, ...args], {
      env: { ...process.env, PHOTOBOT_DATA_DIR: data, PHOTOBOT_DEFAULT_FOLDERS: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    let exited = null;
    p.on('exit', (code) => (exited = code));
    const t0 = Date.now();
    const tick = () => {
      const done = until && until(data);
      if (!done && Date.now() - t0 < ms) return setTimeout(tick, 500);
      const started = fs.existsSync(path.join(data, 'photobot.db'));
      if (exited === null) p.kill('SIGKILL');
      resolve({ started, exited, out, data, done });
    };
    setTimeout(tick, until ? 500 : ms);
  });
}

(async () => {
  try {
    const normal = await run(exe);
    assert.ok(normal.started, 'release build did not start');
    console.log('  ok - release build starts');

    // Functional smoke test of the real fused build, without any debugger attached.
    const lib = path.join(TMP, 'library');
    fs.cpSync(path.join(__dirname, 'fixtures', 'library'), lib, { recursive: true });
    const { DatabaseSync } = require('node:sqlite');
    const countItems = (data) => {
      try {
        const db = new DatabaseSync(path.join(data, 'photobot.db'), { readOnly: true });
        const n = db.prepare('SELECT COUNT(*) AS n FROM items').get().n;
        db.close();
        return n;
      } catch {
        return 0;
      }
    };
    const countThumbs = (data) => {
      const dir = path.join(data, 'thumbs');
      try {
        return fs.readdirSync(dir).flatMap((d) => fs.readdirSync(path.join(dir, d))).length;
      } catch {
        return 0;
      }
    };
    const smoke = await run(exe, { env: { PHOTOBOT_DEFAULT_FOLDERS: lib }, ms: 60000, until: (d) => countItems(d) >= 9 && countThumbs(d) >= 5 });
    assert.equal(countItems(smoke.data), 9, 'release build did not index the sample library');
    assert.ok(countThumbs(smoke.data) >= 5, `release build made only ${countThumbs(smoke.data)} thumbnails`);
    console.log(`  ok - release build scans the library and makes thumbnails (${countThumbs(smoke.data)} cached)`);

    // Installation check: a fresh install verifies all program files against the manifest.
    const readSetting = (data, key) => {
      try {
        const db = new DatabaseSync(path.join(data, 'photobot.db'), { readOnly: true });
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        db.close();
        return row ? JSON.parse(row.value) : null;
      } catch {
        return null;
      }
    };
    const hasManifest = fs.existsSync(path.join(path.dirname(exe), 'resources', 'install-manifest.json'));
    if (hasManifest) {
      const fresh = await run(exe, { ms: 120000, until: (d) => readSetting(d, 'installCheck') });
      const rep = fresh.done; // not read again: just after a kill the database can be unreadable for a moment
      assert.ok(rep, 'no installation check was recorded');
      assert.equal(rep.program.status, 'ok', JSON.stringify(rep.program));
      assert.equal(rep.ok, true, JSON.stringify(rep));
      console.log(`  ok - installation check passes on a clean build (${rep.program.files} files verified)`);

      // A leftover file and a modified file are both reported.
      const copy = path.join(TMP, 'dirty');
      fs.cpSync(path.dirname(exe), copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'leftover-from-old-version.dll'), 'old');
      const lic = fs.readdirSync(copy).find((f) => /^LICENSE/i.test(f));
      fs.appendFileSync(path.join(copy, lic), 'x');
      const dirty = await run(path.join(copy, path.basename(exe)), { ms: 120000, until: (d) => readSetting(d, 'installCheck') });
      const bad = dirty.done;
      assert.ok(bad, `no installation check was recorded for the modified copy (exited: ${dirty.exited}) ${dirty.out.slice(-500)}`);
      assert.equal(bad.ok, false);
      assert.ok(bad.program.extra.includes('leftover-from-old-version.dll'), JSON.stringify(bad.program));
      assert.ok(bad.program.changed.includes(lic), JSON.stringify(bad.program));
      console.log('  ok - installation check reports leftover and modified files');
    } else {
      console.log('  skip - no installation manifest in this build (it is written when the installer is built)');
    }

    const asNode = await run(exe, { env: { ELECTRON_RUN_AS_NODE: '1' }, args: ['-e', "console.log('RAN_AS_NODE')"] });
    assert.ok(!asNode.out.includes('RAN_AS_NODE'), 'ELECTRON_RUN_AS_NODE was honoured');
    console.log('  ok - cannot be abused as a Node.js interpreter (runAsNode fuse off)');

    const withOptions = await run(exe, { env: { NODE_OPTIONS: '--require ./does-not-matter.js' } });
    assert.ok(withOptions.started, 'NODE_OPTIONS changed behaviour');
    console.log('  ok - NODE_OPTIONS is ignored');

    if (process.platform === 'win32' || process.platform === 'darwin') {
      const appDir = path.dirname(exe);
      const copy = path.join(TMP, 'tampered');
      fs.cpSync(appDir, copy, { recursive: true });
      const asar = path.join(copy, 'resources', 'app.asar');
      const buf = fs.readFileSync(asar);
      const marker = Buffer.from("const { PhotoDb } = require('./db');");
      const at = buf.indexOf(marker);
      assert.ok(at > 0, 'marker not found in app.asar');
      buf.write('X', at); // one changed byte inside main.js
      fs.writeFileSync(asar, buf);
      const tampered = await run(path.join(copy, path.basename(exe)));
      assert.ok(!tampered.started, 'a tampered app.asar was executed');
      console.log('  ok - a modified app.asar is refused (ASAR integrity)');
    } else {
      console.log('  skip - ASAR integrity is enforced on Windows/macOS only');
    }
    console.log('\nRelease checks passed.');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    // Killed child processes can still be writing their profile for a moment; cleanup is best-effort.
    setTimeout(() => {
      try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.warn('  note - temp folder left behind:', e.code); }
    }, 1500);
  }
})();
