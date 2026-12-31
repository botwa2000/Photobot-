'use strict';
// The free version's limits in the real app (BONI_PLUS=on). The faces are made up. Run: xvfb-run -a node test/plus-e2e.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright');
const { PhotoDb } = require('../src/main/db');
const { PeopleStore, normalize, EMB_LEN } = require('../src/main/people-store');
const testKey = require('./test-key');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'photobot-plus-'));
const LIB = path.join(TMP, 'library');
const SHOTS = path.join(__dirname, '.tmp', 'plus');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(LIB);
const png = fs.readFileSync(path.join(__dirname, 'fixtures', 'library', 'Old scans', 'scan 1998.png'));
const PHOTOS = 24;
for (let i = 0; i < PHOTOS; i++) fs.writeFileSync(path.join(LIB, `IMG_202401${String(i + 1).padStart(2, '0')}_120000.png`), png);
function direction(seed) {
  let s = seed * 7919 + 13;
  const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296 - 0.5;
  for (let i = 0; i < 20; i++) r();
  return normalize(Float32Array.from({ length: EMB_LEN }, r));
}
const face = (who, shot) => {
  const [a, n] = [direction(who), direction(who * 1000 + shot + 5)];
  return { box: [0.2, 0.2, 0.4, 0.4], score: 0.9, emb: Float32Array.from(a, (v, i) => v + n[i] * 0.5) };
};
let failures = 0;
let cur;
const check = (ok, name) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};
async function until(fn, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true;
  return false;
}
async function launch(data, on) {
  const app = await electron.launch({ args: [ROOT, '--no-sandbox'], cwd: ROOT, env: { ...process.env, PHOTOBOT_DATA_DIR: data, PHOTOBOT_SKIP_INTRO: '1', PHOTOBOT_DEFAULT_FOLDERS: LIB, BONI_PLUS: on ? 'on' : '' } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 880 }).catch(() => {});
  await until(async () => (await page.evaluate(() => window.photobot.stats())).total === PHOTOS);
  return (cur = { app, page, S: (f, a) => page.evaluate(f, a) });
}

(async () => {
  try {
    const used = path.join(TMP, 'used');
    let x = await launch(used, false);
    check((await x.S(() => window.photobot.plus())).full, 'switched off: nothing is limited');
    await x.app.close();
    x = await launch(used, true);
    check((await x.S(() => window.photobot.plus())).full, 'who had the app before keeps everything');
    await x.app.close();

    const data = path.join(TMP, 'new');
    x = await launch(data, true);
    check(!(await x.S(() => window.photobot.plus())).full, 'a new installation is the free version');
    await x.app.close();
    const db = new PhotoDb(path.join(data, 'photobot.db'));
    const ps = new PeopleStore(db);
    const ids = db.db.prepare('SELECT id FROM items ORDER BY id').all().map((r) => r.id);
    db.tx(() => ids.forEach((id, i) => {
      ps.storeFaces(id, i < 20 ? [face(1 + Math.floor(i / 4), i)] : []);
    }));
    db.setSetting('settings', { ...db.getSetting('settings', {}), smart: true });
    db.close();

    x = await launch(data, true);
    const { app, page, S } = x;
    check(!(await S(() => window.photobot.plus())).full, 'and stays the free version at the next start');
    await testKey.accept(app);
    const groups = async () => (await S(() => window.photobot.aiGroups())).map((g) => g.id ?? g.grp);
    const name = (g, n) => S(([a, b]) => window.photobot.aiNameGroup(a, b), [g, n]);
    const all = await groups();
    check(all.length === 5, `five unnamed people (${all.length})`);
    for (const [i, n] of ['Anna', 'Ben', 'Carla'].entries()) check(!(await name(all[i], n)).limit, `${n} can be named`);
    check((await name(all[3], 'Dora')).limit === true && !(await S(() => window.photobot.aiPeople())).some((p) => p.name === 'Dora'), 'a fourth person is not, and nothing is changed');
    check(!(await name(all[3], 'Anna')).limit, 'more photos of a named person always work');
    await page.click('.nav-item[data-route="people"]');
    await page.click('button:has-text("Add name")');
    await page.fill('#ask-input', 'Emil');
    await page.click('#ask-ok');
    await page.waitForSelector('#confirm[open] >> text=recognises 3 people');
    await page.screenshot({ path: path.join(SHOTS, '1-people.png') });
    await page.click('#confirm-cancel');

    const items = (await S(() => window.photobot.stats())).total;
    check(items === PHOTOS, 'all photos are there');
    await page.click('.nav-item[data-route="library"]');
    await page.waitForSelector('.tile');
    await page.keyboard.press('Control+a');
    await page.click('#sel-compress');
    await page.waitForSelector('#compress[open] >> text=10 files at a time');
    await page.screenshot({ path: path.join(SHOTS, '2-compress.png') });
    await page.click('#compress [data-cancel]');
    const refused = await S(async (l) => window.photobot.compressStart(l, 'mid', 'copy').then(() => false, () => true), ids.slice(0, 11));
    check(refused, 'eleven files at once are refused by the app itself too');
    await page.click('.nav-item[data-route="settings"]');
    await page.waitForSelector('#plus-site');
    await page.locator('#key-state').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, '3-settings.png') });

    await testKey.link(app, `bonigallery://key/${testKey.key(['bonigallery'])}`);
    check(await until(async () => /Your key is active/.test(await page.textContent('#toast'))), 'the link in the e-mail is answered');
    check(!(await name((await groups())[0], 'Emil')).limit, 'and names people without a limit');
    await app.close();
  } catch (e) {
    failures++;
    console.log('FAIL', e.stack || e);
    await cur?.page.screenshot({ path: path.join(SHOTS, 'error.png') }).catch(() => {});
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
  process.exit(failures ? 1 : 0);
})();
