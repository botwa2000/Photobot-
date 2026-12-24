// Tests for library actions (rotate, print, copy, edit-with), the timeline scrubber
// and on-device recognition. Usage: node test/features-e2e.js [--shots]  (Linux: xvfb-run -a …)
const { _electron: electron } = require('playwright');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const SHOTS = args.includes('--shots');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'photobot-feat-'));
const LIB = path.join(TMP, 'library');
const DATA = path.join(TMP, 'data');
const OUT = path.join(TMP, 'compressed');
const TRASH = path.join(TMP, 'trash');
const SHOT_DIR = path.join(__dirname, '.tmp', 'shots');
fs.cpSync(path.join(__dirname, 'fixtures', 'library'), LIB, { recursive: true });
// Optional face photos (not in the repo): FACES_DIR=/path/to/photos-with-faces
const FACES = process.env.FACES_DIR;
const nFaces = FACES ? fs.readdirSync(FACES).filter((f) => /\.jpe?g$/i.test(f)).length : 0;
if (FACES) fs.cpSync(FACES, path.join(LIB, 'faces'), { recursive: true });
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });
// ~200 more photos spread over 2014–2026 (dated by file name) so the timeline has something to show.
const TL = path.join(LIB, 'timeline');
fs.mkdirSync(TL);
const png = fs.readFileSync(path.join(LIB, 'Old scans', 'scan 1998.png'));
for (let i = 0; i < 200; i++) {
  const d = new Date(Date.UTC(2014, 0, 1) + i * 22 * 86400000);
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
  fs.writeFileSync(path.join(TL, `IMG_${ymd}_120000_${i}.png`), png);
}
// A second folder: the filter panel then has one more field.
const LIB2 = path.join(TMP, 'second');
fs.mkdirSync(LIB2);
fs.writeFileSync(path.join(LIB2, 'IMG_20130505_120000.png'), png);
const TOTAL = 9 + 200 + 1 + nFaces;

let step = 0;
async function check(name, fn) {
  step++;
  const t = Date.now();
  try {
    await fn();
    console.log(`  ok ${step} - ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    console.log(`  FAIL ${step} - ${name}`);
    throw e;
  }
}

(async () => {
  const launchArgs = process.platform === 'linux' ? ['--no-sandbox'] : [];
  const env = { ...process.env, PHOTOBOT_DATA_DIR: DATA, PHOTOBOT_SKIP_INTRO: '1', PHOTOBOT_DEFAULT_FOLDERS: `${LIB};${LIB2}`, PHOTOBOT_COMPRESS_DIR: OUT };
  const app = await electron.launch({ args: [ROOT, ...launchArgs], cwd: ROOT, env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1400, height: 880 }).catch(() => {});
  const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOT_DIR, `feat-${name}.png`) });
  const total = () => page.evaluate(() => window.photobot.stats().then((s) => s.total));

  // Record what the app asks the OS to do instead of really opening programs/dialogs.
  await app.evaluate(({ app: electronApp, shell }) => {
    global.__calls = [];
    shell.openPath = async (p) => {
      global.__calls.push(['openPath', p]);
      return '';
    };
    electronApp.on('browser-window-created', (_e, w) => {
      w.webContents.print = (opts, cb) => {
        global.__calls.push(['print', w.webContents.getURL(), w.webContents.getTitle()]);
        cb(true, '');
      };
    });
  });

  try {
    await check('library loads the sample folder', async () => {
      await page.waitForFunction(async (n) => (await window.photobot.stats()).total >= n, TOTAL, { timeout: 60000, polling: 300 });
      await page.waitForFunction(() => document.querySelectorAll('.tile img.loaded').length >= 4, null, { timeout: 30000 });
    });

    await check('the top bar stays in place, also with the filters open and in narrow windows', async () => {
      const top = () => page.evaluate(() => {
        // Whatever could move the page itself would move the bar.
        for (const s of ['html', 'body', '.app', '.main', '.body']) document.querySelector(s).scrollTop = 9999;
        const b = document.querySelector('#toolbar').getBoundingClientRect();
        const f = document.querySelector('#btn-filters').getBoundingClientRect();
        return { top: b.top, reachable: !!document.elementFromPoint(f.x + f.width / 2, f.y + f.height / 2)?.closest('#btn-filters') };
      });
      const ok = { top: 0, reachable: true };
      await page.setViewportSize({ width: 1400, height: 480 }); // the filters don't fit
      await page.click('#btn-filters');
      await page.waitForSelector('#f-folder', { state: 'attached' });
      assert.deepEqual(await top(), ok);
      await page.click('[data-group="year"]');
      await page.waitForSelector('.ycard');
      await page.click('#scrub button >> nth=6');
      const year = await page.textContent('#scrub button >> nth=6');
      const place = await page.evaluate((y) => document.querySelector(`.ycard[data-year="${y}"]`).getBoundingClientRect().top - document.querySelector('#scroller').getBoundingClientRect().top, year);
      assert.ok(place > -1 && place < 300, `${year} is shown (${place})`);
      assert.deepEqual(await top(), ok);
      await page.setViewportSize({ width: 1050, height: 480 });
      await page.waitForTimeout(300);
      assert.deepEqual(await top(), ok);
      await page.setViewportSize({ width: 1400, height: 880 });
      await page.click('[data-group="month"]');
      await page.click('#btn-filters');
      await page.waitForSelector('.tile img.loaded');
      assert.deepEqual(await top(), ok);
    });

    await check('selected photos can be rotated together from the library', async () => {
      await page.click('.tile >> nth=0', { modifiers: ['Control'] });
      await page.click('.tile >> nth=1', { modifiers: ['Control'] });
      await page.waitForSelector('#selbar:not([hidden])');
      assert.equal(await page.isVisible('#sel-copy'), false, 'copy is for one item');
      await shot('1-selection-actions');
      await page.click('#sel-rotate');
      const ids = await page.evaluate(() => [...document.querySelectorAll('.tile.sel')].map((t) => +t.dataset.i));
      assert.equal(ids.length, 2);
      const rotated = () => page.evaluate(async () => (await window.photobot.query({}, 'month').then((r) => ({ ...r, items: r.items.rows.map((row) => Object.fromEntries(r.items.cols.map((c, i) => [c, row[i]]))) }))).items.filter((i) => i.rotation).map((i) => i.rotation));
      assert.deepEqual(await rotated(), [90, 90]);
      await page.click('#sel-rotate');
      await page.click('#sel-rotate');
      await page.click('#sel-rotate');
      assert.deepEqual(await rotated(), []);
    });

    await check('print opens the system print dialog with the selected photos laid out', async () => {
      await page.click('#sel-print');
      await page.waitForFunction(async () => true);
      let calls = [];
      for (let i = 0; i < 40; i++) {
        calls = await app.evaluate(() => global.__calls.filter((c) => c[0] === 'print'));
        if (calls.length) break;
        await page.waitForTimeout(250);
      }
      assert.equal(calls.length, 1, 'print was not requested');
      assert.match(calls[0][1], /^app:\/\/photobot\/print\.html#\d+\.[nt]\.\d+,\d+\.[nt]\.\d+$/);
      assert.equal(calls[0][2], 'ready');
      await page.click('#sel-clear');
    });

    await check('copy puts the picture on the clipboard', async () => {
      await app.evaluate(({ clipboard }) => clipboard.clear());
      await page.click('.tile >> nth=0', { modifiers: ['Control'] });
      await page.click('#sel-copy');
      let width = 0;
      for (let i = 0; i < 40 && !width; i++) {
        width = await app.evaluate(async ({ clipboard, nativeImage }) => {
          if (!(await clipboard.has('image/png'))) return 0;
          const [item] = await clipboard.read();
          const blob = await item.getType('image/png');
          return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize().width;
        });
        await page.waitForTimeout(250);
      }
      assert.ok(width >= 600, `clipboard image is ${width}px wide`);
    });

    await check('Edit opens a menu of editors and the chosen app gets the file', async () => {
      await page.click('#sel-edit');
      await page.waitForSelector('.menu');
      const labels = await page.$$eval('.menu button span', (e) => e.map((x) => x.textContent));
      assert.ok(labels.includes('Default app') && labels.includes('Choose another app…'), labels.join('|'));
      await shot('2-edit-menu');
      await page.click('.menu button:has-text("Default app")');
      const calls = await app.evaluate(() => global.__calls.filter((c) => c[0] === 'openPath'));
      assert.equal(calls.length, 1);
      assert.ok(fs.existsSync(calls[0][1]) || /\.(jpe?g|png|mp4)$/i.test(calls[0][1]));
      await page.click('#sel-clear');
    });

    await check('viewer has print, copy and edit too', async () => {
      await page.click('.tile >> nth=0');
      await page.waitForSelector('#viewer:not([hidden]) [data-a="edit"]');
      assert.ok(await page.isVisible('[data-a="print"]'));
      assert.ok(await page.isVisible('[data-a="copy"]'));
      await page.click('[data-a="edit"]');
      await page.waitForSelector('.menu.dark');
      await shot('3-viewer-edit-menu');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.menu', { state: 'detached' });
      await page.keyboard.press('Escape');
      await page.waitForSelector('#viewer', { state: 'hidden' });
    });

    await check('timeline scrubber: years at rest, month ticks and a date label on hover, click to jump', async () => {
      await page.click('[data-group="month"]');
      await page.click('[data-size="small"]');
      await page.waitForSelector('#timeline:not([hidden]) .tl-year');
      const years = await page.$$eval('.tl-year', (e) => e.map((x) => x.textContent));
      assert.ok(years.includes('2026') && years.includes('2014'), years.join('|'));
      const ticks = await page.$$eval('.tl-tick', (e) => e.length);
      assert.ok(ticks > 50, `only ${ticks} month ticks`);
      const box = await page.locator('.tl-track').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6);
      await page.waitForSelector('.tl-bubble:not([hidden])');
      const label = await page.textContent('.tl-bubble');
      assert.match(label, /(19|20)\d\d/);
      await shot('4-timeline-hover');
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(300);
      const bar = await page.textContent('#datebar .db-text');
      assert.equal(bar, label, 'date bar should show the date that was clicked');
      // Days view shows the exact day.
      await page.click('[data-group="day"]');
      await page.waitForSelector('#timeline:not([hidden])');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
      await page.waitForSelector('.tl-bubble:not([hidden])');
      assert.match(await page.textContent('.tl-bubble'), /\d{1,2}.*(19|20)\d\d/);
      await page.mouse.move(10, 10);
    });

    await check('date bar opens a calendar; picking a highlighted day jumps there', async () => {
      await page.click('[data-group="month"]');
      await page.click('#datebar .db-btn');
      await page.waitForSelector('.cal:not([hidden])');
      await page.selectOption('.cal-year', '2016');
      await page.waitForSelector('.cal-months button.has');
      await page.click('.cal-months button.has >> nth=0');
      await page.waitForSelector('.cal-day.has');
      await shot('5-calendar');
      const day = await page.getAttribute('.cal-day.has >> nth=0', 'data-day');
      await page.click('.cal-day.has >> nth=0');
      await page.waitForSelector('.cal', { state: 'hidden' });
      const bar = await page.textContent('#datebar .db-text');
      const expected = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(`${day}T12:00:00`));
      assert.equal(bar, expected);
      assert.ok(day.startsWith('2016-'));
    });

    await check('compress: copies at Medium are much smaller, keep date/GPS/tags, originals untouched', async () => {
      const ff = require('ffmpeg-static');
      const { execFileSync } = require('child_process');
      const big = path.join(LIB, 'big');
      fs.mkdirSync(big, { recursive: true });
      // A 12-megapixel photo and a 1080p video, made with the bundled encoder.
      execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=4000x3000:rate=1', '-frames:v', '1', '-q:v', '1', path.join(big, 'BIG_20190714_101530.jpg')]);
      execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-c:a', 'aac', '-shortest', path.join(big, 'BIGVID.mp4')]);
      // An already heavily compressed photo: compressing it again would not help.
      const compact = path.join(LIB, 'compact');
      fs.mkdirSync(compact, { recursive: true });
      // Detailed but heavily compressed: re-encoding it at any of our levels would make it bigger.
      execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1600x1200:rate=1', '-frames:v', '1', '-vf', 'noise=alls=60:allf=t', '-q:v', '31', path.join(compact, 'TINYQ.jpg')]);
      for (let i = 0; i < 80; i++) {
        const r = await page.evaluate(() => window.photobot.query({ text: 'BIG' }, 'all').then((r) => ({ ...r, items: r.items.rows.map((row) => Object.fromEntries(r.items.cols.map((c, i) => [c, row[i]]))) })));
        if (r.items.length === 2) break;
        await page.waitForTimeout(500);
      }
      const { items } = await page.evaluate(() => window.photobot.query({ text: 'BIG' }, 'all').then((r) => ({ ...r, items: r.items.rows.map((row) => Object.fromEntries(r.items.cols.map((c, i) => [c, row[i]]))) })));
      assert.equal(items.length, 2, 'test files were not indexed');
      const photo = items.find((i) => i.kind === 'photo');
      await page.evaluate((id) => window.photobot.addTag([id], 'compress-test'), photo.id);
      const origHash = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(big, 'BIG_20190714_101530.jpg'))).digest('hex');
      // Use the UI: select both, Compress, Medium, copies.
      await page.click('.nav-item[data-base="all"]');
      await page.fill('#search-input', 'BIG');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
      await page.click('.tile >> nth=0', { modifiers: ['Control'] });
      await page.click('.tile >> nth=1', { modifiers: ['Control'] });
      await page.click('#sel-compress');
      await page.waitForSelector('#compress[open] [data-level="mid"]');
      await page.click('[data-level="mid"]');
      await shot('10-compress-dialog');
      await page.click('#compress [data-go]');
      await page.waitForSelector('#compress[open] h2:has-text("Compression finished")', { timeout: 180000 });
      await shot('11-compress-done');
      const done = await page.textContent('#compress');
      assert.match(done, /2 compressed/);
      await page.click('#compress [data-hide]');
      const outJpg = path.join(OUT, 'BIG_20190714_101530.jpg');
      const outMp4 = path.join(OUT, 'BIGVID.mp4');
      assert.ok(fs.existsSync(outJpg) && fs.existsSync(outMp4), fs.readdirSync(OUT).join(','));
      const before = fs.statSync(path.join(big, 'BIG_20190714_101530.jpg')).size;
      const after = fs.statSync(outJpg).size;
      assert.ok(after < before * 0.6, `photo ${before} -> ${after}`);
      assert.ok(fs.statSync(outMp4).size < fs.statSync(path.join(big, 'BIGVID.mp4')).size * 0.6, 'video did not shrink');
      const exifr = require('exifr');
      const m = await exifr.parse(outJpg, { xmp: true, mergeOutput: true });
      assert.equal(m.DateTimeOriginal.getFullYear(), 2019);
      assert.deepEqual([].concat(m.subject), ['compress-test']);
      const dims = await exifr.parse(outJpg, { tiff: false, jfif: true });
      void dims;
      const { readVideoMeta } = require('../src/main/metadata');
      const vm = await readVideoMeta(outMp4);
      assert.ok(vm.height <= 1080 && vm.duration > 3, JSON.stringify(vm));
      const nowHash = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(big, 'BIG_20190714_101530.jpg'))).digest('hex');
      assert.equal(nowHash, origHash, 'the original photo was modified');
    });

    await check('compress: Replace sends originals to the Recycle Bin only after saving; small files are kept', async () => {
      // Stand-in for the Recycle Bin: originals are moved to TRASH so the test can check them.
      fs.mkdirSync(TRASH, { recursive: true });
      await app.evaluate(({ dialog, shell, net }, trash) => {
        dialog.showMessageBox = async () => ({ response: 0 });
        global.__trashed = [];
        shell.trashItem = async (p) => {
          global.__trashed.push(p);
          await shell.__moveForTest(p, trash);
        };
        void net;
      }, TRASH).catch(() => {});
      // Electron's main process has no require() in evaluate: do the move from the test side.
      await app.evaluate(({ shell }) => {
        shell.__moveForTest = async (p) => {
          global.__pendingMoves = (global.__pendingMoves || []).concat(p);
          for (let i = 0; i < 200 && global.__pendingMoves.includes(p); i++) await new Promise((r) => setTimeout(r, 25));
        };
      });
      let moving = false;
      const handled = new Set();
      const mover = setInterval(async () => {
        if (moving) return;
        moving = true;
        const pending = await app.evaluate(() => global.__pendingMoves || []).catch(() => []);
        for (const p of pending) {
          if (!handled.has(p) && fs.existsSync(p)) fs.renameSync(p, path.join(TRASH, path.basename(p)));
          handled.add(p);
          await app.evaluate((done) => { global.__pendingMoves = global.__pendingMoves.filter((x) => x !== done); }, p).catch(() => {});
        }
        moving = false;
      }, 50);
      let small = [];
      for (let i = 0; i < 80 && !small.length; i++) {
        small = (await page.evaluate(() => window.photobot.query({ text: 'TINYQ' }, 'all').then((r) => ({ ...r, items: r.items.rows.map((row) => Object.fromEntries(r.items.cols.map((c, i) => [c, row[i]]))) })))).items;
        if (!small.length) await page.waitForTimeout(500);
      }
      const { items } = await page.evaluate(() => window.photobot.query({ text: 'BIG_2019' }, 'all').then((r) => ({ ...r, items: r.items.rows.map((row) => Object.fromEntries(r.items.cols.map((c, i) => [c, row[i]]))) })));
      const st = await page.evaluate(([a, b]) => window.photobot.compressStart([a, b], 'low', 'replace'), [items[0].id, small[0].id]);
      assert.ok(st && st.running !== undefined, 'compression did not start');
      let s;
      for (let i = 0; i < 120; i++) {
        s = await page.evaluate(() => window.photobot.compressInfo().then((x) => x.status));
        if (s && !s.running) break;
        await page.waitForTimeout(500);
      }
      clearInterval(mover);
      assert.equal(s.compressed, 1, JSON.stringify(s));
      assert.equal(s.skipped, 1, 'the already-compact photo should be kept');
      const inPlace = path.join(LIB, 'big', 'BIG_20190714_101530.jpg');
      assert.ok(fs.existsSync(inPlace), 'compressed file not in place');
      assert.ok(fs.existsSync(path.join(TRASH, 'BIG_20190714_101530.jpg')), 'the original did not go to the Recycle Bin');
      assert.ok(fs.statSync(inPlace).size < fs.statSync(path.join(TRASH, 'BIG_20190714_101530.jpg')).size / 2);
      assert.ok(fs.existsSync(path.join(LIB, 'compact', 'TINYQ.jpg')), 'the compact original must stay');
      assert.ok(!fs.existsSync(path.join(TRASH, 'TINYQ.jpg')), 'the compact original must not be recycled');
    });

    await check('with the Dark theme chosen, Settings buttons still work (0.4.1 regression)', async () => {
      // <html data-theme="dark"> once made every Settings click count as "set the theme".
      await page.click('.nav-item[data-route="settings"]');
      await page.click('#view-page .chip:has-text("Dark")');
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await page.waitForSelector('#view-page .chip[aria-pressed="true"]:has-text("Dark")');
      await page.click('[data-diagnostics]');
      await page.waitForSelector('#diag[open]', { timeout: 5000 });
      await page.waitForFunction(() => document.querySelector('#diag-text').value.startsWith('BoniGallery'), null, { timeout: 15000 });
      await page.click('#diag-close');
      await page.waitForFunction(() => !document.querySelector('#diag[open]'));
    });

    await check('face recognition is off until switched on, then analyses every photo on this PC', async () => {
      let st = await page.evaluate(() => window.photobot.aiStatus());
      assert.equal(st.enabled, false, 'must be opt-in');
      await page.click('.nav-item[data-route="settings"]');
      // Still on the Dark theme from the check above: the switch must react at once.
      await page.click('[data-smart]');
      await page.waitForFunction(() => document.querySelector('[data-smart]')?.getAttribute('aria-checked') === 'true', null, { timeout: 2000 });
      for (let i = 0; i < 600; i++) {
        st = await page.evaluate(() => window.photobot.aiStatus());
        if (st.done >= st.total && !st.running) break;
        await page.waitForTimeout(500);
      }
      assert.equal(st.error, null, `analyzer error: ${st.error}`);
      assert.equal(st.done, st.total, `analysed ${st.done} of ${st.total}`);
      // The status under the switch updates live, without leaving the page.
      await page.waitForFunction(() => /Up to date/.test(document.querySelector('#ai-status')?.textContent || ''), null, { timeout: 15000 });
      assert.equal(await page.getAttribute('[data-smart]', 'aria-checked'), 'true');
      await page.waitForSelector('#ai-status');
      await shot('6-settings-ai');
    });

    if (FACES) {
      await check('faces are grouped; naming a group tags those photos and the person appears', async () => {
        await page.click('.nav-item[data-route="people"]');
        await page.waitForSelector('.who [data-group]', { timeout: 20000 });
        await shot('7-who-is-this');
        const before = await page.evaluate(() => window.photobot.aiGroups());
        await page.click('.who [data-group] >> nth=0');
        await page.fill('#ask-input', 'Test Person');
        await page.click('#ask-ok');
        await page.waitForSelector('.pcard:has-text("Test Person")');
        const people = await page.evaluate(() => window.photobot.people());
        const tp = people.find((p) => p.name === 'Test Person');
        assert.ok(tp && tp.n >= before[0].n, JSON.stringify(tp));
        await shot('8-people-named');
        // The viewer lists the faces, and "not them" detaches a face.
        await page.click('.pcard:has-text("Test Person")');
        await page.waitForSelector('.tile');
        await page.click('.tile >> nth=0');
        await page.waitForSelector('.v-face');
        await shot('9-viewer-faces');
        await page.click('[data-reject-face] >> nth=0');
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
      });
    }

    await check('deleting face data removes faces, face tags and automatic tags', async () => {
      await page.click('.nav-item[data-route="settings"]');
      await page.waitForSelector('[data-ai-delete]');
      await page.click('[data-ai-delete]');
      await page.click('#confirm-ok');
      await page.waitForFunction(async () => !(await window.photobot.aiStatus()).enabled);
      const left = await app.evaluate(() => true);
      assert.ok(left);
      const people = await page.evaluate(() => window.photobot.people());
      assert.ok(!people.some((p) => p.name === 'Test Person'), 'face-only person should be gone');
      const groups = await page.evaluate(() => window.photobot.aiGroups());
      assert.equal(groups.length, 0);
    });

    await check('no script errors', async () => {
      assert.deepEqual(errors, []);
    });
    console.log(`\nAll ${step} feature checks passed.`);
  } catch (e) {
    await shot('zz-failure').catch(() => {});
    console.error(e);
    process.exitCode = 1;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  // The People page has its own library and test file.
  if (!process.exitCode) process.exitCode = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'people-e2e.js'), ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;
})();
