'use strict';
// Activation keys from bonitool.com. A key carries its own signature, so it is checked here, offline: the app holds only
// the public half (keys.json; the list allows a second one, should the first ever have to be replaced).
// This file is the same in BoniDMS, BoniGallery and BoniPDF; the site makes the keys (src/keys.js in bonitool).
// Format: <NAME>-<base32 of 8 bytes data + 64 bytes Ed25519 signature>. The name in front is only for people.
// Data: version, kind, apps (one bit each), day of issue (two bytes), three random bytes.
const crypto = require('crypto');
const config = require('./keys.json');

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DATA = 8;
const TOTAL = DATA + 64;
const CHARS = Math.ceil((TOTAL * 8) / 5);

function bytesOf(text) {
  const out = Buffer.alloc(TOTAL);
  let bits = 0;
  let value = 0;
  let n = 0;
  for (const c of text) {
    value = (value << 5) | LETTERS.indexOf(c);
    bits += 5;
    if (bits >= 8 && n < TOTAL) {
      bits -= 8;
      out[n++] = (value >> bits) & 255;
    }
    value &= (1 << bits) - 1;
  }
  return out;
}

/** The key without the spaces and line breaks that copying from an email can add, or null when it can't be one. */
function clean(text) {
  if (typeof text !== 'string' || text.length > 1000) return null;
  const m = /^(BONI[A-Z]+)-([A-Z2-7]+)$/.exec(text.replace(/\s+/g, '').toUpperCase());
  return m && m[2].length === CHARS ? m[0] : null;
}

/**
 * What a key is worth in this app: { status, apps, kind }.
 * status: 'none' (nothing entered), 'ok', 'other' (genuine, but for another app), 'invalid'.
 */
function check(text, { app, publicKeys, version, appBits, names, kinds } = config) {
  if (!text) return { status: 'none' };
  const key = clean(text);
  if (!key) return { status: 'invalid' };
  const bytes = bytesOf(key.split('-')[1]);
  const data = bytes.subarray(0, DATA);
  const genuine = publicKeys.some((p) => crypto.verify(null, data, crypto.createPublicKey({ key: Buffer.from(p, 'base64'), format: 'der', type: 'spki' }), bytes.subarray(DATA)));
  if (!genuine || data[0] !== version) return { status: 'invalid' };
  const apps = Object.keys(appBits).filter((a) => data[2] & appBits[a]);
  const kind = Object.keys(kinds).find((k) => kinds[k] === data[1]);
  if (!kind) return { status: 'invalid' };
  return { status: apps.includes(app) ? 'ok' : 'other', apps: apps.map((a) => names[a]), kind };
}

module.exports = { check, clean };
