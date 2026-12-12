'use strict';
// Thumbnails that Chromium's sandbox can't make: video frames, HEIC, RAW, TIFF…
//
// Why this module exists: Electron's nativeImage.createThumbnailFromPath() returns a
// Promise but does all of its work SYNCHRONOUSLY on the main UI thread (it calls the
// Windows thumbnail cache, IThumbnailCache::GetThumbnail, which may decode a video
// frame or a RAW file and take seconds). That thread also delivers every mouse click
// and key press to the window, so a library with thousands of videos made the whole
// app ignore clicks while thumbnails were being made.
//
//  - Videos: one frame is grabbed by the bundled FFmpeg in a separate, low-priority
//    child process (file protocol only, no shell, killed after 20 s). The UI thread
//    never waits for it.
//  - Other formats still need Windows, so those calls are rationed: one at a time,
//    a pause between them, and none while the person is clicking or typing. Slow
//    calls are logged.
const { spawn } = require('child_process');
const os = require('os');
const { nativeImage } = require('electron');
const { ffmpegPath } = require('./ffmpeg');

const FRAME_TIMEOUT_MS = 20000;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const QUIET_AFTER_INPUT_MS = 600;
const GAP_MS = 40;

let lastInput = 0;
let log = () => {};
const stats = { videoFrames: 0, videoFails: 0, shellCalls: 0, shellSlow: 0, shellMaxMs: 0, waitingForQuiet: 0 };

/** Called for every mouse/keyboard event the window receives (main process). */
function noteInput() {
  lastInput = Date.now();
}
function setLogger(fn) {
  log = fn;
}

// ---- Windows shell thumbnails: serialized and kept out of the way of input ----
let chain = Promise.resolve();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function shellAvailable() {
  return process.platform === 'win32' && typeof nativeImage.createThumbnailFromPath === 'function';
}

/** @returns {Promise<Electron.NativeImage|null>} */
function shellThumbnail(file, size) {
  if (!shellAvailable()) return Promise.resolve(null);
  const run = async () => {
    // Let clicks and key presses through first: wait until input has been quiet a moment.
    let waited = 0;
    while (Date.now() - lastInput < QUIET_AFTER_INPUT_MS && waited < 30000) {
      stats.waitingForQuiet++;
      await wait(QUIET_AFTER_INPUT_MS);
      waited += QUIET_AFTER_INPUT_MS;
    }
    await wait(GAP_MS);
    const t = Date.now();
    stats.shellCalls++;
    try {
      const img = await nativeImage.createThumbnailFromPath(file, { width: size, height: size });
      return img && !img.isEmpty() ? img : null;
    } catch {
      return null;
    } finally {
      const ms = Date.now() - t;
      stats.shellMaxMs = Math.max(stats.shellMaxMs, ms);
      if (ms > 300) {
        stats.shellSlow++;
        log(`slow Windows thumbnail: ${ms} ms for a .${String(file).split('.').pop()} file`);
      }
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => null);
  return p;
}

// ---- Video frames via FFmpeg in a child process ----
let running = 0;
const queue = [];
function limitFrames(fn) {
  return new Promise((resolve) => {
    const go = async () => {
      running++;
      try {
        resolve(await fn());
      } catch {
        resolve(null);
      } finally {
        running--;
        const next = queue.pop(); // newest first: what's on screen now
        if (next) next();
      }
    };
    if (running < 2) go();
    else queue.push(go);
  });
}

function grab(file, size, seek) {
  const bin = ffmpegPath();
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
      '-ss', String(seek), '-i', file, '-map', '0:v:0', '-frames:v', '1',
      '-vf', `scale=w=${size}:h=${size}:force_original_aspect_ratio=decrease`,
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'];
    let p;
    try {
      p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false });
    } catch {
      resolve(null);
      return;
    }
    try {
      os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* not allowed: keep normal priority */
    }
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => p.kill(), FRAME_TIMEOUT_MS);
    p.stdout.on('data', (d) => {
      bytes += d.length;
      if (bytes > MAX_FRAME_BYTES) p.kill();
      else chunks.push(d);
    });
    p.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      resolve(code === 0 && buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8 && bytes <= MAX_FRAME_BYTES ? buf : null);
    });
  });
}

/** A JPEG frame from a video (about 1 s in, or the first frame of a short clip), or null. */
function videoFrame(file, size) {
  return limitFrames(async () => {
    const jpeg = (await grab(file, size, 1)) || (await grab(file, size, 0));
    if (jpeg) stats.videoFrames++;
    else stats.videoFails++;
    return jpeg;
  });
}

module.exports = { shellThumbnail, shellAvailable, videoFrame, noteInput, setLogger, stats: () => ({ ...stats, frameQueue: queue.length }) };
