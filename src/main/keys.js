'use strict';
// Activation keys from bonitool.com: <NAME>-XXXX-XXXX-XXXX-XXXX, checked here, offline. keys.bin holds the fingerprints of
// all keys the site can ever give out; a fingerprint can't be turned back into a key, and nobody can guess one (80 bits).
// This file, keys.bin and the groups in keys.json are the same in BoniDMS, BoniGallery and BoniPDF. The site makes the keys
// (src/keys.js in bonitool) and the list (scripts/key-lists.js there). The name in front is only for people.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./keys.json');

const { letters, print } = config;
const CHARS = 16;
const SHAPE = new RegExp(`^(BONI[A-Z]+)([${letters}]{${CHARS}})$`);

/** The key as it is written in the e-mail, whatever copying or typing did to it, or null when it can't be one. */
function clean(text) {
  if (typeof text !== 'string' || text.length > 1000) return null;
  const bare = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  // The code never has O, I or L, so these can only be a misread 0 or 1.
  const m = SHAPE.exec(bare.slice(0, -CHARS) + bare.slice(-CHARS).replace(/O/g, '0').replace(/[IL]/g, '1'));
  return m ? `${m[1]}-${m[2].match(/.{4}/g).join('-')}` : null;
}

const printOf = (code) => crypto.pbkdf2Sync(code, print.salt, print.rounds, print.bytes, 'sha256');

let lists;
/** One entry per group: { apps, kind, prints }, the fingerprints sorted and in a row. Read once, when first needed. */
function all() {
  if (lists) return lists;
  const file = fs.readFileSync(path.join(__dirname, 'keys.bin'));
  let at = 0;
  lists = config.groups.map(({ apps, kind, count }) => ({ apps, kind, prints: file.subarray(at, (at += count * print.bytes)) }));
  return lists;
}

function holds(prints, wanted) {
  let low = 0;
  let high = prints.length / print.bytes - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const order = Buffer.compare(wanted, prints.subarray(mid * print.bytes, (mid + 1) * print.bytes));
    if (!order) return true;
    if (order < 0) high = mid - 1;
    else low = mid + 1;
  }
  return false;
}

/**
 * What a key is worth in this app: { status, apps, kind }.
 * status: 'none' (nothing entered), 'ok', 'other' (genuine, but for another app), 'invalid'.
 */
function check(text, groups = all(), app = config.app) {
  if (!text) return { status: 'none' };
  const key = clean(text);
  if (!key) return { status: 'invalid' };
  const wanted = printOf(key.split('-').slice(1).join(''));
  const group = groups.find((g) => holds(g.prints, wanted));
  if (!group) return { status: 'invalid' };
  return { status: group.apps.includes(app) ? 'ok' : 'other', apps: group.apps.map((a) => config.names[a]), kind: group.kind };
}

module.exports = { check, clean, all, printOf };
