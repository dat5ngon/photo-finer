// AI Enhance: runs the ONNX upscaler on one image at a time, in fixed-size padded tiles.
import { drawCaption } from '../lib/caption.js';
import { crc32 } from '../lib/crc32.js';
import { encodeCanvas } from '../lib/encode.js';
import { placeInFrame } from '../lib/frame.js';
import { GpuModel } from '../lib/gpu-model.js';
import { keysFrom, withStore } from '../lib/store.js';
import { downscale, inputSize, mirror, sharpen, TILE_PAD } from '../lib/tile.js';

const ORT_DIR = new URL('../vendor/onnxruntime-web-1.31.1/', import.meta.url);
const MODELS_DIR = new URL('../models/', import.meta.url);
const MODEL_CACHE = 'models';

let ort = null;
let device = null; // for GpuModel only
let model = null; // { run(input), release() }
let loaded = null; // { version, variant, backend, file, tile, modelScale, threads, lowMemory }
let cancelledJob = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    cancelledJob = data.id;
    return;
  }
  try {
    if (data.type === 'load') {
      const info = await loadModel(data.version, data.variant, data.limits);
      self.postMessage({ type: 'loaded', id: data.id, ...info });
    } else if (data.type === 'enhance') {
      const result = await enhance(data);
      self.postMessage({ type: 'result', id: data.id, ...result }, result.pixels ? [result.pixels] : []);
    } else if (data.type === 'join') {
      self.postMessage({ type: 'result', id: data.id, ...(await join(data)) });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: data.id, error: e instanceof Error ? e.message : String(e), cancelled: e?.name === 'CancelError' });
  } finally {
    data.bitmap?.close();
  }
};

async function openDevice() {
  const adapter = await self.navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('no GPU access');
  return adapter.requestDevice({ requiredFeatures: adapter.features.has('shader-f16') ? ['shader-f16'] : [] });
}

async function pickBackend(engine) {
  if (engine === 'gpu-model') {
    device ??= await openDevice();
    return { backend: 'webgpu', f16: device.features.has('shader-f16') };
  }
  if (engine === 'cpu' || !self.navigator.gpu) return { backend: 'wasm', f16: false };
  try {
    const adapter = await self.navigator.gpu.requestAdapter();
    if (adapter) return { backend: 'webgpu', f16: adapter.features.has('shader-f16') };
  } catch {
    // Fall through to WASM.
  }
  return { backend: 'wasm', f16: false };
}

async function loadRuntime(backend, maxThreads) {
  if (ort) return;
  const entry = backend === 'webgpu' ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs';
  ort = await import(new URL(entry, ORT_DIR).href);
  ort.env.wasm.wasmPaths = ORT_DIR.href;
  // Threads need cross-origin isolation, which the Service Worker turns on from the second visit. On the GPU
  // they gain nothing, and each worker restart left their memory behind (2.5 GB after three restarts).
  ort.env.wasm.numThreads = backend === 'wasm' && self.crossOriginIsolated ? Math.min(maxThreads, self.navigator.hardwareConcurrency || 1) : 1;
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

/**
 * variant names an entry in version.variants; versions without it use their main model.
 * limits: { lowMemory, engine, maxThreads }, see AiEnhancer.load. engine is 'gpu-model' (our own GPU code),
 * 'cpu', or 'auto' (ONNX Runtime on the GPU if there is one).
 */
async function loadModel(version, variant, { lowMemory, engine, maxThreads }) {
  if (loaded?.version === version.id && loaded.variant === variant) return loaded;
  const { backend, f16 } = await pickBackend(engine);
  if (engine !== 'gpu-model') await loadRuntime(backend, maxThreads);
  // fp16 needs the shader-f16 GPU feature; the fp32 file works everywhere.
  const files = version.variants?.[variant] ?? version.files;
  const file = backend === 'webgpu' && f16 ? files.webgpu : files.wasm;
  await model?.release();
  model = null;
  loaded = null;
  const info = {
    lowMemory,
    engine,
    source: file,
    version: version.id,
    variant,
    backend,
    file: file.path,
    // Measured on an Intel Gen12 iGPU: 512 px tiles were only 8% faster per pixel and waste more at edges.
    // Phones get 128: slower, but ONNX Runtime's working memory shrinks with the tile.
    // GpuModel needs little: 256 ran a 12 MP photo on an iPhone SE 2022, 23% faster than 128.
    tile: engine === 'gpu-model' ? 256 : lowMemory ? 128 : backend === 'webgpu' ? 256 : 192,
    modelScale: version.scale,
    threads: backend === 'wasm' ? ort.env.wasm.numThreads : 0,
  };
  await openModel(info);
  loaded = info;
  return loaded;
}

async function openModel({ source, engine, backend, tile }) {
  const S = tile + 2 * TILE_PAD;
  if (engine === 'gpu-model') {
    const gpu = new GpuModel(device, await fetchVerified(source));
    await gpu.prepare(S);
    model = { run: (input) => gpu.run(input), release: () => gpu.destroy() };
  } else {
    model = await openOrt(source, backend, S);
  }
  // The first WebGPU run compiles the shaders; doing it here keeps time estimates honest.
  if (backend === 'webgpu') await model.run(new Float32Array(3 * S * S));
}

async function openOrt(source, backend, S) {
  const session = await ort.InferenceSession.create(await fetchVerified(source), {
    executionProviders: backend === 'webgpu' ? ['webgpu'] : ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return {
    async run(input) {
      const results = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) });
      const tensor = results[session.outputNames[0]];
      const data = await tensor.getData();
      tensor.dispose?.();
      return data;
    },
    release: () => session.release(),
  };
}

class CancelError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelError';
  }
}

/**
 * scale: output size against the input (1, 2 or 4). strength: 0..1 mix of the AI result over the input.
 * sharpenAmount: unsharp mask applied to the AI result at output size.
 * section: when the bitmap is a slice of a photo, the rows of it to produce; the rest is context for the
 * model. Returns their raw RGBA pixels instead of an encoded photo.
 */
async function enhance({ id, bitmap, scale, strength, sharpenAmount, maxOutputPixels, options, section }) {
  if (!loaded) throw new Error('model not loaded');
  if (!model) await openModel(loaded);
  const { tile, modelScale } = loaded;
  const size = section ? { width: bitmap.width, height: bitmap.height, resized: false } : inputSize(bitmap.width, bitmap.height, scale, maxOutputPixels);
  const W = size.width;
  const H = size.height;

  // Read pixels tile by tile: a full copy of a 12 MP photo is 48 MB, and it was held twice.
  if (size.resized) {
    const smaller = await createImageBitmap(bitmap, { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' });
    bitmap.close();
    bitmap = smaller;
  }
  const src = new OffscreenCanvas(tile + 2 * TILE_PAD, tile + 2 * TILE_PAD);
  const srcCtx = src.getContext('2d', { willReadFrequently: true });

  const core = section ?? { top: 0, height: H };
  const place = placeInFrame(W * scale, core.height * scale, section ? null : options.frame);
  const out = new OffscreenCanvas(place.width, place.height);
  const outCtx = out.getContext('2d', { willReadFrequently: Boolean(section) });
  fillFrame(outCtx, place);
  outCtx.imageSmoothingQuality = 'high';

  const S = tile + 2 * TILE_PAD;
  const plane = S * S;
  const input = new Float32Array(3 * plane);

  const cols = Math.ceil(W / tile);
  const rows = Math.ceil(core.height / tile);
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
        const h = Math.min(tile, core.height - y0);
        const srcY = core.top + y0;

        // Every tile has the same padded shape; outside the image it mirrors, as repeating the edge turns noise into streaks.
        const left = Math.max(0, x0 - TILE_PAD);
        const top = Math.max(0, srcY - TILE_PAD);
        const cw = Math.min(W, x0 + tile + TILE_PAD) - left;
        const ch = Math.min(H, srcY + tile + TILE_PAD) - top;
        srcCtx.drawImage(bitmap, left, top, cw, ch, 0, 0, cw, ch);
        const pixels = srcCtx.getImageData(0, 0, cw, ch).data;
        for (let y = 0; y < S; y++) {
          const sy = mirror(srcY - TILE_PAD + y, H) - top;
          for (let x = 0; x < S; x++) {
            const p = (sy * cw + mirror(x0 - TILE_PAD + x, W) - left) * 4;
            const i = y * S + x;
            input[i] = pixels[p] / 255;
            input[plane + i] = pixels[p + 1] / 255;
            input[2 * plane + i] = pixels[p + 2] / 255;
          }
        }

        const data = await model.run(input);

        // Shrinking and sharpening run on the padded tile, so tile edges leave no seams.
        const shrink = modelScale / scale;
        const OS = S * scale;
        const pixelsOut = sharpen(downscale(data, S * modelScale, shrink), OS, sharpenAmount);
        const oplane = OS * OS;
        const ow = w * scale;
        const oh = h * scale;
        const off = TILE_PAD * scale;
        const rgba = new ImageData(ow, oh);
        const dst = rgba.data;
        for (let y = 0; y < oh; y++) {
          const row = (y + off) * OS + off;
          for (let x = 0; x < ow; x++) {
            const i = row + x;
            const d = (y * ow + x) * 4;
            // Uint8ClampedArray clamps and rounds on assignment.
            dst[d] = pixelsOut[i] * 255;
            dst[d + 1] = pixelsOut[oplane + i] * 255;
            dst[d + 2] = pixelsOut[2 * oplane + i] * 255;
            dst[d + 3] = 255;
          }
        }
        outCtx.putImageData(rgba, place.x + x0 * scale, place.y + y0 * scale);

        done++;
        const elapsed = performance.now() - started;
        self.postMessage({ type: 'progress', id, done, total, etaMs: (elapsed / done) * (total - done) });
      }
    }

    const tileMs = (performance.now() - started) / total;
    if (strength < 1) {
      outCtx.globalAlpha = 1 - strength;
      outCtx.drawImage(bitmap, place.x, place.y - core.top * scale, W * scale, H * scale);
    }
    if (section) return { pixels: outCtx.getImageData(0, 0, out.width, out.height).data.buffer, width: out.width, height: out.height };
    // Encoding is the memory peak, and Safari reloaded the page here: drop everything no longer needed first.
    bitmap.close();
    if (loaded.lowMemory) {
      await model.release();
      model = null;
    }
    const blob = await encodeCanvas(out, options.type, options.quality);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    return { blob, crc, width: out.width, height: out.height, resized: size.resized, tileMs };
  } finally {
    out.width = 1;
    out.height = 1;
    if (cancelledJob === id) cancelledJob = null;
  }
}

function fillFrame(ctx, place) {
  if (!place.color) return;
  ctx.fillStyle = place.color;
  ctx.fillRect(0, 0, place.width, place.height);
  if (place.lines.length) drawCaption(ctx, place, place.height - place.band);
}

/** Puts a photo's stored sections together and encodes it, framed if asked. Needs no model. */
async function join({ prefix, width, height, options }) {
  const place = placeInFrame(width, height, options.frame);
  const out = new OffscreenCanvas(place.width, place.height);
  const ctx = out.getContext('2d');
  fillFrame(ctx, place);
  let rows = 0;
  for (const key of await withStore('readonly', (store) => store.getAllKeys(keysFrom(prefix)))) {
    const part = await withStore('readonly', (store) => store.get(key));
    ctx.putImageData(new ImageData(new Uint8ClampedArray(part.pixels), part.width, part.height), place.x, place.y + part.y);
    rows += part.height;
  }
  if (rows !== height) throw new Error('part of this photo is missing; process it again');
  const blob = await encodeCanvas(out, options.type, options.quality);
  out.width = 1;
  out.height = 1;
  return { blob, crc: crc32(new Uint8Array(await blob.arrayBuffer())), width: place.width, height: place.height };
}
