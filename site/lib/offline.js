// Download for offline use: stores everything AI needs on this device. The Service Worker already keeps the app's own files.
import { isIOS } from './device.js';

/** Used as a cache name in sw.js too, like 'models'. */
const VENDOR_CACHE = 'vendor';
const MODEL_CACHE = 'models';
const VENDOR_DIR = 'vendor/onnxruntime-web-1.31.1/';
const RUNTIMES = {
  webgpu: [
    { path: `${VENDOR_DIR}ort.webgpu.min.mjs`, bytes: 70742 },
    { path: `${VENDOR_DIR}ort-wasm-simd-threaded.asyncify.mjs`, bytes: 53457 },
    { path: `${VENDOR_DIR}ort-wasm-simd-threaded.asyncify.wasm`, bytes: 28747738 },
  ],
  wasm: [
    { path: `${VENDOR_DIR}ort.wasm.min.mjs`, bytes: 53725 },
    { path: `${VENDOR_DIR}ort-wasm-simd-threaded.mjs`, bytes: 24738 },
    { path: `${VENDOR_DIR}ort-wasm-simd-threaded.wasm`, bytes: 14848852 },
  ],
};

export const canGoOffline = 'serviceWorker' in navigator && 'caches' in globalThis;

/**
 * The files every AI mode of a model version needs on this device, as { path, bytes, cache }.
 * iPhone and iPad run our own GPU code, and fall back to the CPU when the GPU fails.
 * @param {{ gpu: boolean, f16: boolean, ios?: boolean }} device
 */
export function filesFor(version, { gpu, f16, ios = isIOS }) {
  const sets = [version.files, ...Object.values(version.variants ?? {})];
  const runtimes = gpu && !ios ? RUNTIMES.webgpu : RUNTIMES.wasm;
  const models = [];
  if (gpu && f16) models.push(...sets.map((files) => files.webgpu));
  if (!gpu || !f16 || ios) models.push(...sets.map((files) => files.wasm));
  return [
    ...models.map(({ path, bytes }) => ({ path: `models/${path}`, bytes, cache: MODEL_CACHE })),
    ...runtimes.map((file) => ({ ...file, cache: VENDOR_CACHE })),
  ];
}

let gpuInfo = null;

async function readGpu() {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
  return { gpu: Boolean(adapter), f16: Boolean(adapter?.features.has('shader-f16')) };
}

const urlOf = ({ path }) => new URL(`../${path}`, import.meta.url).href;

/** The files of filesFor() that are not stored yet. */
export async function missingFiles(version) {
  gpuInfo ??= readGpu();
  const files = filesFor(version, await gpuInfo);
  const stored = await Promise.all(files.map(async (file) => (await caches.open(file.cache)).match(urlOf(file))));
  return files.filter((_, i) => !stored[i]);
}

export function totalBytes(files) {
  return files.reduce((sum, { bytes }) => sum + bytes, 0);
}

/** Stores the files one by one; onProgress gets the bytes stored so far. What is stored stays when a later file fails. */
export async function storeFiles(files, onProgress) {
  await navigator.serviceWorker.ready;
  let done = 0;
  for (const file of files) {
    const url = urlOf(file);
    const cache = await caches.open(file.cache);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // The Service Worker stores it on the way, except on a page it does not control yet.
    if (await cache.match(url)) await response.body?.cancel();
    else await cache.put(url, response);
    // A Wi-Fi sign-in page may answer instead of the site.
    const size = (await (await cache.match(url)).blob()).size;
    if (size !== file.bytes) {
      await cache.delete(url);
      throw new Error('a file arrived incomplete');
    }
    done += file.bytes;
    onProgress(done);
  }
  // Asks the browser not to delete stored files when space runs low; it may say no.
  await navigator.storage?.persist?.().catch(() => false);
}
