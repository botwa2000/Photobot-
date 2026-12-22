// Real-mouse UI test on Windows, at the scale of a real library.
//
// Unlike test/ui-selftest.js (which injects clicks into the page), this drives the
// released exe purely from the outside, like a person: it finds controls through
// Windows UI Automation and clicks them with the real cursor (test/win/ui.ps1). The
// result is read back from what a person would see the app *do*: the setting saved
// in the index and text appearing on the clipboard.
//
// The library mirrors a large real one: ~130k photos in year/month folders plus
// thousands of real MP4 videos (each needs a Windows-generated thumbnail), and the
// user scrolls through the videos before opening Settings, so thumbnail work is
// still queued while they click.
//
// Usage: node test/real-click.js --exe dist/win-unpacked/BoniGallery.exe
//   env PB_PHOTOS (default 130000), PB_VIDEOS (default 3000), PB_SHOTS (folder for screenshots)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

if (process.platform !== 'win32') {
  console.log('skip - real-mouse test runs on Windows only');
  process.exit(0);
}
const exe = path.resolve(process.argv[process.argv.indexOf('--exe') + 1]);
const PHOTOS = +(process.env.PB_PHOTOS || 130000);
const VIDEOS = +(process.env.PB_VIDEOS || 3000);
const SHOTS = path.resolve(process.env.PB_SHOTS || 'real-click-shots');
const LIMIT_SWITCH_MS = 2000;
const LIMIT_DIAG_MS = 6000;
const ROOT = process.env.PB_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), 'pb-real-'));
const LIB = path.join(ROOT, 'Pictures');
const VID = path.join(ROOT, 'Videos');
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(SHOTS, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
let pid = 0;
function ui(action, extra = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'win', 'ui.ps1'), '-Action', action];
  if (pid) args.push('-ProcessId', String(pid));
  for (const [k, v] of Object.entries(extra)) args.push(`-${k}`, String(v));
  const out = execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: 90000 }).trim();
  return JSON.parse(out.split('\n').pop());
}
let shotNo = 0;
function shot(name) {
  const file = path.join(SHOTS, `${String(++shotNo).padStart(2, '0')}-${name}.png`);
  try {
    ui('shot', { Path: file });
  } catch (e) {
    log('screenshot failed', e.message);
  }
}

function buildLibrary() {
  if (fs.existsSync(path.join(ROOT, '.built'))) return;
  log(`building library: ${PHOTOS} photos, ${VIDEOS} videos`);
  // Photos: NTFS allows 1023 hard links per file, so link to a few hundred real copies.
  const fixtures = ['IMG_0001.jpg', 'IMG_0002.jpg', 'IMG_0003.jpg'].map((f) => path.join(__dirname, 'fixtures', 'library', '2026', 'Lisbon', f));
  const src = path.join(ROOT, 'src');
  fs.mkdirSync(src, { recursive: true });
  const sources = [];
  for (let k = 0; k < Math.ceil(PHOTOS / 900) + 1; k++) {
    const f = path.join(src, `s${k}.jpg`);
    fs.copyFileSync(fixtures[k % fixtures.length], f);
    sources.push(f);
  }
  for (let i = 0; i < PHOTOS; i++) {
    const y = 2005 + (i % 21);
    const m = String(1 + ((i >> 5) % 12)).padStart(2, '0');
    const d = String(1 + ((i >> 3) % 28)).padStart(2, '0');
    const dir = path.join(LIB, String(y), m);
    if (i < 21 * 12 * 32) fs.mkdirSync(dir, { recursive: true });
    fs.linkSync(sources[Math.floor(i / 900)], path.join(dir, `IMG_${y}${m}${d}_${String(i).padStart(6, '0')}.jpg`));
  }
  // Videos: real H.264 MP4s, separate copies (not links) so Windows must make each thumbnail.
  const ffmpeg = require('ffmpeg-static');
  const base = path.join(src, 'base.mp4');
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', base]);
  for (let i = 0; i < VIDEOS; i++) {
    const y = 2010 + (i % 15);
    const dir = path.join(VID, String(y));
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(base, path.join(dir, `VID_${y}0101_${String(i).padStart(6, '0')}.mp4`));
  }
  fs.writeFileSync(path.join(ROOT, '.built'), '');
  log('library built');
}

function dbGet(sql) {
  const db = new DatabaseSync(path.join(DATA, 'photobot.db'), { readOnly: true });
  try {
    return db.prepare(sql).get();
  } finally {
    db.close();
  }
}
const itemCount = () => {
  try {
    return dbGet('SELECT COUNT(*) AS c FROM items').c;
  } catch {
    return 0;
  }
};
const smartSaved = () => {
  try {
    return !!JSON.parse(dbGet("SELECT value FROM settings WHERE key = 'settings'")?.value || '{}').smart;
  } catch {
    return false;
  }
};

async function until(check, ms, every = 100) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (check()) return Date.now() - start;
    await wait(every);
  }
  return null;
}

(async () => {
  const results = [];
  let app;
  const fail = (msg) => {
    results.push({ ok: false, msg });
    log('FAIL', msg);
  };
  const pass = (msg) => {
    results.push({ ok: true, msg });
    log('ok  ', msg);
  };
  try {
    buildLibrary();
    const expected = PHOTOS + VIDEOS;
    app = spawn(exe, [], {
      env: { ...process.env, PHOTOBOT_DATA_DIR: DATA, PHOTOBOT_SKIP_INTRO: '1', PHOTOBOT_DEFAULT_FOLDERS: `${LIB};${VID}` },
      stdio: 'ignore',
    });
    pid = app.pid;
    log('started BoniGallery, pid', pid);
    const scanMs = await until(() => itemCount() >= expected, 25 * 60000, 2000);
    if (scanMs === null) throw new Error(`scan did not finish: ${itemCount()} of ${expected}`);
    log(`library indexed: ${expected} items in ${(scanMs / 1000).toFixed(0)} s`);
    await wait(3000);

    log('window', JSON.stringify(ui('front')));
    shot('library');

    // Like a person browsing: open Videos and scroll through them, which asks Windows
    // for many video thumbnails.
    log('click Videos', JSON.stringify(ui('click', { Name: 'Videos', Type: 'Button' })));
    await wait(1500);
    ui('wheel', { Name: 'Photos', Count: 40 });
    shot('videos-scrolled');

    // Open Settings and turn face recognition on.
    const nav = ui('click', { Name: 'Settings', Type: 'Button' });
    log('click Settings', JSON.stringify(nav));
    const navMs = await until(() => {
      try {
        ui('find', { Name: 'Recognise people and suggest tags' });
        return true;
      } catch {
        return false;
      }
    }, 30000, 250);
    shot('settings');
    if (navMs === null) fail('Settings page did not open within 30 s of a real click');
    else pass(`Settings opened ${navMs} ms after the click`);

    const before = smartSaved();
    const SWITCH = { Name: 'Recognise people and suggest tags', Type: 'Button|CheckBox' };
    const sw = ui('click', SWITCH);
    log('click switch', JSON.stringify(sw));
    // What a person sees: the switch itself moving (read through UI Automation).
    const seenMs = await until(() => {
      try {
        return ui('find', SWITCH).toggle !== sw.toggle;
      } catch {
        return false;
      }
    }, 60000, 200);
    log(`switch visibly ${seenMs === null ? 'did NOT move' : `moved after ${seenMs} ms`} (was ${sw.toggle})`);
    const swMs = await until(() => smartSaved() !== before, 60000);
    await wait(500);
    shot('after-switch');
    if (swMs === null) fail('the face-recognition switch did nothing within 60 s of a real click');
    else if (swMs > LIMIT_SWITCH_MS) fail(`the face-recognition switch reacted only after ${swMs} ms (limit ${LIMIT_SWITCH_MS} ms)`);
    else pass(`face-recognition switch saved ${swMs} ms after a real click`);

    // Clicking the row's text works too (as in Windows Settings): turns it back.
    const afterOn = smartSaved();
    const lbl = ui('click', { Name: 'Recognise people and suggest tags', Type: 'Text' });
    log('click switch label', JSON.stringify(lbl));
    const lblMs = await until(() => smartSaved() !== afterOn, 15000);
    if (lblMs === null) fail('clicking the text next to the switch did nothing');
    else pass(`clicking the text next to the switch toggled it in ${lblMs} ms`);

    ui('clearclipboard');
    const dg = ui('click', { Name: 'Copy diagnostics', Type: 'Button' });
    log('click Copy diagnostics', JSON.stringify(dg));
    const dgMs = await until(() => ui('clipboard').chars > 100, 60000, 300);
    shot('after-diagnostics');
    if (dgMs === null) fail('Copy diagnostics put nothing on the clipboard within 60 s of a real click');
    else if (dgMs > LIMIT_DIAG_MS) fail(`Copy diagnostics took ${dgMs} ms (limit ${LIMIT_DIAG_MS} ms)`);
    else pass(`Copy diagnostics filled the clipboard ${dgMs} ms after a real click`);
  } catch (e) {
    fail(e.stack || e.message);
    shot('error');
  } finally {
    try {
      const logFile = path.join(DATA, 'photobot.log');
      if (fs.existsSync(logFile)) fs.copyFileSync(logFile, path.join(SHOTS, 'photobot.log'));
    } catch {
      /* ignore */
    }
    try {
      const logFile = path.join(DATA, 'photobot.log');
      console.log('\n--- end of photobot.log ---\n' + fs.readFileSync(logFile, 'utf8').split('\n').slice(-60).join('\n'));
    } catch {
      /* no log */
    }
    if (app) app.kill();
    fs.writeFileSync(path.join(SHOTS, 'result.json'), JSON.stringify(results, null, 1));
    const bad = results.filter((r) => !r.ok);
    console.log(bad.length ? `\n${bad.length} real-click check(s) FAILED.` : '\nAll real-click checks passed.');
    process.exitCode = bad.length ? 1 : 0;
  }
})();
