'use strict';
// The People page, clicked through in the real app: questions, merge, undo, review, split,
// hide, rename. The faces are made up (numbers, not pictures), so no real person is in the repo.
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const { PhotoDb } = require('../src/main/db');
const { PeopleStore, normalize, EMB_LEN } = require('../src/main/people-store');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'photobot-people-'));
const LIB = path.join(TMP, 'library');
const DATA = path.join(TMP, 'data');
const SHOT_DIR = path.join(__dirname, '.tmp', 'shots');
const SHOTS = process.argv.includes('--shots');
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(LIB);
const png = fs.readFileSync(path.join(__dirname, 'fixtures', 'library', 'Old scans', 'scan 1998.png'));
const PHOTOS = 40;
for (let i = 0; i < PHOTOS; i++) fs.writeFileSync(path.join(LIB, `IMG_202401${String((i % 28) + 1).padStart(2, '0')}_1200${String(i).padStart(2, '0')}.png`), png);

function direction(seed) {
  let s = seed * 7919 + 13;
  const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296 - 0.5;
  for (let i = 0; i < 20; i++) r();
  return normalize(Float32Array.from({ length: EMB_LEN }, r));
}
const face = (who, shot, toward = who, share = 0) => {
  const [a, t, n] = [direction(who), direction(toward), direction(who * 1000 + shot + 5)];
  return { box: [0.2, 0.2, 0.4, 0.4], score: 0.9, emb: Float32Array.from(a, (v, i) => v * (1 - share) + t[i] * share + n[i] * 0.5) };
};

let step = 0;
async function check(name, fn) {
  step++;
  try {
    await fn();
    console.log(`  ok ${step} - ${name}`);
  } catch (e) {
    console.log(`  FAIL ${step} - ${name}`);
    throw e;
  }
}

/** Waits until an async check is true (page.waitForFunction doesn't wait for promises). */
async function until(fn, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true;
  return false;
}

async function launch() {
  const args = [ROOT, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const app = await electron.launch({ args, cwd: ROOT, env: { ...process.env, PHOTOBOT_DATA_DIR: DATA, PHOTOBOT_SKIP_INTRO: '1', PHOTOBOT_DEFAULT_FOLDERS: LIB } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 880 }).catch(() => {});
  return { app, page };
}

(async () => {
  let { app, page } = await launch();
  const errors = [];
  let failed = false;
  try {
    await until(async () => (await page.evaluate(() => window.photobot.folders()))[0]?.status === 'ready' && (await page.evaluate(() => window.photobot.stats())).total === PHOTOS, 60000);
    await app.close();

    // 1: 10 photos, 2: 8 photos that look a bit like 1, 3: 6 photos, 4: 4 photos
    const db = new PhotoDb(path.join(DATA, 'photobot.db'));
    const ps = new PeopleStore(db);
    const ids = db.db.prepare('SELECT id FROM items ORDER BY id').all().map((r) => r.id);
    const who = (i) => (i < 10 ? face(1, i) : i < 18 ? face(2, i, 1, 0.4) : i < 24 ? face(3, i) : i < 28 ? face(4, i) : null);
    db.tx(() => ids.forEach((id, i) => {
      ps.storeFaces(id, [who(i)].filter(Boolean));
      db.db.prepare('INSERT INTO ai_done(item_id, version) VALUES(?, 2)').run(id);
    }));
    db.setSetting('settings', { ...db.getSetting('settings', {}), smart: true });
    db.close();

    ({ app, page } = await launch());
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOT_DIR, `people-${name}.png`) });
    const people = () => page.evaluate(() => window.photobot.people().then((l) => l.map((p) => `${p.name}:${p.n}`).sort().join()));
    const isPeople = async (want) => assert.ok(await until(async () => (await people()) === want), `want ${want}, have ${await people()}`);
    const name = async (text) => {
      await page.fill('#ask-input', text);
      await page.click('#ask-ok');
    };
    const undo = () => page.click('#toast button');
    await page.click('.nav-item[data-route="people"]');

    await check('similar faces are listed under "Who is this?", and a look-alike pair is asked about', async () => {
      await page.waitForSelector('.who');
      assert.equal(await page.locator('.who').count(), 4);
      assert.equal(await page.locator('.q-card .q-side').count(), 2);
      await shot('1-overview');
    });

    await check('naming a group makes a person', async () => {
      await page.click('.who:has-text("10 photos") [data-group]');
      await name('Anna');
      await isPeople('Anna:10');
      await page.click('.who:has-text("6 photos") [data-group]');
      await name('Berta');
      await isPeople('Anna:10,Berta:6');
    });

    await check('"Same person" merges the two, Undo takes it back', async () => {
      await page.click('[data-answer="same"]');
      await isPeople('Anna:18,Berta:6');
      await undo();
      await isPeople('Anna:10,Berta:6');
    });

    await check('"Different people" is remembered', async () => {
      await page.click('[data-answer="different"]');
      await page.waitForSelector('.q-card', { state: 'detached' });
    });

    await check('ticking two people and Merge asks for the name to keep', async () => {
      await page.hover('.pcard:has-text("Anna")');
      await page.click('.pcard:has-text("Anna") .pick');
      assert.equal(await page.isDisabled('[data-merge]'), true);
      await page.click('.pcard:has-text("Berta")'); // the whole card is a tick box now
      await shot('2-selected');
      await page.click('[data-merge]');
      assert.equal(await page.inputValue('#ask-input'), 'Anna', 'suggests the one with more photos');
      await page.click('#ask-ok');
      await isPeople('Anna:16');
      await page.waitForSelector('.selbar.stick', { state: 'hidden' });
    });

    await check('splitting: pick one wrong face, "Select similar" finds the others, move them', async () => {
      await page.hover('.pcard:has-text("Anna")');
      await page.click('.pcard:has-text("Anna") [data-more]');
      await page.click('.menu button:has-text("Review faces")');
      await page.waitForSelector('.fpick');
      assert.equal(await page.locator('.fpick').count(), 16);
      const cluster = await page.evaluate(async () => {
        const id = (await window.photobot.aiPeople())[0].id;
        return (await window.photobot.aiCluster({ kind: 'person', id })).faces;
      });
      const wrong = cluster.filter((f) => ids.indexOf(f.itemId) >= 18).map((f) => f.face);
      assert.equal(wrong.length, 6);
      await page.click(`[data-face="${wrong[0]}"]`);
      await page.click('[data-similar]');
      await page.waitForFunction(() => document.querySelectorAll('.fpick[aria-pressed="true"]').length === 6);
      await shot('3-split');
      await page.click('[data-move]');
      await name('Carla');
      await isPeople('Anna:10,Carla:6');
      await page.waitForFunction(() => document.querySelectorAll('.fpick').length === 10);
    });

    await check('"Not Anna" takes a face out; Escape goes back', async () => {
      await page.click('.fpick >> nth=0');
      await page.click('[data-out]');
      await isPeople('Anna:9,Carla:6');
      await undo();
      await isPeople('Anna:10,Carla:6');
      await page.click('[data-back]');
      await page.waitForSelector('.pcard:has-text("Carla")');
    });

    await check("strangers can be hidden and shown again", async () => {
      await page.hover('.who:has-text("4 photos")');
      await page.click('.who:has-text("4 photos") [data-more]');
      await page.click('.menu button:has-text("Don\'t show")');
      await page.waitForFunction(() => document.querySelectorAll('.who').length === 1);
      await page.click('[data-toggle-hidden]');
      await page.click('[data-show]');
      await page.click('[data-toggle-hidden]');
      await page.waitForFunction(() => document.querySelectorAll('.who').length === 2);
    });

    await check('renaming to an existing name makes them one person', async () => {
      await page.hover('.pcard:has-text("Carla")');
      await page.click('.pcard:has-text("Carla") [data-more]');
      await page.click('.menu button:has-text("Rename")');
      await name('Anna');
      await isPeople('Anna:16');
    });

    await check('a person\'s card opens their photos', async () => {
      await page.click('.pcard:has-text("Anna")');
      await page.waitForSelector('.tile');
      assert.equal(await page.locator('.tile').count(), 16);
    });

    await check('no script errors', async () => assert.deepEqual(errors, []));
    console.log(`\nAll ${step} People page checks passed.`);
  } catch (e) {
    failed = true;
    if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, 'people-zz-failure.png') }).catch(() => {});
    console.error(e, errors);
  }
  await app.close().catch(() => {});
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  process.exit(failed ? 1 : 0);
})();
