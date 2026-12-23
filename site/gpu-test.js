// Speed and stability test of lib/gpu-model.js on real phones, before the app relies on it.
import { AI_MODES, chosenVersion, loadManifest, MAX_OUTPUT_PIXELS } from './lib/ai.js';
import { GpuModel } from './lib/gpu-model.js';
import { downscale, inputSize, mirror, sharpen, TILE_PAD } from './lib/tile.js';

const RECORD_KEY = 'gpuTest';
const PHOTO_MP = 12.2; // a 12 MP iPhone photo
const CHECK_SIZE = 64;
/** What ONNX Runtime's CPU engine gives for checkInput() at every CHECK_STEP-th value, for the "finer" model of v2. */
const CHECK_STEP = 12289;
const CHECK_VALUES = [0.6314, 0.1485, 0.5338, -0.0224, 0.5143, 0.3367, 0.3316, 1.0086, 0.5339, 1.0659, 0.373, 0.3751, 0.3699, 0.0001, 0.4008, 0.361];
const CHECK_TOLERANCE = 0.03;

const $ = (id) => document.getElementById(id);
let gpu = null; // { model, tile }

function log(line) {
  const li = document.createElement('li');
  li.textContent = line;
  $('log').append(li);
}

/** Shows the current step and remembers it, so that a crash can be reported on the next visit. */
function step(message) {
  $('status').textContent = message;
  localStorage.setItem(RECORD_KEY, message);
}

function finish(message) {
  $('status').textContent = message;
  localStorage.removeItem(RECORD_KEY);
}

function duration(seconds) {
  return seconds < 90 ? `${Math.round(seconds)} s` : `${(seconds / 60).toFixed(1)} min`;
}

function checkInput() {
  const input = new Float32Array(3 * CHECK_SIZE * CHECK_SIZE);
  for (let i = 0; i < input.length; i++) input[i] = 0.5 + 0.5 * Math.sin(i * 0.37) * Math.cos(i * 0.011);
  return input;
}

async function openGpu() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('this browser gives no access to the GPU');
  const f16 = adapter.features.has('shader-f16');
  log(`GPU: ${[adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || 'unnamed'}, ${f16 ? '16' : '32'}-bit numbers`);
  const device = await adapter.requestDevice({ requiredFeatures: f16 ? ['shader-f16'] : [] });
  device.lost.then(({ message }) => finish(`The GPU stopped: ${message || 'no reason given'}`));
  device.addEventListener('uncapturederror', (event) => log(`GPU error: ${event.error.message}`));

  const version = chosenVersion(await loadManifest());
  const files = version.variants?.[AI_MODES.finer.variant] ?? version.files;
  const response = await fetch(new URL(`models/${(f16 ? files.webgpu : files.wasm).path}`, import.meta.url));
  if (!response.ok) throw new Error(`model download failed (HTTP ${response.status})`);
  return { model: new GpuModel(device, new Uint8Array(await response.arrayBuffer())), version: version.id };
}

async function testSpeed() {
  $('log').replaceChildren();
  step('Loading the model...');
  const { model, version } = await openGpu();

  step('Checking the result...');
  await model.prepare(CHECK_SIZE);
  const output = await model.run(checkInput());
  if (version === 'v2') {
    const worst = Math.max(...CHECK_VALUES.map((value, k) => Math.abs(output[(k * CHECK_STEP) % output.length] - value)));
    log(`Same result as the CPU: ${worst < CHECK_TOLERANCE ? 'yes' : 'NO'} (largest difference ${worst.toFixed(4)})`);
    if (!(worst < CHECK_TOLERANCE)) throw new Error('the GPU result is wrong');
  }

  let best = null;
  for (const tile of [128, 256]) {
    step(`Timing ${tile} px tiles...`);
    const size = tile + 2 * TILE_PAD;
    const input = new Float32Array(3 * size * size).fill(0.5);
    await model.prepare(size);
    await model.run(input); // the first run is slower
    const started = performance.now();
    let runs = 0;
    while (runs < 3 || (performance.now() - started < 4000 && runs < 100)) {
      await model.run(input);
      runs++;
    }
    const perMp = (performance.now() - started) / runs / (tile * tile) * 1000;
    log(`${tile} px tiles: ${perMp.toFixed(1)} s per megapixel, about ${duration(perMp * PHOTO_MP)} for a 12 MP photo`);
    if (!best || perMp < best.perMp) best = { tile, perMp };
  }
  gpu = { model, tile: best.tile };
  $('pick').disabled = false;
  finish('Speed test finished. Now try it on a photo.');
}

/** Smart Finer on a whole photo, tile by tile as in workers/ai.worker.js. */
async function enhance(file) {
  const { model, tile } = gpu;
  let bitmap = await createImageBitmap(file);
  const { width: W, height: H, resized } = inputSize(bitmap.width, bitmap.height, 1, MAX_OUTPUT_PIXELS);
  if (resized) {
    const smaller = await createImageBitmap(bitmap, { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' });
    bitmap.close();
    bitmap = smaller;
  }
  const S = tile + 2 * TILE_PAD;
  const plane = S * S;
  const source = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true });
  const canvas = new OffscreenCanvas(W, H);
  const target = canvas.getContext('2d');
  const input = new Float32Array(3 * plane);
  const total = Math.ceil(W / tile) * Math.ceil(H / tile);
  let done = 0;
  await model.prepare(S);
  const started = performance.now();
  try {
    for (let y0 = 0; y0 < H; y0 += tile) {
      for (let x0 = 0; x0 < W; x0 += tile) {
        const left = Math.max(0, x0 - TILE_PAD);
        const top = Math.max(0, y0 - TILE_PAD);
        const cw = Math.min(W, x0 + tile + TILE_PAD) - left;
        const ch = Math.min(H, y0 + tile + TILE_PAD) - top;
        source.drawImage(bitmap, left, top, cw, ch, 0, 0, cw, ch);
        const pixels = source.getImageData(0, 0, cw, ch).data;
        for (let y = 0; y < S; y++) {
          const sy = mirror(y0 - TILE_PAD + y, H) - top;
          for (let x = 0; x < S; x++) {
            const p = (sy * cw + mirror(x0 - TILE_PAD + x, W) - left) * 4;
            for (let c = 0; c < 3; c++) input[c * plane + y * S + x] = pixels[p + c] / 255;
          }
        }

        const result = sharpen(downscale(await model.run(input), S * 4, 4), S, AI_MODES.finer.sharpen);
        const w = Math.min(tile, W - x0);
        const h = Math.min(tile, H - y0);
        const part = new ImageData(w, h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y + TILE_PAD) * S + x + TILE_PAD;
            const d = (y * w + x) * 4;
            for (let c = 0; c < 3; c++) part.data[d + c] = result[c * plane + i] * 255;
            part.data[d + 3] = 255;
          }
        }
        target.putImageData(part, x0, y0);
        done++;
        $('progress').value = done / total;
        const seconds = (performance.now() - started) / 1000;
        step(`Photo: ${Math.floor((done / total) * 100)}%, about ${duration((seconds / done) * (total - done))} left`);
      }
    }
  } finally {
    bitmap.close();
  }
  const seconds = (performance.now() - started) / 1000;
  step('Saving the photo...');
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  canvas.width = canvas.height = 1;
  return { blob, seconds, W, H };
}

async function testPhoto(file) {
  $('progress').hidden = false;
  $('progress').value = 0;
  $('result').hidden = true;
  const { blob, seconds, W, H } = await enhance(file);
  if ($('image').src) URL.revokeObjectURL($('image').src);
  $('image').src = URL.createObjectURL(blob);
  $('result').hidden = false;
  const line = `Photo of ${((W * H) / 1e6).toFixed(1)} MP done in ${duration(seconds)}`;
  log(line);
  finish(`${line}.`);
}

/** Runs one test with the buttons off and the screen kept on. */
async function run(test) {
  const buttons = [$('start'), $('pick')];
  const before = $('pick').disabled;
  for (const button of buttons) button.disabled = true;
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    await test();
  } catch (e) {
    finish(`Failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    lock?.release();
    $('progress').hidden = true;
    $('start').disabled = Boolean(gpu); // one model is enough; reload to test again
    $('pick').disabled = before && !gpu;
  }
}

$('start').addEventListener('click', () => run(testSpeed));
$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (file) run(() => testPhoto(file));
});
// Fires when the user leaves or reloads, but not when the browser kills the page.
window.addEventListener('pagehide', () => localStorage.removeItem(RECORD_KEY));

const last = localStorage.getItem(RECORD_KEY);
if (last) finish(`The last test was cut off by a page crash at: ${last}`);
