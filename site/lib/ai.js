// Main-thread side of AI Enhance: model manifest, version choice and the single AI worker.
import { isIOS, isMobile } from './device.js';

const MANIFEST_URL = new URL('../models/manifest.json', import.meta.url);
const VERSION_KEY = 'modelVersion';
const USED_KEY = 'aiUsed';
const SEEN_KEY = 'modelSeen';

/** Output size cap: 4x of a 12 MP photo is 192 MP, beyond what a browser tab can hold. Safari reloaded the page at 16 MP. */
export const MAX_OUTPUT_PIXELS = isMobile ? 12.3e6 : 48e6; // 12.3: a 12 MP iPhone photo is 4032 x 3024

/** 12.3e6 -> "12", 0.77e6 -> "0.8" */
export function megapixels(pixels) {
  const mp = pixels / 1e6;
  return String(mp >= 10 ? Math.round(mp) : Number(mp.toFixed(1)));
}

/**
 * What each mode runs: the model variant, the output scale (null: the user picks 2x or 4x) and the
 * sharpening after it. Chosen by PSNR on soft, clean and noisy test photos; see training/README.md.
 */
export const AI_MODES = {
  finer: { label: 'Smart Finer', variant: 'finer', scale: 1, sharpen: 0.5 },
  'denoise-light': { label: 'Smart Denoise (light)', variant: 'light', scale: 1, sharpen: 0 },
  'denoise-strong': { label: 'Smart Denoise (strong)', variant: 'main', scale: 1, sharpen: 0 },
  upscale: { label: 'Upscale', variant: 'main', scale: null, sharpen: 0 },
};

export function hasVariant(version, variant) {
  return variant === 'main' || Boolean(version.variants?.[variant]);
}

export async function loadManifest() {
  const response = await fetch(MANIFEST_URL, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`model list unavailable (HTTP ${response.status})`);
  const manifest = await response.json();
  if (!Array.isArray(manifest.versions) || !manifest.versions.length) throw new Error('model list is empty');
  return manifest;
}

/** The version the user picked in settings if it is still published, else the manifest's current one. */
export function chosenVersion(manifest) {
  const saved = localStorage.getItem(VERSION_KEY);
  return manifest.versions.find((v) => v.id === saved) ?? manifest.versions.find((v) => v.id === manifest.current) ?? manifest.versions[0];
}

export function saveVersionChoice(id, manifest) {
  if (id === manifest.current) localStorage.removeItem(VERSION_KEY);
  else localStorage.setItem(VERSION_KEY, id);
}

/**
 * When a new current version is published and this browser has used AI before, downloads it in the
 * background so the Service Worker caches it before the next AI run.
 */
export function prefetchNewVersion(manifest) {
  const current = manifest.versions.find((v) => v.id === manifest.current);
  if (!current || !localStorage.getItem(USED_KEY) || localStorage.getItem(SEEN_KEY) === current.id) return;
  const file = navigator.gpu ? current.files.webgpu : current.files.wasm;
  const run = () =>
    fetch(new URL(file.path, MANIFEST_URL))
      .then((r) => r.ok && r.arrayBuffer())
      .then((ok) => ok && localStorage.setItem(SEEN_KEY, current.id))
      .catch(() => {});
  ('requestIdleCallback' in window ? requestIdleCallback : setTimeout)(run);
}

export class AiEnhancer {
  #worker = null;
  #nextId = 1;
  #pending = new Map();
  info = null;
  /** Set to 1 after a run with more threads failed or was cut off. */
  maxThreads = 4;
  /** iPhone and iPad: why AI runs on the CPU although there is a GPU, or null. */
  gpuProblem = null;
  #gpuFailures = 0;

  /**
   * iPhone and iPad: moves AI to the CPU until retryGpu(). Returns false if it was not on the GPU.
   * @param {unknown} reason
   */
  giveUpGpu(reason) {
    if (!isIOS || !navigator.gpu || this.gpuProblem) return false;
    // Only the start: browsers add several lines of detail.
    this.gpuProblem = (reason instanceof Error ? reason.message : String(reason)).split(/[\r\n]/)[0].slice(0, 100);
    this.#gpuFailures++;
    this.release();
    return true;
  }

  /** Lets the next photo use the GPU again, unless it keeps failing. */
  retryGpu() {
    if (!this.gpuProblem || this.#gpuFailures > 1) return;
    this.gpuProblem = null;
    this.release();
  }

  #ensureWorker() {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL('../workers/ai.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const task = this.#pending.get(data.id);
      if (!task) return;
      if (data.type === 'progress') {
        task.onProgress?.(data);
        return;
      }
      this.#pending.delete(data.id);
      if (data.type === 'error') {
        const error = new Error(data.error);
        if (data.cancelled) error.name = 'CancelError';
        task.reject(error);
      } else {
        task.resolve(data);
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      this.#fail(new Error(`AI worker stopped: ${event.message || 'possibly out of memory'}`));
    };
    this.#worker = worker;
    return worker;
  }

  /** Shuts the worker down to free the model's memory; the next load() starts a new one. */
  release() {
    this.#fail(new Error('AI was stopped'));
  }

  #fail(error) {
    for (const task of this.#pending.values()) task.reject(error);
    this.#pending.clear();
    this.#worker?.terminate();
    this.#worker = null;
    this.info = null;
  }

  #call(message, transfer = [], onProgress) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onProgress });
      this.#ensureWorker().postMessage({ ...message, id }, transfer);
    });
  }

  /** Loads one variant of a manifest version; resolves with { version, variant, backend, tile, threads }. */
  async load(version, variant) {
    if (this.info?.version === version.id && this.info.variant === variant) return this.info;
    this.info = null;
    // Not ONNX Runtime's GPU build on iPhone and iPad: its file (Asyncify) makes Safari 26 run out of memory
    // while optimizing it, and the page reloads. See https://bugs.webkit.org/show_bug.cgi?id=304810
    const load = (engine) => this.#call({ type: 'load', version, variant, limits: { lowMemory: isMobile, engine, maxThreads: this.maxThreads } });
    if (isIOS && navigator.gpu && !this.gpuProblem) {
      try {
        this.info = await load('gpu-model');
        localStorage.setItem(USED_KEY, '1');
        return this.info;
      } catch (e) {
        this.giveUpGpu(e);
      }
    }
    const engine = isIOS ? 'cpu' : 'auto';
    try {
      this.info = await load(engine);
    } catch (e) {
      if (!isIOS || this.maxThreads === 1) throw e;
      // Threads need a large shared memory block, which the phone may refuse.
      this.maxThreads = 1;
      this.release();
      this.info = await load(engine);
    }
    localStorage.setItem(USED_KEY, '1');
    return this.info;
  }

  /**
   * Enhances and encodes one image; calls run one after another. The bitmap is transferred to the
   * worker and closed there, or closed here if the call is cancelled before it starts.
   */
  enhance(bitmap, { scale, strength, sharpen, options }, onProgress) {
    const generation = this.#generation;
    const run = this.#chain.then(() => {
      if (generation !== this.#generation) {
        bitmap.close();
        const error = new Error('cancelled');
        error.name = 'CancelError';
        throw error;
      }
      return this.#call(
        { type: 'enhance', bitmap, scale, strength, sharpenAmount: sharpen, maxOutputPixels: MAX_OUTPUT_PIXELS, options },
        [bitmap],
        onProgress,
      );
    });
    this.#chain = run.catch(() => {});
    return run;
  }

  /** AI on a slice of a photo; resolves with { pixels, width, height }. See enhanceInSections. */
  enhanceSection(bitmap, { scale, strength, sharpen, section }, onProgress) {
    return this.#call({ type: 'enhance', bitmap, scale, strength, sharpenAmount: sharpen, section }, [bitmap], onProgress);
  }

  /** Encodes a photo from its stored sections. */
  join(message) {
    return this.#call({ type: 'join', ...message });
  }

  /** Stops the running image after its current tile and drops the waiting ones. */
  cancel() {
    this.#generation++;
    for (const id of this.#pending.keys()) this.#worker?.postMessage({ type: 'cancel', id });
  }

  #chain = Promise.resolve();
  #generation = 0;
}
