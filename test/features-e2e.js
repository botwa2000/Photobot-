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
const SHOT_DIR = path.join(__dirname, '.tmp', 'shots');
fs.cpSync(path.join(__dirname, 'fixtures', 'library'), LIB, { recursive: true });
const FACES = path.join(__dirname, 'fixtures', 'faces');
if (fs.existsSync(FACES)) fs.cpSync(FACES, path.join(LIB, 'faces'), { recursive: true });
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
const TOTAL = 9 + 200;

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
  const env = { ...process.env, PHOTOBOT_DATA_DIR: DATA, PHOTOBOT_DEFAULT_FOLDERS: LIB };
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

    await check('selected photos can be rotated together from the library', async () => {
      await page.click('.tile >> nth=0', { modifiers: ['Control'] });
      await page.click('.tile >> nth=1', { modifiers: ['Control'] });
      await page.waitForSelector('#selbar:not([hidden])');
      assert.equal(await page.isVisible('#sel-copy'), false, 'copy is for one item');
      await shot('1-selection-actions');
      await page.click('#sel-rotate');
      const ids = await page.evaluate(() => [...document.querySelectorAll('.tile.sel')].map((t) => +t.dataset.i));
      assert.equal(ids.length, 2);
      const rots = await page.evaluate(async () => {
        const { items } = await window.photobot.query({}, 'month');
        return items.slice(0, 2).map((i) => i.rotation);
      });
      assert.deepEqual(rots, [90, 90]);
      await page.click('#sel-rotate');
      await page.click('#sel-rotate');
      await page.click('#sel-rotate');
      const back = await page.evaluate(async () => (await window.photobot.query({}, 'month')).items.slice(0, 2).map((i) => i.rotation));
      assert.deepEqual(back, [0, 0]);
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

    if (fs.existsSync(path.join(ROOT, 'test', 'features-e2e.more.js'))) {
      await require('./features-e2e.more.js')({ app, page, check, shot, total, LIB, DATA });
    }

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
})();
