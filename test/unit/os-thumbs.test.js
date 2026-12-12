'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { videoFrame } = require('../../src/main/os-thumbs');

test('a video thumbnail is a JPEG frame grabbed by FFmpeg in a child process', async () => {
  const jpeg = await videoFrame(path.join(__dirname, '..', 'fixtures', 'library', '2024', 'clip.mp4'), 256);
  assert.ok(Buffer.isBuffer(jpeg), 'no frame returned');
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);
});

test('a corrupt or hostile video gives no thumbnail and does not throw', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-vid-'));
  const bad = path.join(dir, 'bad.mp4');
  fs.writeFileSync(bad, Buffer.concat([Buffer.from('\0\0\0\x18ftypmp42'), Buffer.alloc(5000, 0xee)]));
  assert.equal(await videoFrame(bad, 256), null);
  // A playlist pointing at the network must not be fetched (file,pipe only).
  const m3u = path.join(dir, 'x.mp4');
  fs.writeFileSync(m3u, '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/a.ts\n');
  assert.equal(await videoFrame(m3u, 256), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
