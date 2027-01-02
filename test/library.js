'use strict';
// Copies the sample photos. The scan has no date of its own, so the app shows its file date, which would otherwise be the
// day of the checkout and give the tests another result every year.
const fs = require('fs');
const path = require('path');

exports.copyLibrary = (to) => {
  fs.cpSync(path.join(__dirname, 'fixtures', 'library'), to, { recursive: true });
  const day = new Date('2026-06-01T12:00:00Z');
  fs.utimesSync(path.join(to, 'Old scans', 'scan 1998.png'), day, day);
};
