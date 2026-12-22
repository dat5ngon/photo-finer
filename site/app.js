import { Renderer, DEFAULT_PARAMS } from './gl/renderer.js';
import { fitWithin } from './lib/process.js';
import { inputSize, tileCount } from './lib/tile.js';
import { createRunner } from './lib/runner.js';
import { initFeedback, sendRating } from './lib/feedback.js';
import {
  AI_MODES,
  AiEnhancer,
  chosenVersion,
  hasVariant,
  isMobile,
  loadManifest,
  MAX_OUTPUT_PIXELS,
  MOBILE_WARN_PIXELS,
  prefetchNewVersion,
  saveVersionChoice,
} from './lib/ai.js';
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
const TRY_SIZE = 256;
const STATUS_LABELS = {
  queued: 'Queued',
  working: 'Working',
  enhancing: 'AI',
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
  aiOn: $('ai-on'),
  aiMode: $('ai-mode'),
  aiLevel: $('ai-level'),
  aiLevelRow: $('ai-level-row'),
  aiScale: $('ai-scale'),
  aiScaleRow: $('ai-scale-row'),
  aiStrength: $('ai-strength'),
  aiTry: $('ai-try'),
  aiVersion: $('ai-version'),
  aiNote: $('ai-note'),
  feedbackNote: $('feedback-note'),
  tryDialog: $('try-dialog'),
  tryTitle: $('try-title'),
  tryBefore: $('try-before'),
  tryAfter: $('try-after'),
  tryNote: $('try-note'),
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
  trying: false,
  tryPoint: { x: 0.5, y: 0.5 },
  cancelRequested: false,
  runner: null,
  outputDir: null,
  ai: new AiEnhancer(),
  manifest: null,
  feedbackOn: false,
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
  els.controls.querySelector('output[for="ai-strength"]').textContent = `${els.aiStrength.value}%`;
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
  const busy = state.running || state.trying;
  els.process.disabled = busy || n === 0;
  els.clear.disabled = busy || n === 0;
  els.fileInput.disabled = busy;
  els.folderInput.disabled = busy;
  updateAiUi();
}

function addFiles(fileList) {
  if (state.running || state.trying) return;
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
  if (state.running || state.trying) return;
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
  state.tryPoint = { x: 0.5, y: 0.5 };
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
  if (state.running || state.trying || !state.items.length) return;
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
  const useAi = els.aiOn.checked && Boolean(state.manifest);
  const ai = useAi ? aiSettings() : null;
  const notes = new Set();
  let done = 0;
  let saved = 0;
  let failed = 0;
  let cancelled = 0;

  setRunning(true);
  state.cancelRequested = false;
  items.forEach((item) => {
    setItemStatus(item, 'queued');
    item.button.parentElement.querySelector('.rate')?.remove();
  });
  els.progress.max = items.length;
  els.progress.value = 0;
  els.progress.hidden = false;

  const progressText = () => `Processed ${done} of ${items.length}`;

  try {
    state.runner ??= createRunner();
    const runner = await state.runner;
    let where = runner.kind === 'workers' ? plural(runner.size, 'worker') : 'the main thread';
    let aiInfo = null;
    if (useAi) {
      aiInfo = await loadAi(ai);
      where += ` and ${ai.label} on ${backendLabel(aiInfo)}`;
    }
    const startedAt = performance.now();
    setStatus(`Processing ${plural(items.length, 'photo')} with ${where}...`);

    // With AI on, at most two photos are in flight so decoded images do not pile up in memory.
    await forEachLimited(items, useAi ? 2 : items.length, async (item) => {
      try {
        if (state.cancelRequested) throw Object.assign(new Error('cancelled'), { name: 'CancelError' });
        let result;
        if (useAi) {
          const adjusted = await runner.run(
            { file: item.file, params, options: { ...options, output: 'bitmap' } },
            () => setItemStatus(item, 'working'),
          );
          setItemStatus(item, 'enhancing');
          result = await state.ai.enhance(adjusted.bitmap, { ...ai, options }, (p) => {
            setItemStatus(item, 'enhancing', `${Math.round((p.done / p.total) * 100)}%`);
            setStatus(`${progressText()}; AI on ${item.file.name}: ${Math.round((p.done / p.total) * 100)}%, about ${Math.ceil(p.etaMs / 1000)} s left`);
          });
          if (result.resized) notes.add(`some photos were reduced before AI to keep results under ${MAX_OUTPUT_PIXELS / 1e6} MP`);
          if (adjusted.resized) notes.add("some photos were downscaled to fit this device's limits");
        } else {
          result = await runner.run({ file: item.file, params, options }, () => setItemStatus(item, 'working'));
          if (result.resized) notes.add("some photos were downscaled to fit this device's limits");
        }
        setItemStatus(item, 'saving');
        const name = await target.save(outputName(item.file.name, result.blob.type), result.blob, result.crc);
        setItemStatus(item, 'saved', name);
        saved++;
        if (aiInfo && state.feedbackOn) addRating(item, { modelVersion: aiInfo.version, backend: aiInfo.backend, mode: ai.mode, scale: ai.scale });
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
        if (!state.cancelRequested) setStatus(`${progressText()}...`);
      }
    });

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
  state.cancelRequested = true;
  state.ai.cancel();
  (await state.runner).cancel();
  setStatus('Cancelling: photos being adjusted will finish and save; AI stops after its current tile.');
}

/** Runs fn over items with at most `limit` calls in flight. */
async function forEachLimited(items, limit, fn) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(lanes);
}

// ---- Ratings ----

/** Adds Good and Bad buttons to a photo's row; one rating per result. */
function addRating(item, context) {
  const box = document.createElement('span');
  box.className = 'rate';
  const send = async (rating) => {
    box.replaceChildren('Sending...');
    const ok = await sendRating({ rating, device: isMobile ? 'mobile' : 'desktop', ...context });
    box.textContent = ok ? 'Thanks' : 'Not sent';
  };
  for (const [rating, label] of [['up', 'Good'], ['down', 'Bad']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button small';
    button.textContent = label;
    button.setAttribute('aria-label', `Rate the AI result of ${item.file.name} as ${label.toLowerCase()}`);
    button.addEventListener('click', () => send(rating), { once: true });
    box.append(button);
  }
  item.button.parentElement.append(box);
}

// ---- AI Enhance ----

function versionById(id) {
  return state.manifest.versions.find((v) => v.id === id) ?? chosenVersion(state.manifest);
}

function backendLabel(info) {
  if (info.backend === 'webgpu') return 'the GPU (WebGPU)';
  return info.threads > 1 ? `the CPU (WASM, ${info.threads} threads)` : 'the CPU (WASM, 1 thread)';
}

/** The chosen mode with its model version, output scale and strength. */
function aiSettings() {
  const mode = els.aiMode.value === 'denoise' ? `denoise-${els.aiLevel.value}` : els.aiMode.value;
  const preset = AI_MODES[mode];
  return {
    ...preset,
    mode,
    scale: preset.scale ?? Number(els.aiScale.value),
    strength: Number(els.aiStrength.value) / 100,
    version: versionById(els.aiVersion.value),
  };
}

async function loadAi(ai) {
  setStatus(`Loading AI model ${ai.version.id} for ${ai.label}...`);
  const info = await state.ai.load(ai.version, ai.variant);
  updateAiUi();
  return info;
}

function updateAiUi() {
  const on = els.aiOn.checked && Boolean(state.manifest);
  const busy = state.running || state.trying;
  els.aiOn.disabled = busy || !state.manifest;
  for (const control of [els.aiMode, els.aiLevel, els.aiScale, els.aiStrength, els.aiVersion]) control.disabled = !on || busy;
  els.aiLevelRow.hidden = els.aiMode.value !== 'denoise';
  els.aiScaleRow.hidden = els.aiMode.value !== 'upscale';
  els.aiTry.disabled = !on || busy || !state.selected;
  els.stage.classList.toggle('can-try', !els.aiTry.disabled);
  if (!on) return;

  const lightOption = els.aiLevel.querySelector('option[value="light"]');
  lightOption.disabled = !hasVariant(versionById(els.aiVersion.value), 'light');
  if (lightOption.disabled) els.aiLevel.value = 'strong';

  const ai = aiSettings();
  const notes = ['The large preview shows the sliders only. Click a spot in it to try AI there.'];
  const limitMp = MAX_OUTPUT_PIXELS / ai.scale ** 2 / 1e6;
  if (isMobile && limitMp < MOBILE_WARN_PIXELS / 1e6) {
    notes.push(`On this phone, photos above ${limitMp.toFixed(0)} MP are reduced first so results stay under ${MAX_OUTPUT_PIXELS / 1e6} MP.`);
  }
  const { info } = state.ai;
  if (info) notes.push(`Runs on ${backendLabel(info)}.`);
  if (info?.backend === 'wasm') notes.push(`Without WebGPU it is slower${info.threads > 1 ? '' : ', and single-threaded until the next page load'}.`);
  els.aiNote.textContent = notes.join(' ');
}

function durationText(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function drawTo(canvas, image, width, height) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, width, height);
}

/** Runs AI on a small area of the selected photo, at full resolution, and shows it next to the original. */
async function tryAi() {
  if (state.running || state.trying || !state.selected) return;
  const { file } = state.selected;
  const point = state.tryPoint;
  const ai = aiSettings();
  const params = { ...state.params };
  state.trying = true;
  updateQueueUi();
  let before;
  try {
    const info = await loadAi(ai);
    setStatus(`Trying ${ai.label} on ${file.name}...`);
    state.runner ??= createRunner();
    const runner = await state.runner;
    const { bitmap, width, height } = await runner.run({ file, params, options: { output: 'bitmap' } });
    const w = Math.min(TRY_SIZE, width);
    const h = Math.min(TRY_SIZE, height);
    const x = Math.round(Math.min(width - w, Math.max(0, point.x * width - w / 2)));
    const y = Math.round(Math.min(height - h, Math.max(0, point.y * height - h / 2)));
    before = await createImageBitmap(bitmap, x, y, w, h);
    bitmap.close();
    const result = await state.ai.enhance(await createImageBitmap(before), { ...ai, options: { type: 'image/png' } });
    const after = await createImageBitmap(result.blob);

    drawTo(els.tryBefore, before, after.width, after.height);
    drawTo(els.tryAfter, after, after.width, after.height);
    after.close();
    const size = inputSize(width, height, ai.scale, MAX_OUTPUT_PIXELS);
    const total = tileCount(size.width, size.height, info.tile) * result.tileMs;
    els.tryTitle.textContent = `${ai.label} on ${file.name}`;
    els.tryNote.textContent = `A ${w} x ${h} px area of the photo. The whole photo takes about ${durationText(total)} on this device.`;
    setStatus(`${ai.label}: the whole of ${file.name} takes about ${durationText(total)}.`);
    els.tryDialog.showModal();
  } catch (e) {
    setStatus(`AI preview failed: ${errorText(e)}`, true);
  } finally {
    before?.close();
    state.trying = false;
    updateQueueUi();
  }
}

async function initAi() {
  try {
    state.manifest = await loadManifest();
  } catch (e) {
    els.aiOn.disabled = true;
    els.aiNote.textContent = `AI Enhance is unavailable: ${errorText(e)}`;
    return;
  }
  const chosen = chosenVersion(state.manifest);
  els.aiVersion.replaceChildren(
    ...state.manifest.versions.map((v) => {
      const option = document.createElement('option');
      option.value = v.id;
      option.textContent = `${v.id}${v.id === state.manifest.current ? ' (latest)' : ''}, ${v.released}`;
      option.title = v.notes || '';
      return option;
    }),
  );
  els.aiVersion.value = chosen.id;
  updateAiUi();
  prefetchNewVersion(state.manifest);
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
for (const control of [els.aiOn, els.aiMode, els.aiLevel, els.aiScale]) control.addEventListener('change', updateAiUi);
els.aiTry.addEventListener('click', tryAi);
els.preview.addEventListener('click', (event) => {
  if (els.aiTry.disabled) return;
  const box = els.preview.getBoundingClientRect();
  state.tryPoint = { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  tryAi();
});
els.aiVersion.addEventListener('change', () => {
  saveVersionChoice(els.aiVersion.value, state.manifest);
  state.ai.info = null;
  updateAiUi();
});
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
if (isMobile) els.aiScale.value = '2';
updateOutputs();
updateFolderUi();
updateQueueUi();
initAi();
initFeedback().then((on) => {
  state.feedbackOn = on;
  els.feedbackNote.hidden = !on;
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => setStatus(`Offline support is off: ${errorText(e)}`, true));
}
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
