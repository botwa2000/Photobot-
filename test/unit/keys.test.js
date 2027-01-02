// Activation keys: what is accepted, what is not. The same file in BoniDMS, BoniGallery and BoniPDF.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { all, check, clean, printOf } = require('../../src/main/keys');
const config = require('../../src/main/keys.json');

const ALL = Object.keys(config.names);
const own = config.app;
const others = ALL.filter((a) => a !== own);
const codes = ['ABCD0123EFGH4567', 'JKMN89PQRSTVWXYZ', '0000111122223333', 'ZZZZYYYYXXXXWWWW'];
const group = (apps, kind, ...list) => ({ apps, kind, prints: Buffer.concat(list.map(printOf).sort(Buffer.compare)) });
const groups = [group([own], 'free', codes[0], codes[3]), group(ALL, 'paid', codes[1]), group(others, 'paid', codes[2])];

test('a key for this app and a combined key are accepted', () => {
  assert.deepEqual(check('BONITEST-ABCD-0123-EFGH-4567', groups), { status: 'ok', apps: [config.names[own]], kind: 'free' });
  assert.equal(check('BONITEST-ZZZZ-YYYY-XXXX-WWWW', groups).status, 'ok');
  const more = check('BONITOOL-JKMN-89PQ-RSTV-WXYZ', groups);
  assert.deepEqual([more.status, more.apps.length, more.kind], ['ok', 3, 'paid']);
});
test('a key for another app is recognised as that', () => {
  assert.equal(check('BONITOOL-0000-1111-2222-3333', groups).status, 'other');
});
test('typing it by hand: small letters, missing dashes, line breaks, O for 0 and l for 1 do no harm', () => {
  for (const k of ['bonitool-jkmn-89pq-rstv-wxyz', ' BONITOOL JKMN89PQ\r\nRSTVWXYZ ']) assert.equal(check(k, groups).status, 'ok', k);
  assert.equal(clean('bonitool-oooo-iill-2222-3333'), 'BONITOOL-0000-1111-2222-3333');
});
test('wrong and broken keys are refused', () => {
  assert.equal(check('', groups).status, 'none');
  for (const bad of ['BONITEST-ABCD-0123-EFGH-4568', 'BONITEST-ABCD-0123-EFGH-456', 'BONITEST-ABCD-0123-EFGH-45677', 'ABCD-0123-EFGH-4567', 'BONITEST-UUUU-0123-EFGH-4567', 'x'.repeat(5000), 42, {}]) assert.equal(check(bad, groups).status, 'invalid', String(bad).slice(0, 60));
  assert.equal(check('BONITEST-ABCD-0123-EFGH-4567').status, 'invalid', 'a key made in a test must not work in the real app');
});
test('the list of fingerprints is complete and sorted', () => {
  const size = config.print.bytes;
  assert.equal(fs.statSync(path.join(__dirname, '../../src/main/keys.bin')).size, config.groups.reduce((n, g) => n + g.count, 0) * size);
  for (const { prints } of all()) for (let i = size; i < prints.length; i += size) assert.ok(Buffer.compare(prints.subarray(i - size, i), prints.subarray(i, i + size)) < 0);
});
