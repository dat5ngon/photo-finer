// AI runs that can continue after a page reload (iPhone and iPad, where Safari reloads long runs).
// A job keeps its settings, its unfinished photos and the finished sections of the current photo on
// this device. Everything is deleted when the run ends, is discarded, or a new one starts.
import { MAX_OUTPUT_PIXELS } from './ai.js';
import { keysFrom, paddedKey, withStore } from './store.js';
import { inputSize, planSections, tileCount, TILE_PAD } from './tile.js';

const JOB_KEY = 'job';
const FILE_PREFIX = 'jobfile:';
export const SECTION_PREFIX = 'section:';
const RECORD_KEY = 'aiRun';

export async function saveJob(settings, files) {
  await dropJob();
  for (const [index, file] of files.entries()) {
    const entry = { index, name: file.name, type: file.type, lastModified: file.lastModified, data: await file.arrayBuffer() };
    await withStore('readwrite', (store) => store.put(entry, paddedKey(FILE_PREFIX, index)));
  }
  // Last, so a job is only ever found complete.
  await withStore('readwrite', (store) => store.put(settings, JOB_KEY));
}

/** The interrupted job as { settings, photos: [{ index, file }] }, or null. */
export async function loadJob() {
  try {
    const settings = await withStore('readonly', (store) => store.get(JOB_KEY));
    if (!settings) return null;
    const entries = await withStore('readonly', (store) => store.getAll(keysFrom(FILE_PREFIX)));
    const photos = entries.map(({ index, name, type, lastModified, data }) => ({ index, file: new File([data], name, { type, lastModified }) }));
    return photos.length ? { settings, photos } : null;
  } catch {
    return null;
  }
}

/** Call once a photo's result is stored, or has failed for good. */
export async function finishPhoto(index) {
  await withStore('readwrite', (store) => store.delete(paddedKey(FILE_PREFIX, index))).catch(() => {});
  await withStore('readwrite', (store) => store.delete(keysFrom(paddedKey(SECTION_PREFIX, index)))).catch(() => {});
}

export async function dropJob() {
  localStorage.removeItem(RECORD_KEY);
  await withStore('readwrite', (store) => store.delete(JOB_KEY)).catch(() => {});
  for (const prefix of [FILE_PREFIX, SECTION_PREFIX]) {
    await withStore('readwrite', (store) => store.delete(keysFrom(prefix))).catch(() => {});
  }
}

// ---- What the run was doing when it stopped ----

let record = null;
let written = 0;

function writeRecord() {
  written = Date.now();
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(record));
  } catch {
    // Storage is full: the record is only a hint.
  }
}

export function startRecord(engine, threads) {
  record = { engine, threads, started: Date.now(), hidden: document.hidden };
  writeRecord();
}

export function noteProgress(name, percent) {
  if (!record) return;
  Object.assign(record, { name, percent, at: Date.now() });
  if (Date.now() - written > 1000) writeRecord();
}

export function endRecord() {
  record = null;
  localStorage.removeItem(RECORD_KEY);
}

document.addEventListener('visibilitychange', () => {
  if (!record) return;
  record.hidden = document.hidden;
  writeRecord();
});
// Fires when the user reloads, closes or leaves the page, but not when the browser kills it.
window.addEventListener('pagehide', () => {
  if (!record) return;
  record.left = true;
  writeRecord();
});

/** True when the page died in view during a run with several threads. */
export function diedWithThreads() {
  try {
    const last = JSON.parse(localStorage.getItem(RECORD_KEY));
    return last?.threads > 1 && !last.left && !last.hidden;
  } catch {
    return false;
  }
}

/** "stopped at 51% of IMG_1.jpg, 4 min in, on the GPU, with Safari in the background", or '' when unknown. */
export function describeStop() {
  let last;
  try {
    last = JSON.parse(localStorage.getItem(RECORD_KEY));
  } catch {
    return '';
  }
  if (!last?.at) return '';
  const seconds = Math.round((last.at - last.started) / 1000);
  const time = seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  const how = last.left ? 'when the page was reloaded or closed' : last.hidden ? 'with the page in the background or the screen off' : 'with the page on screen';
  return `stopped at ${last.percent}% of ${last.name}, ${time} in, on ${last.engine}, ${how}`;
}

// ---- Sections ----

/**
 * Runs AI on one photo in sections, storing each. On the GPU it restarts the AI worker between them, so
 * memory the worker holds on to cannot build up. Sections already stored for this photo are skipped. Closes the bitmap.
 * @param {{ onProgress: (p: { done: number, total: number, etaMs: number }) => void, isCancelled: () => boolean }} hooks
 */
export async function enhanceInSections(ai, bitmap, settings, index, { onProgress, isCancelled }) {
  const { scale, strength, sharpen, version, variant, options } = settings;
  const { tile, backend } = await ai.load(version, variant);
  const size = inputSize(bitmap.width, bitmap.height, scale, MAX_OUTPUT_PIXELS);
  let source = bitmap;
  if (size.resized) {
    source = await createImageBitmap(bitmap, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    bitmap.close();
  }
  const { width, height } = size;
  const sections = planSections(width, height, tile, scale);
  const total = tileCount(width, height, tile);
  const stored = new Set(await withStore('readonly', (store) => store.getAllKeys(keysFrom(paddedKey(SECTION_PREFIX, index)))));
  const started = performance.now();
  let done = 0;
  let doneHere = 0;

  try {
    for (const [n, { y, height: h }] of sections.entries()) {
      const key = paddedKey(SECTION_PREFIX, index, n);
      const tiles = tileCount(width, h, tile);
      if (stored.has(key)) {
        done += tiles;
        continue;
      }
      if (isCancelled()) throw Object.assign(new Error('cancelled'), { name: 'CancelError' });
      // On the CPU a restart leaves thread memory behind, and memory stays level without it.
      if (doneHere && backend === 'webgpu') ai.release();

      const top = Math.max(0, y - TILE_PAD);
      const run = async () => {
        await ai.load(version, variant);
        const crop = await createImageBitmap(source, 0, top, width, Math.min(height, y + h + TILE_PAD) - top);
        return ai.enhanceSection(crop, { scale, strength, sharpen, section: { top: y - top, height: h } }, (p) => {
          const here = doneHere + p.done;
          onProgress({ done: done + p.done, total, etaMs: ((performance.now() - started) / here) * (total - done - p.done) });
        });
      };
      let result;
      try {
        result = await run();
      } catch (e) {
        if (e?.name === 'CancelError' || isCancelled()) throw e;
        // The worker may have crashed for lack of memory: try once more with a fresh one.
        ai.release();
        result = await run();
      }
      await withStore('readwrite', (store) => store.put({ y: y * scale, width: result.width, height: result.height, pixels: result.pixels }, key));
      done += tiles;
      doneHere += tiles;
    }
  } finally {
    source.close();
  }
  // A fresh worker without the model: joining needs memory for the whole photo.
  if (backend === 'webgpu') ai.release();
  const joined = await ai.join({ prefix: paddedKey(SECTION_PREFIX, index), width: width * scale, height: height * scale, options });
  if (backend === 'webgpu') ai.release();
  return { ...joined, resized: size.resized };
}
