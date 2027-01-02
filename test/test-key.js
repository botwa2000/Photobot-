'use strict';
// Keys for tests, which the running app is told to accept. The same file in BoniDMS, BoniGallery and BoniPDF.
const crypto = require('crypto');
const path = require('path');
const config = require('../src/main/keys.json');
const { printOf } = require('../src/main/keys');

const MAIN = path.join(__dirname, '..', 'src', 'main');
const made = [];

function key(apps, kind = 'paid') {
  const code = [...crypto.randomBytes(16)].map((b) => config.letters[b & 31]).join('');
  made.push({ apps, kind, print: printOf(code).toString('hex') });
  return `${apps.length === 1 ? apps[0].toUpperCase() : 'BONITOOL'}-${code.match(/.{4}/g).join('-')}`;
}
const KEYS = Object.fromEntries(Object.keys(config.names).map((a) => [a, key([a])]));
const keyFor = (apps) => KEYS[apps[0]];

/** Runs in the app: accepts the test keys and can shrink the free limits. */
const accept = (app, free = {}) => app.evaluate((_e, [list, f, dir]) => {
  const req = process.mainModule.require;
  for (const { apps, kind, print } of list) req(`${dir}/keys.js`).all().push({ apps, kind, prints: Buffer.from(print, 'hex') });
  Object.assign(req(`${dir}/plus.json`).free, f);
}, [made, free, MAIN]);

/** What Windows does when the link in the e-mail is clicked while the app is open. */
const link = (app, url) => app.evaluate(({ app: a }, u) => void a.emit('second-instance', {}, ['app.exe', u]), url);

module.exports = { key: keyFor, accept, link };
