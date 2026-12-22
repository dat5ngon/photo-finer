import { Renderer, DEFAULT_PARAMS } from './gl/renderer.js';
import { fitWithin } from './lib/process.js';
import { createRunner } from './lib/runner.js';
import {
  canPickFolder,
  ensureWriteAccess,
  extensionFor,
  FolderTarget,
  loadOutputFolder,
  outputName,
  pickOutputFolder,
  ZipTarget,
} from './lib/save.js';

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_PREVIEW_EDGE = 2048;
const STATUS_LABELS = {
  queued: 'Queued',
  working: 'Working',
  saving: 'Saving',
  saved: 'Saved',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const $ = (id) => document.getElementById(id);
const els = {
  fileInput: $('file-input'),
  folderInput: $('folder-input'),
  stage: $('stage'),
  dropHint: $('drop-hint'),
  preview: $('preview'),
  queue: $('queue'),
  count: $('count'),
  clear: $('clear'),
  controls: $('controls'),
  compare: $('compare'),
  reset: $('reset'),
  format: $('format'),
  quality: $('quality'),
  saveMode: $('save-mode'),
  folderRow: $('folder-row'),
  folderName: $('folder-name'),
  chooseFolder: $('choose-folder'),
  progress: $('progress'),
  process: $('process'),
  cancel: $('cancel'),
  status: $('status'),
};
const sliders = Object.keys(DEFAULT_PARAMS).map((name) => $(name));

const state = {
  /** @type {{ file: File, status: string, button: HTMLButtonElement, stateEl: HTMLElement }[]} */
  items: [],
  selected: null,
  previewBitmap: null,
  previewToken: 0,
  renderer: null,
  params: { ...DEFAULT_PARAMS },
  bypass: false,
  frame: 0,
  running: false,
  runner: null,
  outputDir: null,
};

function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle('error', isError);
}

function errorText(e) {
  return e instanceof Error ? e.message : String(e);
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function scheduleRender() {
  if (state.frame) return;
  state.frame = requestAnimationFrame(() => {
    state.frame = 0;
    state.renderer?.render(state.params, state.bypass);
  });
}

function updateOutputs() {
  for (const slider of sliders) {
    const value = Number(slider.value);
    const out = els.controls.querySelector(`output[for="${slider.id}"]`);
    out.textContent = slider.id === 'exposure' ? `${value > 0 ? '+' : ''}${value.toFixed(2)} EV` : value.toFixed(2);
  }
  els.controls.querySelector('output[for="quality"]').textContent = `${Math.round(Number(els.quality.value) * 100)}%`;
}

function readParams() {
  for (const slider of sliders) state.params[slider.id] = Number(slider.value);
}

function resetSlider(slider) {
  slider.value = String(DEFAULT_PARAMS[slider.id]);
}

function getRenderer() {
  if (!state.renderer) state.renderer = new Renderer(els.preview);
  return state.renderer;
}

// ---- Photo list ----

function fileKey(file) {
  return `${file.webkitRelativePath || file.name}|${file.size}|${file.lastModified}`;
}

function setItemStatus(item, status, detail = '') {
  item.status = status;
  item.button.parentElement.dataset.status = status;
  item.stateEl.textContent = STATUS_LABELS[status];
  item.button.title = detail ? `${item.file.name}: ${detail}` : item.file.name;
}

function updateQueueUi() {
  const n = state.items.length;
  els.count.textContent = String(n);
  els.process.textContent = n ? `Process ${plural(n, 'photo')}` : 'Process photos';
  els.process.disabled = state.running || n === 0;
  els.clear.disabled = state.running || n === 0;
  els.fileInput.disabled = state.running;
  els.folderInput.disabled = state.running;
}

function addFiles(fileList) {
  if (state.running) return;
  const known = new Set(state.items.map((item) => fileKey(item.file)));
  let added = 0;
  let notImages = 0;
  let tooLarge = 0;
  let overLimit = 0;

  for (const file of fileList) {
    if (!file.type.startsWith('image/')) {
      notImages++;
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      tooLarge++;
      continue;
    }
    if (known.has(fileKey(file))) continue;
    if (state.items.length >= MAX_FILES) {
      overLimit++;
      continue;
    }
    known.add(fileKey(file));

    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'item';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = file.webkitRelativePath || file.name;
    const stateEl = document.createElement('span');
    stateEl.className = 'state';
    button.append(name, stateEl);
    li.append(button);
    els.queue.append(li);

    const item = { file, status: 'queued', button, stateEl };
    button.addEventListener('click', () => selectItem(item));
    setItemStatus(item, 'queued');
    state.items.push(item);
    added++;
  }

  updateQueueUi();
  if (!state.selected && state.items.length) selectItem(state.items[0], { quiet: true });

  const skipped = [];
  if (notImages) skipped.push(`${plural(notImages, 'file')} not an image`);
  if (tooLarge) skipped.push(`${plural(tooLarge, 'file')} over ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  if (overLimit) skipped.push(`${overLimit} over the ${MAX_FILES}-photo limit`);
  const message = `Added ${plural(added, 'photo')}${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}.`;
  setStatus(message, added === 0 && skipped.length > 0);
}

function clearItems() {
  if (state.running) return;
  state.items = [];
  state.selected = null;
  state.previewToken++;
  state.previewBitmap?.close();
  state.previewBitmap = null;
  els.queue.replaceChildren();
  els.preview.hidden = true;
  els.dropHint.hidden = false;
  els.compare.disabled = true;
  els.reset.disabled = true;
  els.progress.hidden = true;
  updateQueueUi();
  setStatus('');
}

/** @param {{ quiet?: boolean }} [opts] quiet keeps the current status message */
function selectItem(item, { quiet = false } = {}) {
  if (state.selected) state.selected.button.removeAttribute('aria-current');
  state.selected = item;
  item.button.setAttribute('aria-current', 'true');
  showPreview(item.file, quiet);
}

async function showPreview(file, quiet) {
  const token = ++state.previewToken;
  let full;
  try {
    full = await createImageBitmap(file);
  } catch (e) {
    if (token === state.previewToken) setStatus(`Cannot preview ${file.name}: ${errorText(e)}`, true);
    return;
  }

  try {
    const renderer = getRenderer();
    const dpr = window.devicePixelRatio || 1;
    const box = els.stage.getBoundingClientRect();
    const limit = Math.min(MAX_PREVIEW_EDGE, renderer.maxTextureSize);
    const size = fitWithin(
      full.width,
      full.height,
      Math.min(limit, Math.max(320, box.width * dpr)),
      Math.min(limit, Math.max(320, box.height * dpr)),
    );
    const preview = await createImageBitmap(full, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    if (token !== state.previewToken) {
      preview.close();
      return;
    }

    state.previewBitmap?.close();
    state.previewBitmap = preview;
    renderer.setImage(preview);
    els.preview.hidden = false;
    els.dropHint.hidden = true;
    els.compare.disabled = false;
    els.reset.disabled = false;
    scheduleRender();
    if (!state.running && !quiet) {
      setStatus(`${file.name}: ${full.width} x ${full.height} (${((full.width * full.height) / 1e6).toFixed(1)} MP)`);
    }
  } catch (e) {
    if (token === state.previewToken) setStatus(`Cannot preview ${file.name}: ${errorText(e)}`, true);
  } finally {
    full.close();
  }
}

// ---- Output folder ----

function updateFolderUi() {
  const useFolder = els.saveMode.value === 'folder';
  els.folderRow.hidden = !useFolder;
  els.folderName.textContent = state.outputDir ? state.outputDir.name : 'No folder chosen';
}

async function chooseFolder() {
  try {
    state.outputDir = await pickOutputFolder();
    updateFolderUi();
    return true;
  } catch (e) {
    if (e?.name !== 'AbortError') setStatus(`Cannot use that folder: ${errorText(e)}`, true);
    return false;
  }
}

/** Must run straight from the click: the folder picker and permission prompt need a user gesture. */
async function openTarget() {
  if (els.saveMode.value !== 'folder') return new ZipTarget('enhanced-photos');
  if (!state.outputDir && !(await chooseFolder())) return null;
  if (!(await ensureWriteAccess(state.outputDir))) {
    setStatus('No permission to save in that folder. Choose it again or save as ZIP.', true);
    return null;
  }
  return new FolderTarget(state.outputDir);
}

// ---- Batch processing ----

function setRunning(running) {
  state.running = running;
  els.cancel.hidden = !running;
  els.cancel.disabled = false;
  els.saveMode.disabled = running;
  els.chooseFolder.disabled = running;
  els.format.disabled = running;
  els.quality.disabled = running;
  updateQueueUi();
}

async function processAll() {
  if (state.running || !state.items.length) return;
  let target;
  try {
    target = await openTarget();
  } catch (e) {
    setStatus(`Cannot save: ${errorText(e)}`, true);
    return;
  }
  if (!target) return;

  const items = [...state.items];
  const params = { ...state.params };
  const options = { type: els.format.value, quality: Number(els.quality.value) };
  const notes = new Set();
  let done = 0;
  let saved = 0;
  let failed = 0;
  let cancelled = 0;

  setRunning(true);
  items.forEach((item) => setItemStatus(item, 'queued'));
  els.progress.max = items.length;
  els.progress.value = 0;
  els.progress.hidden = false;

  try {
    state.runner ??= createRunner();
    const runner = await state.runner;
    const startedAt = performance.now();
    setStatus(`Processing ${plural(items.length, 'photo')} on ${runner.kind === 'workers' ? plural(runner.size, 'worker') : 'the main thread'}...`);

    await Promise.all(
      items.map(async (item) => {
        try {
          const result = await runner.run({ file: item.file, params, options }, () => setItemStatus(item, 'working'));
          setItemStatus(item, 'saving');
          const name = await target.save(outputName(item.file.name, result.blob.type), result.blob, result.crc);
          setItemStatus(item, 'saved', name);
          saved++;
          if (result.resized) notes.add("some photos were downscaled to fit this device's limits");
          if (result.blob.type !== options.type) {
            notes.add(`this browser cannot encode ${extensionFor(options.type).toUpperCase()}, so it saved ${extensionFor(result.blob.type).toUpperCase()}`);
          }
        } catch (e) {
          if (e?.name === 'CancelError') {
            cancelled++;
            setItemStatus(item, 'cancelled');
          } else {
            failed++;
            setItemStatus(item, 'failed', errorText(e));
          }
        } finally {
          done++;
          els.progress.value = done;
          if (!cancelled) setStatus(`Processed ${done} of ${items.length}...`);
        }
      }),
    );

    await target.finish();
    const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
    const parts = [`Saved ${saved} of ${items.length} to ${target.label} in ${seconds} s`];
    if (failed) parts.push(`${failed} failed (hover a photo for the reason)`);
    if (cancelled) parts.push(`${cancelled} cancelled`);
    parts.push(...notes);
    setStatus(`${parts.join('; ')}.`, failed > 0);
  } catch (e) {
    setStatus(`Processing stopped: ${errorText(e)}`, true);
  } finally {
    setRunning(false);
  }
}

async function cancelAll() {
  if (!state.running || !state.runner) return;
  els.cancel.disabled = true;
  (await state.runner).cancel();
  setStatus('Cancelling: photos already in progress will finish and save.');
}

function setBypass(on) {
  if (state.bypass === on) return;
  state.bypass = on;
  scheduleRender();
}

// ---- Events ----

els.controls.addEventListener('input', (event) => {
  if (sliders.includes(event.target)) {
    readParams();
    scheduleRender();
  }
  updateOutputs();
});
for (const slider of sliders) {
  slider.addEventListener('dblclick', () => {
    resetSlider(slider);
    readParams();
    updateOutputs();
    scheduleRender();
  });
}
els.controls.addEventListener('submit', (event) => event.preventDefault());

els.reset.addEventListener('click', () => {
  sliders.forEach(resetSlider);
  readParams();
  updateOutputs();
  scheduleRender();
});

// Before/after: hold with pointer, or hold Space/Enter while the button has focus.
els.compare.addEventListener('pointerdown', (event) => {
  els.compare.setPointerCapture(event.pointerId);
  setBypass(true);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  els.compare.addEventListener(type, () => setBypass(false));
}
els.compare.addEventListener('keydown', (event) => {
  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    setBypass(true);
  }
});
els.compare.addEventListener('keyup', () => setBypass(false));
els.compare.addEventListener('blur', () => setBypass(false));

els.saveMode.addEventListener('change', updateFolderUi);
els.chooseFolder.addEventListener('click', chooseFolder);
els.process.addEventListener('click', processAll);
els.cancel.addEventListener('click', cancelAll);
els.clear.addEventListener('click', clearItems);

for (const input of [els.fileInput, els.folderInput]) {
  input.addEventListener('change', () => {
    addFiles(input.files ?? []);
    input.value = '';
  });
}
els.stage.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.stage.classList.add('dragging');
});
els.stage.addEventListener('dragleave', () => els.stage.classList.remove('dragging'));
els.stage.addEventListener('drop', (event) => {
  event.preventDefault();
  els.stage.classList.remove('dragging');
  addFiles(event.dataTransfer?.files ?? []);
});

// GPU context loss (driver reset, too many contexts): wait for restore, then redraw.
els.preview.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  setStatus('Graphics context lost; waiting for the browser to restore it...', true);
});
els.preview.addEventListener('webglcontextrestored', () => {
  try {
    state.renderer?.restore();
    scheduleRender();
    setStatus('Graphics context restored.');
  } catch (e) {
    setStatus(`Cannot restore graphics: ${errorText(e)}`, true);
  }
});

// ---- Start ----

if (!canPickFolder) {
  els.saveMode.querySelector('option[value="folder"]').remove();
  els.saveMode.value = 'zip';
}
updateOutputs();
updateFolderUi();
updateQueueUi();
loadOutputFolder().then((dir) => {
  state.outputDir = dir;
  updateFolderUi();
});
try {
  getRenderer();
} catch (e) {
  setStatus(errorText(e), true);
  els.fileInput.disabled = true;
  els.folderInput.disabled = true;
}
