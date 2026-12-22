import { Renderer, DEFAULT_PARAMS } from './gl/renderer.js';

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 2048;
// iOS Safari refuses canvases above about 16.7 MP; used only as a retry when a full-size export fails.
const SAFE_CANVAS_AREA = 16_777_216;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

const $ = (id) => document.getElementById(id);
const els = {
  fileInput: $('file-input'),
  stage: $('stage'),
  dropHint: $('drop-hint'),
  preview: $('preview'),
  controls: $('controls'),
  compare: $('compare'),
  reset: $('reset'),
  format: $('format'),
  quality: $('quality'),
  download: $('download'),
  status: $('status'),
};
const sliders = Object.keys(DEFAULT_PARAMS).map((name) => $(name));

const state = {
  file: null,
  width: 0,
  height: 0,
  previewBitmap: null,
  renderer: null,
  params: { ...DEFAULT_PARAMS },
  bypass: false,
  frame: 0,
  exporting: false,
};

function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle('error', isError);
}

function errorText(e) {
  return e instanceof Error ? e.message : String(e);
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

function fitWithin(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

function getRenderer() {
  if (!state.renderer) state.renderer = new Renderer(els.preview);
  return state.renderer;
}

async function loadFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    setStatus(`${file.name} is not an image.`, true);
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    setStatus(`${file.name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, true);
    return;
  }

  setStatus(`Opening ${file.name}...`);
  let full;
  try {
    // Browsers apply the EXIF orientation by default.
    full = await createImageBitmap(file);
  } catch (e) {
    setStatus(`Could not decode ${file.name}: ${errorText(e)}. HEIC and RAW files are not supported.`, true);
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

    state.previewBitmap?.close();
    state.previewBitmap = preview;
    state.file = file;
    state.width = full.width;
    state.height = full.height;

    renderer.setImage(preview);
    els.preview.hidden = false;
    els.dropHint.hidden = true;
    for (const button of [els.compare, els.reset, els.download]) button.disabled = false;
    scheduleRender();
    setStatus(`${file.name}: ${full.width} x ${full.height} (${((full.width * full.height) / 1e6).toFixed(1)} MP)`);
  } catch (e) {
    setStatus(`Could not show ${file.name}: ${errorText(e)}`, true);
  } finally {
    full.close();
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Renders the full image in a separate canvas and encodes it; returns null when the browser cannot hold that size. */
async function renderFullSize(maxEdge, maxArea, type, quality) {
  let { width, height } = fitWithin(state.width, state.height, maxEdge, maxEdge);
  if (width * height > maxArea) {
    const k = Math.sqrt(maxArea / (width * height));
    width = Math.floor(width * k);
    height = Math.floor(height * k);
  }
  const resized = width !== state.width || height !== state.height;
  const bitmap = await createImageBitmap(state.file, resized ? { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' } : undefined);
  const canvas = document.createElement('canvas');
  let renderer;
  try {
    renderer = new Renderer(canvas, { preserveDrawingBuffer: true });
    renderer.setImage(bitmap);
    renderer.render(state.params);
    const blob = await canvasToBlob(canvas, type, quality);
    return blob ? { blob, width, height, resized } : null;
  } catch {
    return null;
  } finally {
    renderer?.dispose();
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

function outputName(originalName, type) {
  const base = originalName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 100) || 'photo';
  return `${base}-enhanced.${EXTENSIONS[type] ?? 'img'}`;
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function exportImage() {
  if (!state.file || state.exporting) return;
  state.exporting = true;
  els.download.disabled = true;
  const type = els.format.value;
  const quality = Number(els.quality.value);
  setStatus('Rendering full resolution...');

  try {
    const maxEdge = getRenderer().maxTextureSize;
    let result = await renderFullSize(maxEdge, Infinity, type, quality);
    if (!result) result = await renderFullSize(maxEdge, SAFE_CANVAS_AREA, type, quality);
    if (!result) throw new Error('the browser ran out of canvas memory');

    const notes = [];
    if (result.resized) notes.push(`downscaled to ${result.width} x ${result.height} to fit this device's limits`);
    if (result.blob.type !== type) notes.push(`this browser cannot encode ${EXTENSIONS[type].toUpperCase()}, saved as ${EXTENSIONS[result.blob.type]?.toUpperCase() ?? result.blob.type}`);

    saveBlob(result.blob, outputName(state.file.name, result.blob.type));
    const kb = result.blob.size / 1024;
    const size = kb < 1024 ? `${Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`;
    setStatus(`Saved ${size}${notes.length ? `; ${notes.join('; ')}` : ''}.`);
  } catch (e) {
    setStatus(`Export failed: ${errorText(e)}`, true);
  } finally {
    state.exporting = false;
    els.download.disabled = false;
  }
}

function setBypass(on) {
  if (state.bypass === on) return;
  state.bypass = on;
  scheduleRender();
}

// Sliders
els.controls.addEventListener('input', (event) => {
  if (event.target === els.quality) {
    updateOutputs();
    return;
  }
  readParams();
  updateOutputs();
  scheduleRender();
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

els.download.addEventListener('click', exportImage);

// File input and drag and drop
els.fileInput.addEventListener('change', () => {
  loadFile(els.fileInput.files?.[0]);
  els.fileInput.value = '';
});
els.stage.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.stage.classList.add('dragging');
});
els.stage.addEventListener('dragleave', () => els.stage.classList.remove('dragging'));
els.stage.addEventListener('drop', (event) => {
  event.preventDefault();
  els.stage.classList.remove('dragging');
  loadFile(event.dataTransfer?.files?.[0]);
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
    setStatus(`Could not restore graphics: ${errorText(e)}`, true);
  }
});

updateOutputs();
try {
  getRenderer();
} catch (e) {
  setStatus(errorText(e), true);
  els.fileInput.disabled = true;
}
