'use strict';
// Free or Plus. plus.json holds the limits of the free version and the switch: while "on" is false, nothing is limited.
// This file is the same in BoniDMS, BoniGallery and BoniPDF. Files of a person are never locked: the limits only stop
// adding more or using a Plus feature, never opening, searching, saving or exporting.
const keys = require('./keys');
const config = require('./plus.json');

// BONI_PLUS=on shows the app as it will be with the limits, for tests. It can't take them away.
const on = config.on === true || process.env.BONI_PLUS === 'on';

/**
 * Whoever used the app before the limits existed keeps every feature. `stored` is the earlier answer (kept for good),
 * `usedBefore` whether this data folder is from an earlier version.
 */
const early = (stored, usedBefore, limited = on) => (typeof stored === 'boolean' ? stored : !limited || !!usedBefore);

/** What the window needs to know. `full`: no limits apply. */
function state(key, isEarly = false, limited = on) {
  return { on: limited, early: !!isEarly, full: !limited || !!isEarly || keys.check(key).status === 'ok', free: config.free, url: config.url };
}

/** The key in a link like bonipdf://key/BONIPDF-…, as Windows hands it over on the command line, or null. */
function keyInLink(argv) {
  for (const a of argv) {
    const m = new RegExp(`^${config.scheme}:/*key/([a-z0-9-]{1,300})/?$`, 'i').exec(a);
    if (m) return keys.clean(m[1]);
  }
  return null;
}

module.exports = { on, early, state, keyInLink, free: config.free, url: config.url, scheme: config.scheme };
