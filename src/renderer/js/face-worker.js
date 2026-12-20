// Web Worker of the hidden analyzer window: finds faces in a decoded thumbnail (YuNet) and
// turns each into a "face print" of 128 numbers for recognising the same person (SFace).
// Several of these run side by side on processor cores. Not on the graphics card: together with
// the object model it could hang there, and BoniGallery's window with it.
import * as ort from '../vendor/faces/ort.wasm.min.mjs';

const SIDE = 640; // input of the face detector
const CROP = 112; // input of the recognition model
const MIN_SCORE = 0.75;
const MIN_FACE = 32; // pixels in the 640 px thumbnail; smaller faces can't be recognised reliably
const MAX_FACES = 20;
// Where eyes, nose and mouth corners must be in the 112 px crop.
const TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

ort.env.wasm.wasmPaths = new URL('../vendor/faces/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

const canvas = new OffscreenCanvas(SIDE, SIDE);
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const cropCanvas = new OffscreenCanvas(CROP, CROP);
const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
cropCtx.imageSmoothingQuality = 'high';

let models = null;

async function load() {
  const read = async (name) => new Uint8Array(await (await fetch(new URL(`../vendor/faces/${name}.onnx`, import.meta.url))).arrayBuffer());
  const [det, rec] = await Promise.all([read('yunet'), read('sface')]);
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  return { det: await ort.InferenceSession.create(det, opts), rec: await ort.InferenceSession.create(rec, opts) };
}

/** Pixels as planar floats; order gives the source channel of each plane (RGB or BGR). */
function planes(data, n, order) {
  const t = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) {
    const from = order[c];
    for (let i = 0; i < n; i++) t[c * n + i] = data[i * 4 + from];
  }
  return t;
}

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

async function detect(bmp) {
  const scale = Math.min(1, SIDE / Math.max(bmp.width, bmp.height));
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIDE, SIDE);
  ctx.drawImage(bmp, 0, 0, bmp.width * scale, bmp.height * scale);
  const input = planes(ctx.getImageData(0, 0, SIDE, SIDE).data, SIDE * SIDE, [2, 1, 0]);
  const out = await models.det.run({ [models.det.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]) });
  const found = [];
  const unit = (x) => Math.min(1, Math.max(0, x));
  for (const step of [8, 16, 32]) {
    const cols = SIDE / step;
    const [cls, obj, box, kps] = ['cls', 'obj', 'bbox', 'kps'].map((k) => out[`${k}_${step}`].data);
    for (let i = 0; i < cols * cols; i++) {
      const score = Math.sqrt(unit(cls[i]) * unit(obj[i]));
      if (score < MIN_SCORE) continue;
      const c = i % cols;
      const r = Math.floor(i / cols);
      const w = Math.exp(box[i * 4 + 2]) * step;
      const h = Math.exp(box[i * 4 + 3]) * step;
      if (Math.max(w, h) < MIN_FACE) continue;
      found.push({
        score, w, h, x: (c + box[i * 4]) * step - w / 2, y: (r + box[i * 4 + 1]) * step - h / 2,
        points: [0, 1, 2, 3, 4].map((p) => [(kps[i * 10 + p * 2] + c) * step / scale, (kps[i * 10 + p * 2 + 1] + r) * step / scale]),
      });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const f of found) if (keep.length < MAX_FACES && !keep.some((k) => overlap(k, f) > 0.3)) keep.push(f);
  return keep.map((f) => ({ ...f, x: f.x / scale, y: f.y / scale, w: f.w / scale, h: f.h / scale }));
}

/** Rotation + scale + shift that best puts the five points on the template. */
function align(points) {
  const mean = (p, k) => p.reduce((s, q) => s + q[k], 0) / p.length;
  const [mx, my, tx, ty] = [mean(points, 0), mean(points, 1), mean(TEMPLATE, 0), mean(TEMPLATE, 1)];
  let a = 0;
  let b = 0;
  let size = 0;
  points.forEach(([px, py], i) => {
    const [x, y, X, Y] = [px - mx, py - my, TEMPLATE[i][0] - tx, TEMPLATE[i][1] - ty];
    a += x * X + y * Y;
    b += x * Y - y * X;
    size += x * x + y * y;
  });
  a /= size || 1;
  b /= size || 1;
  return [a, b, -b, a, tx - a * mx + b * my, ty - b * mx - a * my];
}

async function describe(bmp, face) {
  cropCtx.setTransform(1, 0, 0, 1, 0, 0);
  cropCtx.fillStyle = '#000';
  cropCtx.fillRect(0, 0, CROP, CROP);
  cropCtx.setTransform(...align(face.points));
  cropCtx.drawImage(bmp, 0, 0);
  const input = planes(cropCtx.getImageData(0, 0, CROP, CROP).data, CROP * CROP, [0, 1, 2]);
  const out = await models.rec.run({ [models.rec.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, CROP, CROP]) });
  return Float32Array.from(out[models.rec.outputNames[0]].data);
}

self.onmessage = async ({ data }) => {
  if (data.load) {
    try {
      models = await load();
      self.postMessage({ ready: true });
    } catch (e) {
      self.postMessage({ failed: String(e?.message || e) });
    }
    return;
  }
  const { bitmap } = data;
  try {
    const faces = [];
    for (const f of await detect(bitmap)) {
      faces.push({ box: [f.x / bitmap.width, f.y / bitmap.height, f.w / bitmap.width, f.h / bitmap.height], score: f.score, emb: await describe(bitmap, f) });
    }
    self.postMessage({ faces });
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  } finally {
    bitmap.close();
  }
};
