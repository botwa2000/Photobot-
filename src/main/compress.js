'use strict';
// Compresses photos and videos at three quality levels.
//  - Photos are decoded and re-encoded as JPEG in the sandboxed decoder window (never in
//    this privileged process); date, camera, GPS, tags and people are written back.
//  - Videos are re-encoded to H.264/AAC MP4 by the bundled FFmpeg in a separate, low-
//    priority process, started without a shell and allowed to read local files only.
//  - Originals are never overwritten: copies go to a folder, or (replace mode) the new
//    file is written first and only then the original goes to the Recycle Bin.
//  - A result that isn't meaningfully smaller is discarded and the original kept.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { nativeImage, shell } = require('electron');
const { BROWSER_IMAGE, kindOf } = require('./metadata');
const { withMetadata } = require('./metadata-writer');

const LEVELS = {
  high: { photo: { maxEdge: 4096, quality: 0.9 }, video: { crf: 23, maxHeight: 2160, audio: '160k' }, photoFactor: 0.5, videoFactor: 0.5 },
  mid: { photo: { maxEdge: 2560, quality: 0.8 }, video: { crf: 27, maxHeight: 1080, audio: '128k' }, photoFactor: 0.22, videoFactor: 0.25 },
  low: { photo: { maxEdge: 1600, quality: 0.65 }, video: { crf: 31, maxHeight: 720, audio: '96k' }, photoFactor: 0.08, videoFactor: 0.12 },
};
const KEEP_IF_RATIO = 0.95; // a result must be at least 5% smaller to be kept
const MAX_DECODE_PIXELS = 120e6;
const VIDEO_STALL_MS = 5 * 60 * 1000;

/** Path of the bundled ffmpeg (outside app.asar when packaged). */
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

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; i < 10000; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(c)) return c;
  }
  throw new Error('no free file name');
}

class Compressor extends EventEmitter {
  constructor({ db, thumbs }) {
    super();
    this.db = db;
    this.thumbs = thumbs;
    this.job = null;
  }

  status() {
    return this.job ? this.publicState() : null;
  }

  publicState() {
    const j = this.job;
    return {
      running: j.running, cancelled: j.cancelled, level: j.level, mode: j.mode, outDir: j.outDir,
      total: j.items.length, done: j.done, current: j.current, currentProgress: j.currentProgress,
      bytesBefore: j.bytesBefore, bytesAfter: j.bytesAfter,
      compressed: j.results.filter((r) => r.status === 'compressed').length,
      skipped: j.results.filter((r) => r.status === 'skipped').length,
      failed: j.results.filter((r) => r.status === 'failed').length,
      failures: j.results.filter((r) => r.status === 'failed').slice(0, 20).map((r) => `${r.name}: ${r.reason}`),
    };
  }

  /** @param {{ids:number[], level:'high'|'mid'|'low', mode:'copy'|'replace', outDir?:string}} opts */
  start(opts) {
    if (this.job && this.job.running) throw new Error('a compression is already running');
    const items = opts.ids.map((id) => this.db.item(id)).filter((it) => it && kindOf(it.path));
    this.job = {
      ...opts, items, done: 0, current: null, currentProgress: 0, running: true, cancelled: false,
      bytesBefore: 0, bytesAfter: 0, results: [], child: null, changedDirs: new Set(),
    };
    this.run().catch((e) => console.error('compression', e)).finally(() => {
      this.job.running = false;
      this.job.current = null;
      this.emit('progress', this.publicState());
      this.emit('finished', this.job);
    });
    return this.publicState();
  }

  cancel() {
    if (!this.job || !this.job.running) return;
    this.job.cancelled = true;
    if (this.job.child) this.job.child.kill();
  }

  async run() {
    const j = this.job;
    if (j.mode === 'copy') await fs.promises.mkdir(j.outDir, { recursive: true });
    let lastEmit = 0;
    for (const it of j.items) {
      if (j.cancelled) break;
      j.current = it.name;
      j.currentProgress = 0;
      this.emit('progress', this.publicState());
      let r;
      try {
        r = await this.one(it, (f) => {
          j.currentProgress = f;
          if (Date.now() - lastEmit > 400) {
            lastEmit = Date.now();
            this.emit('progress', this.publicState());
          }
        });
      } catch (e) {
        r = { status: 'failed', reason: e.message };
      }
      if (j.cancelled && r.status === 'failed') break;
      r.name = it.name;
      j.results.push(r);
      if (r.status === 'compressed') {
        j.bytesBefore += it.size;
        j.bytesAfter += r.size;
      }
      j.done++;
      this.emit('progress', this.publicState());
    }
  }

  async one(it, onProgress) {
    const j = this.job;
    const level = LEVELS[j.level];
    const isVideo = it.kind === 'video';
    const ext = isVideo ? '.mp4' : '.jpg';
    const stem = path.parse(it.path).name;
    const srcDir = path.dirname(it.path);
    // Write to a temporary file next to where the result goes, then move it into place.
    const finalTarget = j.mode === 'copy' ? uniquePath(path.join(j.outDir, stem + ext)) : path.join(srcDir, stem + ext);
    const tmp = path.join(path.dirname(finalTarget), `.${stem}.photobot-${process.pid}-${Date.now()}${ext}.part`);
    let trashed = false;
    try {
      if (isVideo) await this.video(it, level.video, tmp, onProgress);
      else await this.photo(it, level.photo, tmp);
      const size = (await fs.promises.stat(tmp)).size;
      if (size >= it.size * KEEP_IF_RATIO) {
        await fs.promises.unlink(tmp);
        return { status: 'skipped', reason: 'already compact — kept the original' };
      }
      // Keep the original's file times so the copy sorts the same.
      const st = await fs.promises.stat(it.path);
      await fs.promises.utimes(tmp, st.atime, st.mtime);
      if (j.mode === 'copy') {
        await fs.promises.rename(tmp, finalTarget);
      } else {
        // Replace: the new file is complete before the original goes to the Recycle Bin.
        const sameName = path.resolve(finalTarget).toLowerCase() === path.resolve(it.path).toLowerCase();
        const target = sameName ? finalTarget : uniquePath(finalTarget);
        await shell.trashItem(it.path);
        trashed = true;
        await fs.promises.rename(tmp, target);
        j.changedDirs.add(srcDir);
      }
      onProgress(1);
      return { status: 'compressed', size };
    } catch (e) {
      // Once the original is in the Recycle Bin the compressed file must never be deleted.
      if (trashed) throw new Error(`the compressed file is ${tmp} (the original is in the Recycle Bin): ${e.message}`);
      await fs.promises.unlink(tmp).catch(() => {});
      throw e;
    }
  }

  async photo(it, cfg, out) {
    const tooBig = it.width && it.height && it.width * it.height > MAX_DECODE_PIXELS;
    let jpeg = null;
    if (BROWSER_IMAGE.has(it.ext) && !tooBig) jpeg = await this.thumbs.decoder.decode(it.id, cfg.maxEdge, 'jpeg', cfg.quality);
    if (!jpeg && process.platform === 'win32' && typeof nativeImage.createThumbnailFromPath === 'function') {
      // HEIC, RAW, TIFF…: rendered by Windows (as File Explorer does), then encoded here.
      const img = await nativeImage.createThumbnailFromPath(it.path, { width: cfg.maxEdge, height: cfg.maxEdge });
      if (img && !img.isEmpty()) jpeg = img.toJPEG(Math.round(cfg.quality * 100));
    }
    if (!jpeg) throw new Error("this photo can't be decoded");
    const meta = {
      taken: it.taken, camera: it.camera, lat: it.lat, lon: it.lon,
      tags: (it.tags || []).map((t) => t.name), people: (it.people || []).map((p) => p.name),
    };
    await fs.promises.writeFile(out, withMetadata(Buffer.from(jpeg), meta));
  }

  video(it, cfg, out, onProgress) {
    const ff = ffmpegPath();
    if (!ff) return Promise.reject(new Error('the video encoder is missing from this installation'));
    const args = [
      '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
      '-protocol_whitelist', 'file,pipe', // local files only: a crafted video can't make FFmpeg go online
      '-i', it.path,
      '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '0',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', String(cfg.crf),
      '-vf', `scale=-2:'min(${cfg.maxHeight},ih)'`, '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', cfg.audio,
      '-movflags', '+faststart+use_metadata_tags',
      '-progress', 'pipe:1', '-nostats',
      '-f', 'mp4', out,
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(ff, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.job.child = child;
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        /* not permitted: run at normal priority */
      }
      let err = '';
      let last = Date.now();
      const stall = setInterval(() => {
        if (Date.now() - last > VIDEO_STALL_MS) child.kill();
      }, 10000);
      child.stdout.on('data', (d) => {
        last = Date.now();
        const m = /out_time_us=(\d+)/.exec(String(d));
        if (m && it.duration) onProgress(Math.min(0.99, Number(m[1]) / 1e6 / it.duration));
      });
      child.stderr.on('data', (d) => {
        err = (err + d).slice(-2000);
      });
      child.on('error', (e) => {
        clearInterval(stall);
        reject(e);
      });
      child.on('close', (code) => {
        clearInterval(stall);
        this.job.child = null;
        if (code === 0) resolve();
        else reject(new Error(this.job.cancelled ? 'cancelled' : `video encoding failed${err ? `: ${err.trim().split('\n').pop().slice(0, 200)}` : ''}`));
      });
    });
  }
}

module.exports = { Compressor, LEVELS, ffmpegPath, KEEP_IF_RATIO };
