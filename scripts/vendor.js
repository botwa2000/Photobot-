// Copies third-party browser files the UI needs into src/renderer/vendor (gitignored).
// Runs automatically after `npm install` / `npm ci` ("prepare").
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendor = path.join(root, 'src', 'renderer', 'vendor');
const out = path.join(vendor, 'human');
const human = path.join(root, 'node_modules', '@vladmandic', 'human');
const files = [
  ['dist/human.esm.js', 'human.esm.js'],
  ['LICENSE', 'LICENSE'],
  // Object detection model.
  ...['centernet'].flatMap((m) => [[`models/${m}.json`, `models/${m}.json`], [`models/${m}.bin`, `models/${m}.bin`]]),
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

// Faces: ONNX Runtime and OpenCV's YuNet (finds faces) and SFace (recognises them).
// The models are kept in models/ and checked, so a build never ships a changed file.
const MODELS = {
  'face_detection_yunet_2023mar.onnx': ['yunet.onnx', '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'],
  'face_recognition_sface_2021dec.onnx': ['sface.onnx', '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79'],
};
const facesDir = path.join(vendor, 'faces');
const ort = path.join(root, 'node_modules', 'onnxruntime-web');
fs.rmSync(facesDir, { recursive: true, force: true });
fs.mkdirSync(facesDir, { recursive: true });
for (const [from, [to, sha]] of Object.entries(MODELS)) {
  const data = fs.readFileSync(path.join(root, 'models', from));
  if (crypto.createHash('sha256').update(data).digest('hex') !== sha) throw new Error(`${from} is not the expected file`);
  fs.writeFileSync(path.join(facesDir, to), data);
}
for (const f of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  fs.copyFileSync(path.join(ort, 'dist', f), path.join(facesDir, f));
}
for (const f of ['LICENSE-sface.txt', 'LICENSE-yunet.txt']) fs.copyFileSync(path.join(root, 'models', f), path.join(facesDir, f));
console.log(`vendored ${files.length + 7} files to ${path.relative(root, vendor)}`);
