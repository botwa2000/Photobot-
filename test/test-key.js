'use strict';
// Keys for tests, signed with a throwaway pair the running app is told to accept. The same file in BoniDMS, BoniGallery and BoniPDF.
const crypto = require('crypto');
const path = require('path');
const config = require('../src/main/keys.json');

const MAIN = path.join(__dirname, '..', 'src', 'main');

const pair = crypto.generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

function key(apps, kind = 'paid') {
  const data = Buffer.from([config.version, config.kinds[kind], apps.reduce((n, a) => n | config.appBits[a], 0), 1, 1, ...crypto.randomBytes(3)]);
  let bits = [...data, ...crypto.sign(null, data, pair.privateKey)].map((b) => b.toString(2).padStart(8, '0')).join('');
  bits = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0');
  return `BONITOOL-${bits.match(/.{5}/g).map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(x, 2)]).join('')}`;
}

/** Runs in the app: accepts the test keys and can shrink the free limits. */
const accept = (app, free = {}) => app.evaluate((_e, [k, f, dir]) => {
  const req = process.mainModule.require;
  req(`${dir}/keys.json`).publicKeys.push(k);
  Object.assign(req(`${dir}/plus.json`).free, f);
}, [publicKey, free, MAIN]);

/** What Windows does when the link in the e-mail is clicked while the app is open. */
const link = (app, url) => app.evaluate(({ app: a }, u) => void a.emit('second-instance', {}, ['app.exe', u]), url);

module.exports = { key, accept, link };
