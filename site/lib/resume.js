// Runs that can continue after a page reload (iPhone and iPad, where Safari reloads heavy pages).
// A job keeps its settings, its unfinished photos and with AI the finished sections of the
// current photo, on this device. Everything is deleted when the run ends, is discarded, or a new one starts.
import { MAX_OUTPUT_PIXELS } from './ai.js';
import { readPref, writePref } from './prefs.js';
import { keysFrom, paddedKey, withStore } from './store.js';
import { inputSize, planSections, SECTION_ROW, TILE_PAD } from './tile.js';

const JOB_KEY = 'job';
const FILE_PREFIX = 'jobfile:';
const SECTION_ROOT = 'section:';
/** Names the section plan, so sections stored by an app version with another plan are not mixed in. */
const SECTION_PREFIX = `${SECTION_ROOT}${SECTION_ROW}:`;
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

/** What the job keeps for one photo. Delete it once its result is safe, not after a failure: a page that is being reloaded makes photos fail too. */
export function photoKeys(index) {
  return [paddedKey(FILE_PREFIX, index), keysFrom(paddedKey(SECTION_PREFIX, index))];
}

/** For a photo whose result went elsewhere, such as Safe Place. */
export async function finishPhoto(index) {
  for (const key of photoKeys(index)) await withStore('readwrite', (store) => store.delete(key)).catch(() => {});
}

export async function dropJob() {
  writePref(RECORD_KEY, null);
  await withStore('readwrite', (store) => store.delete(JOB_KEY)).catch(() => {});
  for (const prefix of [FILE_PREFIX, SECTION_ROOT]) {
    await withStore('readwrite', (store) => store.delete(keysFrom(prefix))).catch(() => {});
  }
}

// ---- What the run was doing when it stopped ----

let record = null;
let written = 0;

function writeRecord() {
  written = Date.now();
  writePref(RECORD_KEY, JSON.stringify(record));
}

/** @param {{ backend: string, threads: number }} info from AiEnhancer.load */
export function startRecord(engine, { backend, threads }) {
  record = { engine, backend, threads, started: Date.now(), hidden: document.hidden };
  writeRecord();
}

/** Call when a run changes to another engine. */
export function noteEngine(engine, { backend, threads }) {
  if (!record || record.engine === engine) return;
  Object.assign(record, { engine, backend, threads });
  writeRecord();
}

export function noteProgress(name, percent) {
  if (!record) return;
  Object.assign(record, { name, percent, at: Date.now() });
  if (Date.now() - written > 1000) writeRecord();
}

export function endRecord() {
  record = null;
  writePref(RECORD_KEY, null);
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

/** What to avoid next time when the page died in view during a run: 'gpu', 'threads' or null. */
export function crashSuspect() {
  try {
    const last = JSON.parse(readPref(RECORD_KEY));
    if (!last || last.left || last.hidden) return null;
    return last.backend === 'webgpu' ? 'gpu' : last.threads > 1 ? 'threads' : null;
  } catch {
    return null;
  }
}

/** "stopped at 51% of IMG_1.jpg, 4 min in, on the GPU, with Safari in the background", or '' when unknown. */
export function describeStop() {
  let last;
  try {
    last = JSON.parse(readPref(RECORD_KEY));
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

/** iOS may take the GPU away from a page in the background, where a retry would fail too. */
function untilVisible() {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }));
}

/**
 * Runs AI on one photo in sections, storing each. Sections already stored for this photo are skipped.
 * A section that fails twice on the GPU moves the rest of the photo to the CPU. Closes the bitmap.
 * @param {{ onProgress: (p: { done: number, total: number, etaMs: number }) => void, onEngine: (info: object) => void, isCancelled: () => boolean }} hooks
 *   done and total count pixels
 */
export async function enhanceInSections(ai, bitmap, settings, index, { onProgress, onEngine, isCancelled }) {
  const { scale, strength, sharpen, version, variant, options } = settings;
  const size = inputSize(bitmap.width, bitmap.height, scale, MAX_OUTPUT_PIXELS);
  let source = bitmap;
  if (size.resized) {
    source = await createImageBitmap(bitmap, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    bitmap.close();
  }
  const { width, height } = size;
  const sections = planSections(width, height, scale);
  const total = width * height;
  const stored = new Set(await withStore('readonly', (store) => store.getAllKeys(keysFrom(paddedKey(SECTION_PREFIX, index)))));
  const started = performance.now();
  let done = 0;
  let doneHere = 0;

  try {
    for (const [n, { y, height: h }] of sections.entries()) {
      const key = paddedKey(SECTION_PREFIX, index, n);
      const pixels = width * h;
      if (stored.has(key)) {
        done += pixels;
        continue;
      }
      if (isCancelled()) throw Object.assign(new Error('cancelled'), { name: 'CancelError' });

      const top = Math.max(0, y - TILE_PAD);
      const run = async () => {
        onEngine(await ai.load(version, variant));
        const crop = await createImageBitmap(source, 0, top, width, Math.min(height, y + h + TILE_PAD) - top);
        return ai.enhanceSection(crop, { scale, strength, sharpen, section: { top: y - top, height: h } }, (p) => {
          const part = (p.done / p.total) * pixels;
          onProgress({ done: done + part, total, etaMs: ((performance.now() - started) / (doneHere + part)) * (total - done - part) });
        });
      };
      let result;
      try {
        result = await run();
      } catch (e) {
        if (e?.name === 'CancelError' || isCancelled()) throw e;
        // The worker may have crashed for lack of memory: try once more with a fresh one.
        ai.release();
        await untilVisible();
        try {
          result = await run();
        } catch (again) {
          if (again?.name === 'CancelError' || isCancelled() || !ai.giveUpGpu(again)) throw again;
          result = await run();
        }
      }
      await withStore('readwrite', (store) => store.put({ y: y * scale, width: result.width, height: result.height, pixels: result.pixels }, key));
      done += pixels;
      doneHere += pixels;
    }
  } finally {
    source.close();
  }
  // A fresh worker without the model: joining needs memory for the whole photo. Not on the CPU, where a
  // restart leaves thread memory behind.
  const onGpu = ai.info?.backend === 'webgpu';
  if (onGpu) ai.release();
  const joined = await ai.join({ prefix: paddedKey(SECTION_PREFIX, index), width: width * scale, height: height * scale, options });
  if (onGpu) ai.release();
  return { ...joined, resized: size.resized };
}
