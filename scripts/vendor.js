// Copies third-party browser files the UI needs into src/renderer/vendor (gitignored).
// Runs automatically after `npm install` / `npm ci` ("prepare").
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'src', 'renderer', 'vendor', 'human');
const human = path.join(root, 'node_modules', '@vladmandic', 'human');
const files = [
  ['dist/human.esm.js', 'human.esm.js'],
  ['LICENSE', 'LICENSE'],
  // Face detection, face description (recognition) and object detection models.
  ...['blazeface', 'faceres', 'centernet'].flatMap((m) => [[`models/${m}.json`, `models/${m}.json`], [`models/${m}.bin`, `models/${m}.bin`]]),
];
// WebAssembly engine for PCs without a usable GPU.
const wasm = path.join(root, 'node_modules', '@tensorflow', 'tfjs-backend-wasm', 'dist');
for (const f of ['tfjs-backend-wasm.wasm', 'tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm']) {
  files.push([path.relative(human, path.join(wasm, f)), `wasm/${f}`]);
}
fs.rmSync(out, { recursive: true, force: true });
for (const [from, to] of files) {
  const dest = path.join(out, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(human, from), dest);
}
console.log(`vendored ${files.length} files to ${path.relative(root, out)}`);
