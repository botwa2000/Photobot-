'use strict';
const fs = require('fs');
const path = require('path');

/** Path of the bundled ffmpeg (outside app.asar when packaged), or null. */
function ffmpegPath() {
  let p;
  try {
    p = require('ffmpeg-static');
  } catch {
    return null;
  }
  if (!p) return null;
  p = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return fs.existsSync(p) ? p : null;
}

module.exports = { ffmpegPath };
