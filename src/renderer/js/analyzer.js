// Runs in a hidden, sandboxed window with no network access. Finds faces (and a
// numeric "face print" for recognising the same person again) and common objects
// in a photo's thumbnail. Only those numbers and labels go back to the main process.
// Faces are handled by a few workers (face-worker.js), objects here on the graphics card.
import { Human } from '../vendor/human/human.esm.js';

const api = window.analyzerJobs;

const human = new Human({
  modelBasePath: 'app://photobot/vendor/human/models/',
  backend: 'webgpu',
  wasmPath: 'app://photobot/vendor/human/wasm/',
  async: true,
  warmup: 'none',
  cacheSensitivity: 0,
  debug: false,
  filter: { enabled: false },
  face: { enabled: false },
  body: { enabled: false },
  hand: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
  object: { enabled: true, modelPath: 'centernet.json', minConfidence: 0.35, maxDetected: 12 },
});

// Graphics card first; WebAssembly (no GPU needed) as the fallback, then plain JavaScript.
async function initObjects(order) {
  for (const backend of order) {
    human.config.backend = backend;
    try {
      await human.init();
      if (human.tf.getBackend() !== backend) continue;
      await human.load();
      await human.detect(new ImageData(64, 64));
      return;
    } catch {
      /* try the next one */
    }
  }
  throw new Error('no usable compute backend');
}

class FaceWorkers {
  async start() {
    const cores = navigator.hardwareConcurrency || 4;
    const count = cores >= 16 ? 4 : cores >= 8 ? 3 : 2;
    this.idle = [];
    this.queue = [];
    const all = await Promise.all(Array.from({ length: count }, () => this.open()));
    this.idle = all.filter(Boolean);
    if (!this.idle.length) throw new Error(this.reason || 'face recognition could not start');
  }

  open() {
    return new Promise((resolve) => {
      const w = new Worker(new URL('./face-worker.js', import.meta.url), { type: 'module' });
      const fail = (reason) => {
        this.reason = reason;
        w.terminate();
        resolve(null);
      };
      w.onerror = (e) => fail(e.message || 'the face worker was blocked');
      w.onmessage = ({ data }) => (data.ready ? resolve(w) : fail(data.failed));
      w.postMessage({ load: true });
    });
  }

  run(bitmap) {
    return new Promise((resolve, reject) => {
      this.queue.push({ bitmap, resolve, reject });
      this.next();
    });
  }

  next() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.shift();
      const job = this.queue.shift();
      w.onmessage = ({ data }) => {
        this.idle.push(w);
        if (data.faces) job.resolve(data.faces);
        else job.reject(new Error(data.error));
        this.next();
      };
      w.postMessage({ bitmap: job.bitmap }, [job.bitmap]);
    }
  }
}

const workers = new FaceWorkers();
let ready = null;

function loadImage(id) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `pb://thumb/${id}?s=640&bg=1`;
  });
}

// The object model handles one picture at a time.
let last = Promise.resolve();
function findObjects(img) {
  const run = async () => {
    const detect = async () => (await human.detect(img)).object || [];
    let found;
    try {
      found = await detect();
    } catch (e) {
      // Some graphics drivers start but then fail: move to the next engine once.
      const left = { webgpu: ['webgl', 'wasm', 'cpu'], webgl: ['wasm', 'cpu'] }[human.tf.getBackend()];
      if (!left) throw e;
      await initObjects(left);
      found = await detect();
    }
    return found.map((o) => ({ label: String(o.label), score: o.score }));
  };
  last = last.then(run, run);
  return last;
}

api.onJob(async (job) => {
  try {
    if (!ready) ready = Promise.all([initObjects(location.search === '?safe' ? ['webgl', 'wasm', 'cpu'] : ['webgpu', 'webgl', 'wasm', 'cpu']), workers.start()]);
    await ready;
    const img = await loadImage(job.id).catch(() => null);
    if (!img) {
      api.done(job.jobId, { unreadable: true });
      return;
    }
    const [faces, objects] = await Promise.all([workers.run(await createImageBitmap(img)), findObjects(img)]);
    api.done(job.jobId, { faces, objects });
  } catch (e) {
    api.failed(job.jobId, String(e && e.message ? e.message : e).slice(0, 200));
  }
});
api.ready();
