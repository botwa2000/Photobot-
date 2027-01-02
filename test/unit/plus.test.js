'use strict';
// The same file in BoniDMS, BoniGallery and BoniPDF.
const test = require('node:test');
const assert = require('node:assert/strict');
const plus = require('../../src/main/plus');
const config = require('../../src/main/plus.json');
const pkg = require('../../package.json');

test('nothing is limited while the switch is off', () => {
  const s = plus.state(null, false, false);
  assert.equal(s.on, false);
  assert.equal(s.full, true);
});

test('with the switch on, only a valid key or earlier use lifts the limits', () => {
  assert.equal(plus.state(null, false, true).full, false);
  assert.equal(plus.state('BONIPDF-ABC', false, true).full, false);
  assert.equal(plus.state(null, true, true).full, true);
  for (const n of Object.values(plus.state(null, false, true).free)) assert.ok(Number.isSafeInteger(n) && n > 0);
});

test('who used the app before the limits is remembered for good', () => {
  assert.equal(plus.early(undefined, false, false), true, 'any use while everything was free');
  assert.equal(plus.early(null, true, true), true, 'updated from a version that knew nothing about limits');
  assert.equal(plus.early(undefined, false, true), false, 'a new installation');
  assert.equal(plus.early(false, true, true), false, 'the first answer stays');
  assert.equal(plus.early(true, false, true), true);
});

test('a key is taken from the app link only', () => {
  const key = 'BONITOOL-ABCD-0123-EFGH-4567';
  assert.equal(plus.keyInLink(['app.exe', `${config.scheme}://key/${key}`]), key);
  assert.equal(plus.keyInLink(['app.exe', `${config.scheme}://key/${key.toLowerCase()}/`]), key);
  assert.equal(plus.keyInLink(['app.exe', key]), null);
  assert.equal(plus.keyInLink(['app.exe', `other://key/${key}`]), null);
  assert.equal(plus.keyInLink(['app.exe', `${config.scheme}://key/ABC`]), null);
  assert.equal(plus.keyInLink(['app.exe', `${config.scheme}://file/${key}`]), null);
});

test('the package registers the link', () => {
  assert.deepEqual(pkg.build.protocols.schemes, [config.scheme]);
});
