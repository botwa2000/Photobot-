// Runs in a hidden, sandboxed window with no network access. Finds faces (and a
// numeric "face print" for recognising the same person again) and common objects
// in a photo's thumbnail. Only those numbers and labels go back to the main process.
import { Human } from '../vendor/human/human.esm.js';

const api = window.analyzerJobs;

const human = new Human({
  modelBasePath: 'app://photobot/vendor/human/models/',
  backend: 'webgl',
  wasmPath: 'app://photobot/vendor/human/wasm/',
  async: true,
  warmup: 'none',
  cacheSensitivity: 0,
  debug: false,
  filter: { enabled: false },
  face: {
    enabled: true,
    detector: { modelPath: 'blazeface.json', rotation: true, maxDetected: 20, minConfidence: 0.6, minSize: 40, return: false },
    mesh: { enabled: false },
    iris: { enabled: false },
    emotion: { enabled: false },
    antispoof: { enabled: false },
    liveness: { enabled: false },
    description: { enabled: true, modelPath: 'faceres.json', minConfidence: 0.1 },
  },
  body: { enabled: false },
  hand: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
  object: { enabled: true, modelPath: 'centernet.json', minConfidence: 0.35, maxDetected: 12 },
});

let ready = null;
// Graphics card first; WebAssembly (no GPU needed) as the fallback, then plain JavaScript.
async function init(order = ['webgl', 'wasm', 'cpu']) {
  for (const backend of order) {
    human.config.backend = backend;
    try {
      await human.init();
      if (human.tf.getBackend() !== backend) continue;
      await human.load();
      return;
    } catch {
      /* try the next one */
    }
  }
  throw new Error('no usable compute backend');
}

function loadImage(id) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `pb://thumb/${id}?s=640`;
  });
}

async function analyze(job) {
  const img = await loadImage(job.id);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const res = await human.detect(img);
  const faces = (res.face || [])
    .filter((f) => Array.isArray(f.embedding) && f.embedding.length >= 128 && f.box)
    .map((f) => ({
      box: [f.box[0] / w, f.box[1] / h, f.box[2] / w, f.box[3] / h],
      score: f.boxScore ?? f.score ?? 0,
      emb: new Float32Array(f.embedding),
      age: Number.isFinite(f.age) ? f.age : null,
    }));
  const objects = (res.object || []).map((o) => ({ label: String(o.label), score: o.score }));
  return { faces, objects };
}

api.onJob(async (job) => {
  try {
    if (!ready) ready = init();
    await ready;
    try {
      api.done(job.jobId, await analyze(job));
    } catch (e) {
      // Some graphics drivers start WebGL but then fail: switch to the CPU engine once.
      if (human.tf.getBackend() !== 'webgl') throw e;
      ready = init(['wasm', 'cpu']);
      await ready;
      api.done(job.jobId, await analyze(job));
    }
  } catch (e) {
    api.failed(job.jobId, String(e && e.message ? e.message : e).slice(0, 200));
  }
});
api.ready();
