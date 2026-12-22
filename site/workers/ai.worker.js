// AI Enhance: runs the ONNX upscaler on one image at a time, in fixed-size padded tiles.
import { crc32 } from '../lib/crc32.js';

const ORT_DIR = new URL('../vendor/onnxruntime-web-1.31.1/', import.meta.url);
const MODELS_DIR = new URL('../models/', import.meta.url);
const MODEL_CACHE = 'models';
const TILE_PAD = 16;

let ort = null;
let session = null;
let loaded = null; // { version, backend, file, tile, modelScale }
let cancelledJob = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    cancelledJob = data.id;
    return;
  }
  try {
    if (data.type === 'load') {
      const info = await loadModel(data.version);
      self.postMessage({ type: 'loaded', id: data.id, ...info });
    } else if (data.type === 'enhance') {
      const result = await enhance(data);
      self.postMessage({ type: 'result', id: data.id, ...result });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: data.id, error: e instanceof Error ? e.message : String(e), cancelled: e?.name === 'CancelError' });
  } finally {
    data.bitmap?.close();
  }
};

async function pickBackend() {
  if (!self.navigator.gpu) return { backend: 'wasm', f16: false };
  try {
    const adapter = await self.navigator.gpu.requestAdapter();
    if (adapter) return { backend: 'webgpu', f16: adapter.features.has('shader-f16') };
  } catch {
    // Fall through to WASM.
  }
  return { backend: 'wasm', f16: false };
}

async function loadRuntime(backend) {
  if (ort) return;
  const entry = backend === 'webgpu' ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs';
  ort = await import(new URL(entry, ORT_DIR).href);
  ort.env.wasm.wasmPaths = ORT_DIR.href;
  // Threads need cross-origin isolation, which the Service Worker turns on from the second visit.
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, self.navigator.hardwareConcurrency || 1) : 1;
}

/** Fetches a model file (served from the Service Worker cache after the first time) and checks its hash. */
async function fetchVerified(file) {
  const url = new URL(file.path, MODELS_DIR).href;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`model download failed (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (bytes.byteLength !== file.bytes || hex !== file.sha256) {
    await caches?.open(MODEL_CACHE).then((cache) => cache.delete(url)).catch(() => {});
    throw new Error('the model file failed its integrity check; reload to download it again');
  }
  return bytes;
}

async function loadModel(version) {
  if (loaded?.version === version.id) return loaded;
  const { backend, f16 } = await pickBackend();
  await loadRuntime(backend);
  // fp16 needs the shader-f16 GPU feature; the fp32 file works everywhere.
  const file = backend === 'webgpu' && f16 ? version.files.webgpu : version.files.wasm;
  const bytes = await fetchVerified(file);

  await session?.release();
  session = null;
  session = await ort.InferenceSession.create(bytes, {
    executionProviders: backend === 'webgpu' ? ['webgpu'] : ['wasm'],
    graphOptimizationLevel: 'all',
  });
  loaded = {
    version: version.id,
    backend,
    file: file.path,
    // Measured on an Intel Gen12 iGPU: 512 px tiles were only 8% faster per pixel and waste more at edges.
    tile: backend === 'webgpu' ? 256 : 192,
    modelScale: version.scale,
    threads: backend === 'wasm' ? ort.env.wasm.numThreads : 0,
  };
  return loaded;
}

class CancelError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelError';
  }
}

/** Largest input size whose upscaled output stays within maxOutputPixels and the canvas edge limit. */
function inputSize(width, height, scale, maxOutputPixels) {
  const maxEdge = 16384 / scale;
  let k = Math.min(1, maxEdge / width, maxEdge / height, Math.sqrt(maxOutputPixels / (width * height * scale * scale)));
  k = Math.min(1, k);
  return { width: Math.max(1, Math.floor(width * k)), height: Math.max(1, Math.floor(height * k)), resized: k < 1 };
}

async function enhance({ id, bitmap, scale, maxOutputPixels, options }) {
  if (!session) throw new Error('model not loaded');
  const { tile, modelScale } = loaded;
  const size = inputSize(bitmap.width, bitmap.height, scale, maxOutputPixels);
  const W = size.width;
  const H = size.height;

  // Read the source pixels once.
  const src = new OffscreenCanvas(W, H);
  const srcCtx = src.getContext('2d', { willReadFrequently: true });
  srcCtx.imageSmoothingQuality = 'high';
  srcCtx.drawImage(bitmap, 0, 0, W, H);
  const pixels = srcCtx.getImageData(0, 0, W, H).data;
  src.width = 1;
  src.height = 1;

  const out = new OffscreenCanvas(W * scale, H * scale);
  const outCtx = out.getContext('2d');
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  const S = tile + 2 * TILE_PAD;
  const plane = S * S;
  const input = new Float32Array(3 * plane);
  const tileCanvas = new OffscreenCanvas(tile * modelScale, tile * modelScale);
  const tileCtx = tileCanvas.getContext('2d');

  const cols = Math.ceil(W / tile);
  const rows = Math.ceil(H / tile);
  const total = cols * rows;
  const started = performance.now();
  let done = 0;

  try {
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        if (cancelledJob === id) throw new CancelError();
        const x0 = tx * tile;
        const y0 = ty * tile;
        const w = Math.min(tile, W - x0);
        const h = Math.min(tile, H - y0);

        // Every tile has the same padded shape; pixels outside the image repeat the edge.
        for (let y = 0; y < S; y++) {
          const sy = Math.min(H - 1, Math.max(0, y0 - TILE_PAD + y));
          for (let x = 0; x < S; x++) {
            const sx = Math.min(W - 1, Math.max(0, x0 - TILE_PAD + x));
            const p = (sy * W + sx) * 4;
            const i = y * S + x;
            input[i] = pixels[p] / 255;
            input[plane + i] = pixels[p + 1] / 255;
            input[2 * plane + i] = pixels[p + 2] / 255;
          }
        }

        const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) };
        const results = await session.run(feeds);
        const tensor = results[session.outputNames[0]];
        const data = await tensor.getData();
        tensor.dispose?.();

        const OS = S * modelScale;
        const oplane = OS * OS;
        const ow = w * modelScale;
        const oh = h * modelScale;
        const off = TILE_PAD * modelScale;
        const rgba = new ImageData(ow, oh);
        const dst = rgba.data;
        for (let y = 0; y < oh; y++) {
          const row = (y + off) * OS + off;
          for (let x = 0; x < ow; x++) {
            const i = row + x;
            const d = (y * ow + x) * 4;
            // Uint8ClampedArray clamps and rounds on assignment.
            dst[d] = data[i] * 255;
            dst[d + 1] = data[oplane + i] * 255;
            dst[d + 2] = data[2 * oplane + i] * 255;
            dst[d + 3] = 255;
          }
        }
        tileCtx.putImageData(rgba, 0, 0);
        outCtx.drawImage(tileCanvas, 0, 0, ow, oh, x0 * scale, y0 * scale, w * scale, h * scale);

        done++;
        const elapsed = performance.now() - started;
        self.postMessage({ type: 'progress', id, done, total, etaMs: (elapsed / done) * (total - done) });
      }
    }

    const blob = await out.convertToBlob({ type: options.type, quality: options.quality });
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    return { blob, crc, width: out.width, height: out.height, resized: size.resized, ms: performance.now() - started };
  } finally {
    out.width = 1;
    out.height = 1;
    if (cancelledJob === id) cancelledJob = null;
  }
}
