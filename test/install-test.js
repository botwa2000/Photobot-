// Windows only: really installs BoniGallery with the NSIS installer (silent, per-user),
// checks the installation, plants a leftover file, installs again over it (the update
// path), verifies the leftover is gone, the check passes and the library survived, then
// uninstalls. Usage: node test/install-test.js dist/BoniGallery-Setup-X.Y.Z.exe
const { spawn, spawnSync } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

if (process.platform !== 'win32') {
  console.log('skip - Windows only');
  process.exit(0);
}
const setup = path.resolve(process.argv[2]);
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'BoniGallery');
const exe = path.join(installDir, 'BoniGallery.exe');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-install-'));
const DATA = path.join(TMP, 'data');
const LIB = path.join(TMP, 'library');
fs.cpSync(path.join(__dirname, 'fixtures', 'library'), LIB, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function install() {
  const r = spawnSync(setup, ['/S'], { stdio: 'inherit', timeout: 300000 });
  assert.equal(r.status, 0, `installer exited with ${r.status}`);
}
function setting(key) {
  try {
    const db = new DatabaseSync(path.join(DATA, 'photobot.db'), { readOnly: true });
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    const items = db.prepare('SELECT COUNT(*) AS n FROM items').get().n;
    db.close();
    return { value: row ? JSON.parse(row.value) : null, items };
  } catch {
    return { value: null, items: 0 };
  }
}
/** Starts the installed app, waits until it has recorded a fresh installation check, stops it. */
async function runAndCheck(label) {
  const before = setting('installCheck').value?.checkedAt;
  const p = spawn(exe, [], { env: { ...process.env, PHOTOBOT_DATA_DIR: DATA, PHOTOBOT_DEFAULT_FOLDERS: LIB, PHOTOBOT_FORCE_INSTALL_CHECK: '1' }, stdio: 'ignore' });
  let rep = null;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    const s = setting('installCheck');
    if (s.value && s.value.checkedAt !== before && s.items >= 9) {
      rep = s.value;
      break;
    }
  }
  spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']);
  await sleep(1500);
  assert.ok(rep, `${label}: no installation check recorded`);
  return rep;
}

(async () => {
  try {
    install();
    assert.ok(fs.existsSync(exe), 'BoniGallery.exe not installed');
    console.log(`  ok - installed to ${installDir}`);

    let rep = await runAndCheck('fresh install');
    assert.equal(rep.ok, true, JSON.stringify(rep));
    assert.equal(rep.program.status, 'ok', JSON.stringify(rep.program));
    console.log(`  ok - fresh install verified (${rep.program.files} files match the build)`);

    fs.writeFileSync(path.join(installDir, 'old-version-leftover.dll'), 'stale');
    rep = await runAndCheck('with leftover');
    assert.equal(rep.ok, false);
    assert.ok(rep.program.extra.includes('old-version-leftover.dll'));
    console.log('  ok - a leftover file from an "old version" is detected');

    const itemsBefore = setting('installCheck').items;
    install(); // install over the existing one = the update path
    assert.ok(!fs.existsSync(path.join(installDir, 'old-version-leftover.dll')), 'installing over the old version left the stale file behind');
    rep = await runAndCheck('reinstall over old');
    assert.equal(rep.ok, true, JSON.stringify(rep));
    assert.equal(setting('installCheck').items, itemsBefore, 'library changed during the update');
    console.log('  ok - installing over the old version removed the leftover, the check passes, the library is intact');

    const uninstaller = path.join(installDir, 'Uninstall BoniGallery.exe');
    const u = spawnSync(uninstaller, ['/S'], { stdio: 'inherit', timeout: 300000 });
    assert.equal(u.status, 0);
    for (let i = 0; i < 60 && fs.existsSync(exe); i++) await sleep(500);
    assert.ok(!fs.existsSync(exe), 'uninstall left BoniGallery.exe behind');
    assert.ok(fs.existsSync(path.join(DATA, 'photobot.db')), 'uninstall must keep the library data');
    console.log('  ok - uninstall removes the program and keeps the library data');
    console.log('\nInstall/update checks passed.');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
  }
})();
