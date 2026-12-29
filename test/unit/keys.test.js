// Activation keys: what is accepted, what is not. The same file in BoniDMS, BoniGallery and BoniPDF.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { check, clean } = require('../../src/main/keys');
const config = require('../../src/main/keys.json');

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const pair = () => crypto.generateKeyPairSync('ed25519');
const pub = (p) => p.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const ours = pair();
const cfg = { ...config, publicKeys: [pub(pair()), pub(ours)] };
const ALL = Object.values(config.appBits).reduce((a, b) => a | b);
const own = config.appBits[config.app];
function make({ bits = own, kind = 1, version = 1, by = ours } = {}) {
  const data = Buffer.from([version, kind, bits, 81, 0, 1, 2, 3]);
  const all = [...data, ...crypto.sign(null, data, by.privateKey)].map((b) => b.toString(2).padStart(8, '0')).join('');
  return `BONITEST-${all.match(/.{1,5}/g).map((b) => LETTERS[parseInt(b.padEnd(5, '0'), 2)]).join('')}`;
}

test('a key for this app and a combined key are accepted', () => {
  assert.deepEqual(check(make(), cfg), { status: 'ok', apps: [config.names[config.app]], kind: 'free' });
  const all = check(make({ bits: ALL, kind: 2 }), cfg);
  assert.deepEqual([all.status, all.apps.length, all.kind], ['ok', 3, 'paid']);
});
test('a key for another app is recognised as that', () => {
  assert.equal(check(make({ bits: ALL & ~own }), cfg).status, 'other');
});
test('spaces, line breaks and small letters from copying do no harm', () => {
  const key = make();
  assert.equal(check(`  ${key.slice(0, 40)}\r\n ${key.slice(40).toLowerCase()} `, cfg).status, 'ok');
  assert.equal(clean(` ${key}\n`), key);
});
test('forged, changed and broken keys are refused', () => {
  assert.equal(check('', cfg).status, 'none');
  const key = make();
  const bad = [make({ by: pair() }), make({ version: 9 }), make({ kind: 9 }), key.slice(0, -1), `${key}A`, 'BONI-1234-5678', 'x'.repeat(5000), 42, {}];
  for (let i = 9; i < key.length - 1; i += 7) bad.push(key.slice(0, i) + (key[i] === 'A' ? 'B' : 'A') + key.slice(i + 1));
  for (const b of bad) assert.equal(check(b, cfg).status, 'invalid', String(b).slice(0, 60));
  assert.equal(check(key).status, 'invalid', 'a key made in a test must not work in the real app');
});
