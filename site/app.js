import { Renderer, DEFAULT_PARAMS } from './gl/renderer.js';
import { decode, decodeError, fitWithin, isHeic } from './lib/process.js';
import { autoParams, withoutDetail } from './lib/auto.js';
import { captionLines } from './lib/caption.js';
import { readExif } from './lib/exif.js';
import { detailsLayout, hasWidths } from './lib/frame.js';
import { readPref, writePref } from './lib/prefs.js';
import { isSignedIn, loadSettings, saveSettings } from './lib/safe-place.js';
import { findStyle, loadStyles, MAX_STYLES, putStyle, sameParams, storeStyles } from './lib/styles.js';
import { dropThumbnails, lazyThumbnail } from './lib/thumbs.js';
import { inputSize, tileCount } from './lib/tile.js';
import { visibleArea } from './lib/view.js';
import { crashSuspect, describeStop, dropJob, endRecord, enhanceInSections, finishPhoto, loadJob, noteEngine, noteProgress, saveJob, startRecord } from './lib/resume.js';
import { createRunner } from './lib/runner.js';
import { isIOS, isMobile, savesOnTap } from './lib/device.js';
import { initFeedback, sendRating } from './lib/feedback.js';
import {
  AI_MODES,
  AiEnhancer,
  chosenVersion,
  hasVariant,
  loadManifest,
  MAX_OUTPUT_PIXELS,
  megapixels,
  prefetchNewVersion,
  saveVersionChoice,
} from './lib/ai.js';
import {
  canPickFolder,
  canShare,
  downloadFile,
  dropStoredResults,
  ensureWriteAccess,
  extensionFor,
  FolderTarget,
  loadOutputFolder,
  outputName,
  pickOutputFolder,
  restoreResults,
  SafePlaceTarget,
  shareFile,
  ZipTarget,
} from './lib/save.js';
import { openGallery } from './lib/gallery.js';
import { cleanDeletions, mergeSettings, readSettings, toFile } from './lib/sync.js';

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_PREVIEW_EDGE = 2048;
const TRY_SIZE = 256;
const ZIP_NAME = 'enhanced-photos';
const AUTHOR_KEY = 'author';
const AUTHOR_TIME_KEY = 'author-changed';
const DELETED_STYLES_KEY = 'styles-deleted';
const SAVE_MODE_KEY = 'save-mode';
const OVERWRITE_KEY = 'overwrite';
const FRAME_KEY = 'frame';
/** Frame texts that can come from the photo itself. */
const PHOTO_TEXTS = ['author', 'camera', 'lens', 'settings', 'date'];
/** The ones a frame for camera details turns on by itself. */
const CAMERA_TEXTS = ['camera', 'lens', 'settings', 'date'];
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
const PAN_STEP = 80;
const AI_ABOUT = {
  off: 'Pick a mode to clean up photos with AI. Slower than the sliders.',
  finer: 'Brings out detail. Same size.',
  denoise: 'Removes noise and grain. Same size.',
  upscale: 'Makes the photo larger and sharper.',
};
/** Sliders that do the same job as an AI mode. */
const AI_OVERLAPS = {
  finer: { slider: 'sharpen', text: 'Finer already sharpens, and the Sharpen slider is on too.', fix: 'Set Sharpen to 0' },
  denoise: { slider: 'denoise', text: 'The Denoise slider is on too, and blurs before the AI runs.', fix: 'Set Denoise to 0' },
};
const STATUS_LABELS = {
  queued: 'Queued',
  working: 'Working',
  enhancing: 'AI',
  saving: 'Saving',
  ready: 'Ready',
  saved: 'Saved',
  changed: 'Changed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const $ = (id) => document.getElementById(id);
const els = {
  addPhotos: $('add-photos'),
  addFolder: $('add-folder'),
  fileInput: $('file-input'),
  folderInput: $('folder-input'),
  stage: $('stage'),
  dropHint: $('drop-hint'),
  preview: $('preview'),
  zoom: $('zoom'),
  queue: $('queue'),
  count: $('count'),
  clear: $('clear'),
  controls: $('controls'),
  compare: $('compare'),
  reset: $('reset'),
  format: $('format'),
  quality: $('quality'),
  aiChoices: [...document.querySelectorAll('input[name="ai-choice"]')],
  aiAbout: $('ai-about'),
  aiOptions: $('ai-options'),
  aiOverlap: $('ai-overlap'),
  aiOverlapText: $('ai-overlap-text'),
  aiOverlapFix: $('ai-overlap-fix'),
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
  overwriteRow: $('overwrite-row'),
  overwrite: $('overwrite'),
  openGallery: $('open-gallery'),
  sync: $('sync'),
  signinDialog: $('signin-dialog'),
  progress: $('progress'),
  process: $('process'),
  cancel: $('cancel'),
  actionBar: $('action-bar'),
  status: $('status'),
  resume: $('resume'),
  resumeRun: $('resume-run'),
  discardRun: $('discard-run'),
  results: $('results'),
  saveResult: $('save-result'),
  downloadResult: $('download-result'),
  discardResult: $('discard-result'),
  retryUpload: $('retry-upload'),
  showFailed: $('show-failed'),
  undoClear: $('undo-clear'),
  scopeNote: $('scope-note'),
  auto: $('auto'),
  styleList: $('style-list'),
  saveStyle: $('save-style'),
  deleteStyle: $('delete-style'),
  styleDialog: $('style-dialog'),
  styleForm: $('style-form'),
  styleName: $('style-name'),
  styleHint: $('style-hint'),
  styleCancel: $('style-cancel'),
  frame: $('frame'),
  frameWidth: $('frame-width'),
  frameText: $('frame-text'),
  textTitle: $('text-title'),
  textLocation: $('text-location'),
  textNote: $('text-note'),
  panel: $('panel'),
  tabs: $('tabs'),
};
const sliders = Object.keys(DEFAULT_PARAMS).map((name) => $(name));

const state = {
  /** @type {{ file: File, status: string, button: HTMLButtonElement, stateEl: HTMLElement }[]} */
  items: [],
  /** What Clear removed, until photos are added again. */
  cleared: null,
  selected: null,
  previewBitmap: null,
  previewToken: 0,
  /** The graphics were reset during a run; the preview is read again when it ends. */
  previewLost: false,
  renderer: null,
  params: { ...DEFAULT_PARAMS },
  /** Auto: every photo gets its own values, and the sliders show the selected photo's. */
  auto: false,
  styles: loadStyles(DEFAULT_PARAMS),
  /** The style applied last, offered again when saving. */
  lastStyle: '',
  bypass: false,
  frame: 0,
  running: false,
  trying: false,
  tryPoint: { x: 0.5, y: 0.5 },
  /** At 100%: the full-size image and the visible part of it. Null when the photo is fitted. */
  zoom: null,
  cancelRequested: false,
  /**
   * Finished files waiting for a tap (Safari, or a failed upload): { files, next, unsaved, restored, uploads }.
   * uploads are the Safe Place targets that can try again. Kept until the next run.
   */
  results: null,
  /** An AI run cut off by a page reload: { settings, photos }. */
  job: null,
  wakeLock: null,
  runner: null,
  outputDir: null,
  ai: new AiEnhancer(),
  manifest: null,
  feedbackOn: false,
};

function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle('error', isError);
  els.actionBar.classList.remove('quiet');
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

/** Call after the sliders changed. @param {boolean} [dragging] see refreshSaved */
function slidersChanged(dragging = false) {
  readParams();
  updateOutputs();
  updateOverlap();
  updateStyles();
  scheduleRender();
  refreshSaved(dragging);
}

function showParams(params) {
  for (const slider of sliders) slider.value = String(params[slider.id]);
  slidersChanged();
}

// ---- Auto, saved styles and frame ----

function aiOn() {
  return aiChoice() !== 'off' && Boolean(state.manifest);
}

/** What a run applies: the slider values, or the order to measure each photo. */
function jobParams() {
  return state.auto ? { auto: aiOn() ? 'tone' : 'all' } : { ...state.params };
}

/** Shows the selected photo's Auto values once it is measured. */
function showAuto() {
  const values = state.auto && state.selected?.auto;
  if (values) showParams(aiOn() ? withoutDetail(values) : values);
}

function startAuto() {
  state.auto = true;
  state.lastStyle = '';
  showAuto();
  updateStyles();
  refreshSaved();
}

/** Moving a slider keeps the values on screen, for all photos. */
function leaveAuto() {
  if (!state.auto) return;
  state.auto = false;
  if (state.items.length > 1 && !state.running) setStatus(`Auto is off: these values now apply to all ${state.items.length} photos.`);
}

function updateStyles() {
  els.auto.setAttribute('aria-pressed', String(state.auto));
  let active = null;
  state.styles.forEach((style, index) => {
    const on = !state.auto && sameParams(style.params, state.params);
    if (on) active ??= style;
    els.styleList.children[index].setAttribute('aria-pressed', String(on));
  });
  els.saveStyle.disabled = sameParams(DEFAULT_PARAMS, state.params);
  els.deleteStyle.hidden = !active;
  els.deleteStyle.textContent = active ? `Delete style "${active.name}"` : '';
  els.deleteStyle.dataset.name = active?.name ?? '';
  updateScopeNote();
}

function listStyles() {
  els.styleList.replaceChildren(
    ...state.styles.map((style) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = style.name;
      chip.addEventListener('click', () => {
        state.auto = false;
        state.lastStyle = style.name;
        showParams(style.params);
      });
      return chip;
    }),
  );
  updateStyles();
}

/** Reads the stored list again first, as another tab may have changed it. */
function changeStyles(change) {
  try {
    const styles = change(loadStyles(DEFAULT_PARAMS));
    storeStyles(styles);
    state.styles = styles;
  } catch (e) {
    setStatus(`Cannot save styles in this browser: ${errorText(e)}`, true);
    return false;
  }
  listStyles();
  return true;
}

function updateStyleHint() {
  const old = findStyle(state.styles, els.styleName.value);
  els.styleHint.textContent = old ? `Replaces your style "${old.name}".` : 'Keeps the five slider values shown now.';
}

function openStyleDialog() {
  els.styleName.value = state.lastStyle;
  updateStyleHint();
  els.styleDialog.showModal();
  els.styleName.select();
}

function saveStyle(event) {
  const name = els.styleName.value.trim();
  if (!name) {
    event.preventDefault();
    els.styleHint.textContent = 'Type a name first.';
    return;
  }
  if (state.styles.length >= MAX_STYLES && !findStyle(state.styles, name)) {
    event.preventDefault();
    els.styleHint.textContent = `You have ${MAX_STYLES} styles, the most that fit. Delete one first.`;
    return;
  }
  if (!changeStyles((styles) => putStyle(styles, name, state.params))) return;
  state.lastStyle = name;
  setStatus(`Saved style "${name}".`);
}

function deletedStyles() {
  try {
    return cleanDeletions(JSON.parse(readPref(DELETED_STYLES_KEY)));
  } catch {
    return [];
  }
}

function deleteStyle() {
  const { name } = els.deleteStyle.dataset;
  if (!window.confirm(`Delete the style "${name}"?`)) return;
  if (!changeStyles((styles) => styles.filter((style) => style !== findStyle(styles, name)))) return;
  writePref(DELETED_STYLES_KEY, JSON.stringify([...deletedStyles(), { name, at: Date.now() }]));
  state.lastStyle = '';
  setStatus(`Deleted style "${name}".`);
  els.auto.focus();
}

/** The chosen frame and what to write on it, or null. The same for all photos; see frameFor. */
function frameSettings() {
  if (els.frame.value === 'none') return null;
  const text = { location: els.textLocation.value };
  for (const key of PHOTO_TEXTS) text[key] = $(`show-${key}`).checked ? $(`text-${key}`).value : null;
  return { kind: els.frame.value, width: els.frameWidth.value, text };
}

/** The frame for one photo, with its title and camera details filled in. */
function frameFor(frame, title, exif) {
  return frame && { kind: frame.kind, width: frame.width, lines: captionLines(frame.text, title, exif ?? {}, detailsLayout(frame.kind)) };
}

function selectedFrame() {
  return frameFor(frameSettings(), state.selected?.title ?? '', state.selected?.exif);
}

/** Ticks the camera details for a frame made for them, and takes back what it ticked for any other frame. */
function tickDetails() {
  const boxes = CAMERA_TEXTS.map((key) => $(`show-${key}`));
  if (detailsLayout(els.frame.value)) {
    if (boxes.some((box) => box.checked)) return;
    for (const box of boxes) box.checked = true;
    state.detailsTicked = true;
  } else if (state.detailsTicked) {
    for (const box of boxes) box.checked = false;
    state.detailsTicked = false;
  }
}

/** Keeps the frame for the next visit, without typed texts: those belong to the photos of this one. */
function rememberFrame() {
  const shown = PHOTO_TEXTS.filter((key) => $(`show-${key}`).checked);
  writePref(FRAME_KEY, JSON.stringify({ kind: els.frame.value, width: els.frameWidth.value, shown, ticked: Boolean(state.detailsTicked) }));
}

function restoreFrame() {
  let saved;
  try {
    saved = JSON.parse(readPref(FRAME_KEY));
  } catch {
    return; // damaged
  }
  const has = (select, value) => [...select.options].some((option) => option.value === value);
  if (!saved || !has(els.frame, saved.kind)) return;
  els.frame.value = saved.kind;
  if (has(els.frameWidth, saved.width)) els.frameWidth.value = saved.width;
  for (const key of PHOTO_TEXTS) $(`show-${key}`).checked = Boolean(saved.shown?.includes?.(key));
  state.detailsTicked = saved.ticked === true;
}

/** Says why a frame for camera details shows none. */
function updateFrameNote() {
  $('frame-note').hidden = !detailsLayout(els.frame.value) || !state.selected?.exif || selectedFrame().lines.length > 0;
}

function updateFrame() {
  const on = els.frame.value !== 'none';
  updateFrameNote();
  els.frameWidth.hidden = !hasWidths(els.frame.value);
  els.frameText.hidden = !on;
  if (state.renderer?.source && !state.zoom) {
    state.renderer.setFrame(selectedFrame());
    scheduleRender();
  }
}

/** Shows the selected photo's title, and what the empty fields take from the photo. */
function updateFrameTexts() {
  const { selected } = state;
  updateFrameNote();
  els.textTitle.disabled = !selected;
  els.textTitle.value = selected?.title ?? '';
  for (const key of PHOTO_TEXTS) $(`text-${key}`).placeholder = selected?.exif ? (selected.exif[key] ?? 'Not in this photo') : '';
  els.textNote.textContent =
    `${state.items.length > 1 ? 'The title is for the selected photo; the rest is for all photos. ' : ''}` +
    'Ticked fields left empty use what each photo says about itself.';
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
  item.reasonEl.hidden = status !== 'failed';
  item.reasonEl.textContent = status === 'failed' ? detail : '';
}

/** Everything that affects a photo's saved file, to tell when it is out of date. */
function settingsKey(item) {
  let ai = null;
  if (aiChoice() !== 'off' && state.manifest) {
    const { mode, scale, strength, version } = aiSettings();
    ai = { mode, scale, strength, version: version.id };
  }
  const frame = frameSettings();
  return JSON.stringify({ params: jobParams(), frame: frame && { ...frame, title: item.title }, type: els.format.value, quality: els.quality.value, ai });
}

/**
 * Switches photos between Saved and Changed as the settings move away from, or back to, what was saved.
 * @param {boolean} [dragging] keeps a hidden button area hidden, so it does not cover the slider in use
 */
function refreshSaved(dragging = false) {
  if (state.running) return;
  for (const item of state.items) {
    if (item.status !== 'saved' && item.status !== 'changed') continue;
    if (item.savedKey === settingsKey(item)) setItemStatus(item, 'saved', item.savedName);
    else setItemStatus(item, 'changed', 'settings changed since it was saved');
  }
  updateProcessButton(dragging);
}

/** Photos without a finished result for the current settings: what Process runs. */
function unfinishedItems() {
  return state.items.filter((item) => !((item.status === 'saved' || item.status === 'ready') && item.savedKey === settingsKey(item)));
}

function updateProcessButton(dragging = false) {
  if (state.running) return;
  const n = state.items.length;
  const todo = unfinishedItems();
  const allNew = todo.length < n && todo.every((item) => item.status === 'queued');
  els.process.textContent = !n ? 'Process photos' : todo.length ? `Process ${plural(todo.length, allNew ? 'new photo' : 'photo')}` : 'Process again';
  els.process.classList.toggle('primary', !state.results?.unsaved && (n === 0 || todo.length > 0));
  if (!dragging) els.actionBar.classList.toggle('idle', n > 0 && !todo.length);
}

function showSection(name) {
  els.panel.dataset.tab = name;
  for (const tab of els.tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.show === name));
}

function updateQueueUi() {
  const n = state.items.length;
  els.count.textContent = String(n);
  updateProcessButton();
  const busy = state.running || state.trying;
  for (const item of state.items) item.removeButton.disabled = busy;
  els.process.disabled = busy || n === 0;
  els.openGallery.disabled = busy;
  els.sync.disabled = busy;
  els.retryUpload.disabled = busy;
  els.clear.disabled = busy || n === 0;
  els.addPhotos.disabled = busy || !state.renderer;
  els.addFolder.disabled = busy || !state.renderer;
  document.body.classList.toggle('has-photos', n > 0);
  updateScopeNote();
  updateFrameTexts();
  updateAiUi();
}

function updateScopeNote() {
  const n = state.items.length;
  els.scopeNote.hidden = n < 2;
  els.scopeNote.textContent = state.auto ? `Auto gives each of the ${n} photos its own values.` : `These settings apply to all ${n} photos.`;
}

function addFiles(fileList) {
  if (state.running || state.trying) {
    setStatus('Wait for the current run to finish, then add photos.', true);
    return;
  }
  const wasEmpty = state.items.length === 0;
  const known = new Set(state.items.map((item) => fileKey(item.file)));
  let added = 0;
  let notImages = 0;
  let tooLarge = 0;
  let overLimit = 0;

  for (const file of fileList) {
    if (!file.type.startsWith('image/') && !isHeic(file)) {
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
    name.textContent = file.name;
    const thumb = document.createElement('canvas');
    const stateEl = document.createElement('span');
    stateEl.className = 'state';
    button.append(thumb, name, stateEl);
    const reasonEl = document.createElement('p');
    reasonEl.className = 'reason';
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'remove';
    removeButton.title = 'Remove from the list';
    removeButton.setAttribute('aria-label', `Remove ${file.name} from the list`);
    li.append(button, removeButton, reasonEl);
    els.queue.append(li);
    lazyThumbnail(thumb, file);

    const item = { file, status: 'queued', button, stateEl, reasonEl, removeButton, thumb, savedKey: '', savedName: '', auto: null, title: '', exif: null };
    button.addEventListener('click', () => selectItem(item));
    removeButton.addEventListener('click', () => removeItem(item));
    setItemStatus(item, 'queued');
    state.items.push(item);
    added++;
  }

  if (added) forgetCleared();
  els.showFailed.hidden = true;
  updateQueueUi();
  if (wasEmpty && added) showSection('adjust');
  if (!state.selected && state.items.length) selectItem(state.items[0], { quiet: true });

  const skipped = [];
  if (notImages) skipped.push(`${plural(notImages, 'file')} not an image`);
  if (tooLarge) skipped.push(`${plural(tooLarge, 'file')} over ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  if (overLimit) skipped.push(`${overLimit} over the ${MAX_FILES}-photo limit`);
  const message = `Added ${plural(added, 'photo')}${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}.`;
  setStatus(message, added === 0 && skipped.length > 0);
}

/** Takes one photo off the list. A finished result that is not saved yet stays available. */
function removeItem(item) {
  if (state.running || state.trying) return;
  if (state.items.length === 1) {
    clearItems(); // which offers Undo
    return;
  }
  const index = state.items.indexOf(item);
  state.items.splice(index, 1);
  item.button.parentElement.remove();
  dropThumbnails([item.thumb]);
  const neighbor = state.items[Math.min(index, state.items.length - 1)];
  if (state.selected === item) selectItem(neighbor, { quiet: true });
  els.showFailed.hidden = true;
  updateQueueUi();
  neighbor.removeButton.focus();
  setStatus(`Removed ${item.file.name}.`);
}

function forgetCleared() {
  if (state.cleared) dropThumbnails(state.cleared.items.map((item) => item.thumb));
  state.cleared = null;
  els.undoClear.hidden = true;
}

function clearItems() {
  if (state.running || state.trying) return;
  state.cleared = { items: state.items, selected: state.selected };
  state.items = [];
  state.selected = null;
  state.previewToken++;
  endZoom();
  els.zoom.hidden = els.compare.hidden = true;
  state.previewBitmap?.close();
  state.previewBitmap = null;
  els.queue.replaceChildren();
  els.preview.hidden = true;
  els.dropHint.hidden = false;
  els.compare.disabled = true;
  els.reset.disabled = true;
  els.progress.hidden = true;
  els.showFailed.hidden = true;
  updateQueueUi();
  showSection('photos');
  setStatus(`Cleared ${plural(state.cleared.items.length, 'photo')}.`);
  els.undoClear.hidden = false;
  els.undoClear.focus();
}

function undoClear() {
  if (!state.cleared) return;
  const { items, selected } = state.cleared;
  state.cleared = null;
  forgetCleared();
  state.items = items;
  els.queue.append(...items.map((item) => item.button.parentElement));
  refreshSaved();
  updateQueueUi();
  if (selected) selectItem(selected, { quiet: true });
  setStatus(`Restored ${plural(items.length, 'photo')}.`);
  els.clear.focus();
}

/** @param {{ quiet?: boolean }} [opts] quiet keeps the current status message */
function selectItem(item, { quiet = false } = {}) {
  if (state.selected) state.selected.button.removeAttribute('aria-current');
  state.selected = item;
  state.tryPoint = { x: 0.5, y: 0.5 };
  item.button.setAttribute('aria-current', 'true');
  updateFrameTexts();
  showPreview(item, quiet);
}

async function showPreview(item, quiet) {
  const { file } = item;
  const token = ++state.previewToken;
  let full;
  try {
    item.exif ??= await readExif(file);
    if (token === state.previewToken) updateFrameTexts();
    full = await createImageBitmap(file);
  } catch (e) {
    if (token !== state.previewToken) return;
    endZoom();
    els.preview.hidden = true;
    els.zoom.hidden = els.compare.hidden = true;
    setStatus(`Cannot preview ${file.name}: ${decodeError(file, e).message}`, true);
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

    endZoom();
    state.previewBitmap?.close();
    state.previewBitmap = preview;
    renderer.setImage(preview);
    renderer.setFrame(selectedFrame());
    item.auto ??= autoParams(full, () => document.createElement('canvas'));
    showAuto();
    els.preview.setAttribute('aria-label', `Preview of ${file.name}`);
    els.zoom.hidden = els.compare.hidden = false;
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

// ---- Zoom ----

/** Leaves 100% view without redrawing; the caller shows something else next. */
function endZoom() {
  state.zoom?.image.close();
  state.zoom = null;
  els.preview.style.width = '';
  els.preview.removeAttribute('tabindex');
  els.stage.classList.remove('zoomed', 'panning');
  labelZoom('Zoom to 100%', '100%');
  els.zoom.setAttribute('aria-pressed', 'false');
}

function zoomOut() {
  if (!state.zoom) return;
  endZoom();
  state.renderer.setImage(state.previewBitmap);
  state.renderer.setFrame(selectedFrame());
  scheduleRender();
}

/** Centers the 100% view on a point in image pixels. */
function showArea(centerX, centerY) {
  const { zoom } = state;
  const dpr = window.devicePixelRatio || 1;
  const style = getComputedStyle(els.stage);
  const width = (els.stage.clientWidth - parseFloat(style.paddingLeft) * 2) * dpr;
  const height = (els.stage.clientHeight - parseFloat(style.paddingTop) * 2) * dpr;
  zoom.area = visibleArea(centerX, centerY, width, height, zoom.image.width, zoom.image.height);
  state.renderer.setView(zoom.area);
  els.preview.style.width = `${zoom.area.w / dpr}px`;
  scheduleRender();
}

/** Shows the photo at 100% from the same full-size image and shader as export. @param {{ x: number, y: number }} point 0..1 */
async function zoomIn(point) {
  if (!state.selected || state.zoom) return;
  const { file } = state.selected;
  const token = state.previewToken;
  try {
    const { image } = await decode(file, state.renderer.maxTextureSize, Infinity);
    if (token !== state.previewToken || state.zoom) {
      image.close();
      return;
    }
    state.zoom = { image, area: null };
    state.renderer.setFrame(null);
    state.renderer.setImage(image);
    showArea(point.x * image.width, point.y * image.height);
    if (state.renderer.gl.getError()) {
      zoomOut();
      throw new Error('not enough graphics memory');
    }
    els.preview.tabIndex = 0;
    els.stage.classList.add('zoomed');
    labelZoom('Fit to screen', 'Fit');
    els.zoom.setAttribute('aria-pressed', 'true');
  } catch (e) {
    setStatus(`Cannot zoom ${file.name}: ${errorText(e)}`, true);
  }
}

function panBy(dx, dy) {
  const { x, y, w, h } = state.zoom.area;
  showArea(x + w / 2 + dx, y + h / 2 + dy);
}

function labelZoom(long, short) {
  els.zoom.setAttribute('aria-label', long);
  els.zoom.querySelector('.long').textContent = long;
  els.zoom.querySelector('.short').textContent = short;
}

/** Where on the whole photo a pointer event landed, 0..1. */
function photoPoint(event) {
  const box = els.preview.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  if (!state.zoom) {
    // Clicks on the frame count as the nearest edge of the photo.
    const { place, view } = state.renderer;
    const inside = (v) => Math.min(1, Math.max(0, v));
    return { x: inside((x * place.width - place.x) / view.w), y: inside((y * place.height - place.y) / view.h) };
  }
  const { image, area } = state.zoom;
  return { x: (area.x + x * area.w) / image.width, y: (area.y + y * area.h) / image.height };
}

// ---- Output folder ----

function updateFolderUi() {
  const useFolder = els.saveMode.value === 'folder';
  els.folderRow.hidden = !useFolder;
  els.overwriteRow.hidden = els.saveMode.value !== 'safeplace';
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
  if (els.saveMode.value === 'safeplace') return (await connectSafePlace()) ? new SafePlaceTarget(ZIP_NAME, els.overwrite.checked) : null;
  if (els.saveMode.value !== 'folder') return new ZipTarget(ZIP_NAME);
  if (!state.outputDir && !(await chooseFolder())) return null;
  if (!(await ensureWriteAccess(state.outputDir))) {
    setStatus('No permission to save in that folder. Choose it again or save to Downloads.', true);
    return null;
  }
  return new FolderTarget(state.outputDir);
}

// ---- Safe Place ----

/** True when signed in. Otherwise says what to do. */
async function connectSafePlace() {
  setStatus('Connecting to Safe Place...');
  try {
    if (await isSignedIn()) return true;
    setStatus('Sign in to Safe Place first.', true);
    els.signinDialog.showModal();
  } catch (e) {
    setStatus(`Cannot reach Safe Place: ${errorText(e)}.`, true);
  }
  return false;
}

/** Runs an action that needs Safe Place, with the other actions off meanwhile. */
async function withSafePlace(action) {
  if (state.running || state.trying) return;
  state.trying = true;
  updateQueueUi();
  try {
    if (await connectSafePlace()) await action();
  } catch (e) {
    setStatus(`Safe Place: ${errorText(e)}.`, true);
    if (e?.signedOut) els.signinDialog.showModal();
  } finally {
    state.trying = false;
    updateQueueUi();
  }
}

async function showGallery() {
  setStatus('');
  await openGallery();
}

/** Merges the styles and author name of this device with those in Safe Place, and stores the result in both. */
async function syncSettings() {
  setStatus('Syncing...');
  const file = await loadSettings();
  const remote = readSettings(file, DEFAULT_PARAMS);
  const local = {
    styles: loadStyles(DEFAULT_PARAMS),
    deleted: deletedStyles(),
    author: { value: readPref(AUTHOR_KEY) ?? '', at: Number(readPref(AUTHOR_TIME_KEY)) || 0 },
  };
  const merged = mergeSettings(local, remote);
  if (!file || JSON.stringify(merged) !== JSON.stringify(remote)) await saveSettings(toFile(merged));
  if (!changeStyles(() => merged.styles.slice(0, MAX_STYLES))) return;
  writePref(DELETED_STYLES_KEY, JSON.stringify(merged.deleted));
  writePref(AUTHOR_KEY, merged.author.value);
  writePref(AUTHOR_TIME_KEY, String(merged.author.at));
  if ($('text-author').value !== merged.author.value) {
    $('text-author').value = merged.author.value;
    updateFrame();
  }
  const extra = merged.styles.length - MAX_STYLES;
  setStatus(`Synced ${plural(merged.styles.length, 'style')}${merged.author.value ? ' and the author name' : ''}.${extra > 0 ? ` This device shows the first ${MAX_STYLES}.` : ''}`);
}

/** Uploads photos that could not be uploaded during the run. */
async function retryUpload() {
  const { results } = state;
  setStatus('Uploading...');
  let count = 0;
  try {
    for (const target of results.uploads) {
      await target.retry((from, to) => {
        count++;
        const item = state.items.find((i) => i.status === 'ready' && i.savedName === from);
        if (!item) return;
        item.savedName = to;
        setItemStatus(item, 'saved', to);
      });
    }
  } finally {
    refreshSaved();
  }
  results.uploads = results.uploads.filter((target) => target.waiting);
  if (results.uploads.length) {
    updateResults();
    setStatus(`Uploaded ${plural(count, 'photo')}. The rest is too large for Safe Place: save it here.`, true);
    return;
  }
  const others = results.files.slice(results.next).filter((file) => !file.uploadable);
  setResults(others);
  if (!others.length) await dropStoredResults();
  setStatus(`Saved ${plural(count, 'photo')} to Safe Place.`);
}

// ---- Saving on tap (Safari, or after a failed upload) ----

/** @param {boolean} [restored] true for files kept from before a page reload @param {SafePlaceTarget[]} [uploads] */
function setResults(files, restored = false, uploads = []) {
  state.results = files?.length ? { files, next: 0, unsaved: true, restored, uploads } : null;
  els.actionBar.classList.remove('saved');
  updateResults();
}

function updateResults() {
  const { results } = state;
  els.results.hidden = !results;
  updateProcessButton();
  if (!results) return;
  const file = results.files[results.next];
  const what = file.name.endsWith('.zip') ? 'ZIP' : 'photo';
  const part = results.files.length > 1 ? ` ${results.next + 1} of ${results.files.length}` : '';
  els.saveResult.textContent = `Save ${what}${part}${results.unsaved ? (results.restored ? ' from last time' : '') : ' again'}`;
  els.saveResult.classList.toggle('primary', results.unsaved);
  els.results.classList.toggle('done', !results.unsaved);
  results.share = canShare(file);
  els.downloadResult.hidden = !results.share;
  els.discardResult.hidden = !results.restored;
  els.retryUpload.hidden = !results.unsaved || !results.uploads.length;
}

/** Moves on to the next part, or marks the photos saved after the last one. */
function resultSaved() {
  const { results } = state;
  if (!results) return;
  results.next = (results.next + 1) % results.files.length;
  if (results.next === 0) {
    results.unsaved = false;
    for (const item of state.items) if (item.status === 'ready') setItemStatus(item, 'saved', item.savedName);
    refreshSaved();
  }
  updateResults();
}

function downloadResult() {
  const file = state.results.files[state.results.next];
  downloadFile(file);
  setStatus(`Downloading ${file.name}.${savesOnTap ? ' If Safari shows an error, tap save again: the photo is still here.' : ''}`);
  resultSaved();
}

/** Must call shareFile() straight from the tap. */
async function saveResult() {
  const { results } = state;
  if (!results.share) {
    downloadResult();
    return;
  }
  const file = results.files[results.next];
  try {
    await shareFile(file);
    if (state.results !== results) return;
    setStatus(`Shared ${file.name}.`);
    resultSaved();
    // Only here: a plain download gives no sign that it worked, so its stored copy stays until the next run.
    if (!results.unsaved) {
      dropStoredResults();
      els.actionBar.classList.add('saved', 'quiet'); // phones hide the bar until there is something to do or read
    }
  } catch (e) {
    if (e?.name !== 'AbortError') setStatus(`Could not open the share menu (${errorText(e)}). Use Download instead.`, true);
  }
}

function discardResult() {
  dropStoredResults();
  setResults(null);
  setStatus('Discarded.');
}

// ---- Continuing an interrupted run (iPhone and iPad) ----

function setJob(job) {
  state.job = job;
  els.resume.hidden = !job;
  if (job) els.resumeRun.textContent = job.photos.length > 1 ? `Continue with ${job.photos.length} photos` : 'Continue';
}

async function offerResume() {
  if (!isIOS) return;
  const suspect = crashSuspect();
  if (suspect === 'gpu') state.ai.giveUpGpu('the page crashed during the last run');
  else if (suspect === 'threads') state.ai.maxThreads = 1;
  const job = await loadJob();
  if (!job || state.running || state.items.length) return;
  const stop = describeStop();
  setJob(job);
  setStatus(`The last AI run ${stop || 'was cut off'}. The finished part is still here.`);
}

/** Puts the interrupted run's photos and settings back, then carries on. */
async function resumeRun() {
  const { job } = state;
  const { params, format, quality, frame, titles, ai } = job.settings;
  if (!state.manifest) {
    setStatus('The AI model list is still loading. Try again in a moment.', true);
    return;
  }
  if (state.items.length) clearItems();
  forgetCleared();
  state.auto = Boolean(params.auto);
  if (!state.auto) showParams(params);
  els.frame.value = frame?.kind ?? 'none';
  if (frame) els.frameWidth.value = frame.width;
  els.textLocation.value = frame?.text?.location ?? '';
  for (const key of PHOTO_TEXTS) {
    const text = frame?.text?.[key] ?? null;
    $(`show-${key}`).checked = text !== null;
    if (text !== null) $(`text-${key}`).value = text;
  }
  updateFrame();
  els.format.value = format;
  els.quality.value = quality;
  const [choice, level] = ai.mode.split('-');
  els.aiChoices.find((radio) => radio.value === choice).checked = true;
  if (level) els.aiLevel.value = level;
  if (choice === 'upscale') els.aiScale.value = String(ai.scale);
  els.aiStrength.value = String(Math.round(ai.strength * 100));
  els.aiVersion.value = versionById(ai.versionId).id;
  updateOutputs();
  updateStyles();
  addFiles(job.photos.map(({ file }) => file));
  for (const item of state.items) {
    item.jobIndex = job.photos.find(({ file }) => file === item.file).index;
    item.title = titles?.[item.jobIndex] ?? '';
  }
  updateFrameTexts();
  setJob(null);
  await processAll({ resume: true });
}

async function discardRun() {
  setJob(null);
  await dropJob();
  setStatus('Discarded.');
}

/** Phones lock while AI runs for minutes, and Safari may then drop the page. */
async function keepAwake() {
  if (state.wakeLock || !navigator.wakeLock || document.hidden) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    state.wakeLock = lock;
    lock.addEventListener('release', () => {
      if (state.wakeLock === lock) state.wakeLock = null;
    });
    if (!state.running) lock.release();
  } catch {
    // Refused, for example in low power mode: the run still works.
  }
}

// ---- Batch processing ----

function setRunning(running) {
  state.running = running;
  els.cancel.hidden = !running;
  els.cancel.disabled = false;
  els.saveMode.disabled = running;
  els.overwrite.disabled = running;
  els.chooseFolder.disabled = running;
  els.format.disabled = running;
  els.quality.disabled = running;
  updateQueueUi();
}

/** @param {{ resume?: boolean }} [opts] resume carries on an interrupted run instead of starting over */
async function processAll({ resume = false } = {}) {
  if (state.running || state.trying || !state.items.length) return;
  const todo = unfinishedItems();
  const items = todo.length ? todo : [...state.items];
  const redoesUnsaved = Boolean(state.results?.unsaved) && items.some((item) => item.status === 'ready');
  if (!resume && (redoesUnsaved || state.job) && !window.confirm('The last result is not saved yet. Process again and discard it?')) return;
  /** Finished files the user has yet to save, offered again next to the new ones. */
  const kept = !resume && !redoesUnsaved && !state.job && state.results?.unsaved ? state.results.files.slice(state.results.next) : [];
  const keptUploads = kept.length ? state.results.uploads : [];
  let target;
  els.process.disabled = true; // connecting to Safe Place takes a moment
  try {
    target = await openTarget();
  } catch (e) {
    setStatus(`Cannot save: ${errorText(e)}`, true);
    return;
  } finally {
    updateQueueUi();
  }
  if (!target) return;

  const params = jobParams();
  const options = { type: els.format.value, quality: Number(els.quality.value) };
  const frame = frameSettings();
  // As they are now: titles can be edited while the run goes on.
  const titles = new Map(items.map((item) => [item, item.title]));
  const savedKeys = new Map(items.map((item) => [item, settingsKey(item)]));
  const useAi = aiChoice() !== 'off' && Boolean(state.manifest);
  const ai = useAi ? aiSettings() : null;
  const notes = new Set();
  let done = 0;
  let saved = 0;
  let failed = 0;
  let cancelled = 0;

  els.showFailed.hidden = true;
  setResults(null);
  setJob(null);
  if (isMobile) zoomOut(); // frees the full-size photo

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
  const inSections = useAi && isIOS;
  keepAwake();

  try {
    state.runner ??= createRunner();
    const runner = await state.runner;
    let how = '';
    let aiInfo = null;
    if (useAi) {
      aiInfo = await loadAi(ai);
      how = ` with ${ai.label} on ${backendLabel(aiInfo)}`;
    }
    let before = 0;
    if (resume) {
      before = (await target.addStored?.()) ?? 0;
    } else {
      if (kept.length) await target.keepStored?.();
      else await dropStoredResults();
      if (isIOS) await dropJob();
      if (inSections) {
        items.forEach((item, index) => {
          item.jobIndex = index;
        });
        setStatus('Preparing...');
        const settings = { params, format: options.type, quality: els.quality.value, frame, titles: items.map((item) => item.title), ai: { mode: ai.mode, scale: ai.scale, strength: ai.strength, versionId: ai.version.id } };
        // Without room to store the photos the run still works; it just cannot continue after a reload.
        await saveJob(settings, items.map((item) => item.file)).catch(() => dropJob());
      }
    }
    if (inSections) startRecord(backendLabel(aiInfo), aiInfo);
    const startedAt = performance.now();
    setStatus(`Processing ${plural(items.length, 'photo')}${how}...`);

    // With AI on, few photos are in flight so decoded images do not pile up in memory.
    await forEachLimited(items, useAi ? (isMobile ? 1 : 2) : items.length, async (item) => {
      try {
        if (state.cancelRequested) throw Object.assign(new Error('cancelled'), { name: 'CancelError' });
        let result;
        item.exif ??= await readExif(item.file);
        const output = { ...options, frame: frameFor(frame, titles.get(item), item.exif) };
        if (useAi) {
          const adjusted = await runner.run(
            { file: item.file, params, options: { ...options, output: 'bitmap', maxPixels: aiInputLimit(ai) } },
            () => setItemStatus(item, 'working'),
          );
          setItemStatus(item, 'enhancing');
          const onProgress = (p) => {
            noteProgress(item.file.name, Math.round((p.done / p.total) * 100));
            setItemStatus(item, 'enhancing', `${Math.round((p.done / p.total) * 100)}%`);
            setStatus(`${progressText()}; AI on ${item.file.name}: ${Math.round((p.done / p.total) * 100)}%, about ${durationText(p.etaMs)} left`);
          };
          const onEngine = (info) => {
            noteEngine(backendLabel(info), info);
            if (info.backend === 'wasm' && state.ai.gpuProblem) notes.add(`the GPU did not work (${state.ai.gpuProblem}), so AI used the slower CPU`);
          };
          result = inSections
            ? await enhanceInSections(state.ai, adjusted.bitmap, { ...ai, options: output }, item.jobIndex, { onProgress, onEngine, isCancelled: () => state.cancelRequested })
            : await state.ai.enhance(adjusted.bitmap, { ...ai, options: output }, onProgress);
          if (result.resized || (isMobile && adjusted.resized)) notes.add(`some photos were reduced before AI to keep results under ${megapixels(MAX_OUTPUT_PIXELS)} MP`);
          else if (adjusted.resized) notes.add("some photos were downscaled to fit this device's limits");
        } else {
          result = await runner.run({ file: item.file, params, options: output }, () => setItemStatus(item, 'working'));
          if (result.resized) notes.add("some photos were downscaled to fit this device's limits");
        }
        setItemStatus(item, 'saving');
        const { name, kept: waits } = await target.save(outputName(item.file.name, result.blob.type, item.exif.camera), result.blob, result.crc);
        item.savedKey = savedKeys.get(item);
        item.savedName = name;
        setItemStatus(item, waits ? 'ready' : 'saved', name);
        if (target.savesOnTap || !waits) saved++;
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
        if (inSections) {
          await finishPhoto(item.jobIndex);
          state.ai.retryGpu();
        }
        done++;
        els.progress.value = done;
        if (!state.cancelRequested) setStatus(`${progressText()}...`);
      }
    });

    await target.finish();
    const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
    if (savesOnTap) state.ai.release();
    const allFailed = failed === items.length;
    const parts = [];
    if (allFailed) parts.push(items.length === 1 ? 'This photo could not be processed' : 'None of the photos could be processed');
    else if (target.savesOnTap) parts.push(`Finished ${saved} of ${items.length} in ${seconds} s${before ? `, plus ${before} from before` : ''}${target.files.length ? '. Ready to save' : ''}`);
    else parts.push(`${target.report(`${saved} of ${items.length}`)} in ${seconds} s`);
    const failedUploads = target instanceof SafePlaceTarget ? target.waiting : 0;
    setResults([...kept, ...(target.files ?? [])], false, failedUploads ? [...keptUploads, target] : keptUploads);
    if (failedUploads) parts.push(`${failedUploads} could not be uploaded (${target.problem || 'cut off'}) and ${failedUploads === 1 ? 'is' : 'are'} kept here`);
    if (inSections) await dropJob();
    if (cancelled) parts.push(`${cancelled} cancelled`);
    parts.push(...notes);
    setStatus(`${parts.join('; ')}.`, allFailed || failedUploads > 0);
    // On phones only the message stays, as after sharing: the photos are known to be saved.
    if (target instanceof SafePlaceTarget && saved && !state.results) els.actionBar.classList.add('saved');
    els.showFailed.hidden = failed === 0;
    els.showFailed.textContent = `${failed} failed: show why`;
  } catch (e) {
    setResults(kept, false, keptUploads);
    setStatus(`Processing stopped: ${errorText(e)}`, true);
  } finally {
    endRecord();
    setRunning(false);
    if (state.previewLost && state.selected) showPreview(state.selected, true);
    state.previewLost = false;
    state.wakeLock?.release();
    refreshSaved();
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

/** 'off', 'finer', 'denoise' or 'upscale'. */
function aiChoice() {
  return els.aiChoices.find((radio) => radio.checked).value;
}

/** The chosen mode with its model version, output scale and strength. */
function aiSettings() {
  const mode = aiChoice() === 'denoise' ? `denoise-${els.aiLevel.value}` : aiChoice();
  const preset = AI_MODES[mode];
  return {
    ...preset,
    mode,
    scale: preset.scale ?? Number(els.aiScale.value),
    strength: Number(els.aiStrength.value) / 100,
    version: versionById(els.aiVersion.value),
  };
}

/** On phones, photos are reduced before the sliders and AI run: a 24 MP photo at full size is too much for Safari. */
function aiInputLimit(ai) {
  return isMobile ? MAX_OUTPUT_PIXELS / ai.scale ** 2 : undefined;
}

async function loadAi(ai) {
  setStatus(`Loading AI model ${ai.version.id} for ${ai.label}...`);
  const info = await state.ai.load(ai.version, ai.variant);
  updateAiUi();
  return info;
}

function updateAiUi() {
  const on = aiChoice() !== 'off' && Boolean(state.manifest);
  const busy = state.running || state.trying;
  for (const radio of els.aiChoices) radio.disabled = busy || !state.manifest;
  els.aiOptions.hidden = !on;
  if (state.manifest) els.aiAbout.textContent = AI_ABOUT[aiChoice()];
  updateOverlap();
  for (const control of [els.aiLevel, els.aiScale, els.aiStrength, els.aiVersion]) control.disabled = !on || busy;
  els.aiLevelRow.hidden = aiChoice() !== 'denoise';
  els.aiScaleRow.hidden = aiChoice() !== 'upscale';
  els.aiTry.disabled = !on || busy || !state.selected;
  els.stage.classList.toggle('can-try', !els.aiTry.disabled);
  if (!on) return;

  const lightOption = els.aiLevel.querySelector('option[value="light"]');
  lightOption.disabled = !hasVariant(versionById(els.aiVersion.value), 'light');
  if (lightOption.disabled) els.aiLevel.value = 'strong';

  const ai = aiSettings();
  els.aiAbout.textContent += ` The preview shows the sliders only; ${isMobile ? 'tap' : 'click'} a spot in it to try AI there.`;
  const notes = [];
  if (isMobile) {
    els.aiAbout.textContent += ` On this phone, photos above ${megapixels(aiInputLimit(ai))} MP are reduced first so results stay under ${megapixels(MAX_OUTPUT_PIXELS)} MP.`;
  }
  const { info } = state.ai;
  if (info) notes.push(`Runs on ${backendLabel(info)}.`);
  if (state.ai.gpuProblem) notes.push(`The GPU did not work (${state.ai.gpuProblem}), so AI runs on the CPU, which is much slower.`);
  else if (info?.backend === 'wasm') notes.push(`Without WebGPU it is slower${info.threads > 1 ? '' : ', and single-threaded until the next page load'}.`);
  els.aiNote.textContent = notes.join(' ');
}

/** Points out a slider that repeats the AI mode's job. */
function updateOverlap() {
  const overlap = AI_OVERLAPS[aiChoice()];
  const active = Boolean(overlap) && state.params[overlap.slider] > 0;
  els.aiOverlap.hidden = !active;
  if (!active) return;
  els.aiOverlapText.textContent = overlap.text;
  els.aiOverlapFix.textContent = overlap.fix;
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
async function tryAi(at) {
  if (state.running || state.trying || !state.selected) return;
  const { file } = state.selected;
  const { zoom } = state;
  const point = at ?? (zoom ? { x: (zoom.area.x + zoom.area.w / 2) / zoom.image.width, y: (zoom.area.y + zoom.area.h / 2) / zoom.image.height } : state.tryPoint);
  const ai = aiSettings();
  const params = jobParams();
  state.trying = true;
  updateQueueUi();
  let before;
  try {
    let info = await loadAi(ai);
    setStatus(`Trying ${ai.label} on ${file.name}...`);
    state.runner ??= createRunner();
    const runner = await state.runner;
    const { bitmap, width, height } = await runner.run({ file, params, options: { output: 'bitmap', maxPixels: aiInputLimit(ai) } });
    const w = Math.min(TRY_SIZE, width);
    const h = Math.min(TRY_SIZE, height);
    const x = Math.round(Math.min(width - w, Math.max(0, point.x * width - w / 2)));
    const y = Math.round(Math.min(height - h, Math.max(0, point.y * height - h / 2)));
    before = await createImageBitmap(bitmap, x, y, w, h);
    bitmap.close();
    const run = async () => state.ai.enhance(await createImageBitmap(before), { ...ai, options: { type: 'image/png' } });
    let result;
    try {
      result = await run();
    } catch (e) {
      if (!state.ai.giveUpGpu(e)) throw e;
      info = await loadAi(ai);
      result = await run();
    }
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
    els.aiAbout.textContent = `AI Enhance is unavailable: ${errorText(e)}`;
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
  showAuto();
  prefetchNewVersion(state.manifest);
}

function setBypass(on) {
  if (state.bypass === on) return;
  state.bypass = on;
  scheduleRender();
}

// ---- Events ----

/** Clicks and double clicks. Double taps are counted here: Safari on iPhone may not report them, and sliders get no click from a tap. */
function onTaps(target, { single, double }) {
  let last = null; // touch only
  let handled = false;
  target.addEventListener('pointerdown', (event) => {
    handled = false;
    if (event.pointerType !== 'touch') return;
    const { timeStamp: time, clientX: x, clientY: y } = event;
    last = { time, x, y, second: Boolean(last) && time - last.time < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_PX };
  });
  target.addEventListener('pointerup', (event) => {
    if (!last?.second) return;
    last = null;
    handled = true; // the click that may follow
    double(event);
  });
  target.addEventListener('click', (event) => {
    if (handled) return;
    if (event.detail === 2) double(event);
    else if (event.detail < 2) single?.(event);
  });
}

els.controls.addEventListener('input', (event) => {
  if (sliders.includes(event.target)) {
    leaveAuto();
    slidersChanged(true);
    return;
  }
  updateOutputs();
  refreshSaved(event.target.type === 'range');
});
for (const slider of sliders) {
  onTaps(slider.closest('.control'), {
    double: () => {
      leaveAuto();
      resetSlider(slider);
      slidersChanged();
    },
  });
}
els.controls.addEventListener('submit', (event) => event.preventDefault());

els.reset.addEventListener('click', () => {
  state.auto = false;
  state.lastStyle = '';
  els.frame.value = 'none';
  tickDetails();
  rememberFrame();
  updateFrame();
  showParams(DEFAULT_PARAMS);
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

els.saveMode.addEventListener('change', () => {
  writePref(SAVE_MODE_KEY, els.saveMode.value);
  updateFolderUi();
});
els.overwrite.addEventListener('change', () => writePref(OVERWRITE_KEY, els.overwrite.checked ? null : 'off'));
els.openGallery.addEventListener('click', () => withSafePlace(showGallery));
els.sync.addEventListener('click', () => withSafePlace(syncSettings));
els.retryUpload.addEventListener('click', () => withSafePlace(retryUpload));
// Back from signing in on Safe Place in another tab.
window.addEventListener('focus', async () => {
  if (!els.signinDialog.open || !(await isSignedIn().catch(() => false))) return;
  els.signinDialog.close();
  setStatus('Signed in to Safe Place.');
});
els.aiOverlapFix.addEventListener('click', () => {
  resetSlider($(AI_OVERLAPS[aiChoice()].slider));
  slidersChanged();
  els.aiChoices.find((radio) => radio.checked).focus();
});
for (const control of [...els.aiChoices, els.aiLevel, els.aiScale]) control.addEventListener('change', updateAiUi);
// Auto leaves Sharpen and Denoise to the AI while a mode is on.
for (const radio of els.aiChoices) radio.addEventListener('change', showAuto);
els.auto.addEventListener('click', startAuto);
els.saveStyle.addEventListener('click', openStyleDialog);
els.deleteStyle.addEventListener('click', deleteStyle);
els.styleName.addEventListener('input', updateStyleHint);
els.styleForm.addEventListener('submit', saveStyle);
els.styleCancel.addEventListener('click', () => els.styleDialog.close());
els.frame.addEventListener('change', tickDetails);
for (const control of [els.frame, els.frameWidth]) control.addEventListener('change', updateFrame);
for (const control of [els.frame, els.frameWidth]) control.addEventListener('change', rememberFrame);
els.frameText.addEventListener('input', (event) => {
  const { id, value } = event.target;
  state.detailsTicked = false; // the user's own choice from here on
  if (event.target === els.textTitle && state.selected) state.selected.title = value;
  // Typing a text means it should show.
  if (id !== 'text-title' && id.startsWith('text-') && value) {
    const box = $(id.replace('text-', 'show-'));
    if (box) box.checked = true;
  }
  if (id === 'text-author') {
    writePref(AUTHOR_KEY, value);
    writePref(AUTHOR_TIME_KEY, String(Date.now()));
  }
  rememberFrame();
  updateFrame();
});
els.aiTry.addEventListener('click', () => tryAi());

// Preview: double-click zooms, a drag moves the zoomed photo, a single click tries AI there when a mode is on.
let clickTimer = 0;
let drag = null;
onTaps(els.preview, {
  single(event) {
    clearTimeout(clickTimer);
    if (els.aiTry.disabled || drag?.moved) return;
    const point = photoPoint(event);
    clickTimer = setTimeout(() => {
      state.tryPoint = point;
      tryAi(point);
    }, DOUBLE_TAP_MS);
  },
  double(event) {
    clearTimeout(clickTimer);
    if (drag?.moved) return;
    if (state.zoom) zoomOut();
    else zoomIn(photoPoint(event));
  },
});
els.preview.addEventListener('pointerdown', (event) => {
  drag = null;
  if (!state.zoom || event.button !== 0) return;
  els.preview.setPointerCapture(event.pointerId);
  drag = { x: event.clientX, y: event.clientY, active: true, moved: false };
});
els.preview.addEventListener('pointermove', (event) => {
  if (!drag?.active || !state.zoom) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  drag.x = event.clientX;
  drag.y = event.clientY;
  els.stage.classList.add('panning');
  const dpr = window.devicePixelRatio || 1;
  panBy(-dx * dpr, -dy * dpr);
});
els.preview.addEventListener('lostpointercapture', () => {
  if (drag) drag.active = false;
  els.stage.classList.remove('panning');
});
els.preview.addEventListener('keydown', (event) => {
  if (!state.zoom) return;
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (step) panBy(step[0] * PAN_STEP, step[1] * PAN_STEP);
  else if (event.key === 'Escape') {
    zoomOut();
    els.zoom.focus();
  } else return;
  event.preventDefault();
});
els.zoom.addEventListener('click', () => (state.zoom ? zoomOut() : zoomIn(state.tryPoint)));
new ResizeObserver(() => {
  if (state.zoom?.area) panBy(0, 0);
}).observe(els.stage);
els.aiVersion.addEventListener('change', () => {
  saveVersionChoice(els.aiVersion.value, state.manifest);
  state.ai.info = null;
  updateAiUi();
});
els.chooseFolder.addEventListener('click', chooseFolder);
els.process.addEventListener('click', () => processAll());
els.cancel.addEventListener('click', cancelAll);
els.clear.addEventListener('click', clearItems);
els.undoClear.addEventListener('click', undoClear);
els.resumeRun.addEventListener('click', resumeRun);
els.discardRun.addEventListener('click', discardRun);
document.addEventListener('visibilitychange', () => {
  if (state.running) keepAwake();
});
els.saveResult.addEventListener('click', saveResult);
els.downloadResult.addEventListener('click', downloadResult);
els.discardResult.addEventListener('click', discardResult);
els.showFailed.addEventListener('click', () => {
  showSection('photos');
  const item = state.items.find((i) => i.status === 'failed');
  item?.button.parentElement.scrollIntoView({ block: 'center' });
  item?.button.focus();
});
els.tabs.addEventListener('click', (event) => {
  if (event.target.dataset.show) showSection(event.target.dataset.show);
});
// After the per-control handlers, which may adjust other AI fields.
els.controls.addEventListener('change', () => refreshSaved());
window.addEventListener('beforeunload', (event) => {
  if (state.running || state.results?.unsaved) event.preventDefault();
});

els.addPhotos.addEventListener('click', () => els.fileInput.click());
els.addFolder.addEventListener('click', () => els.folderInput.click());

for (const input of [els.fileInput, els.folderInput]) {
  input.addEventListener('change', () => {
    addFiles(input.files ?? []);
    input.value = '';
  });
}
// Files are accepted anywhere: a near miss would make the browser open the photo and lose the list.
els.dropHint.addEventListener('click', () => els.addPhotos.click());
window.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  els.stage.classList.add('dragging');
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) els.stage.classList.remove('dragging');
});
window.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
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
    // iOS also loses the pixels of the kept preview image, so read the photo again; after a run, to save memory.
    if (state.running) state.previewLost = true;
    else if (state.selected) showPreview(state.selected, true);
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
const savedMode = readPref(SAVE_MODE_KEY);
if ([...els.saveMode.options].some((option) => option.value === savedMode)) els.saveMode.value = savedMode;
els.overwrite.checked = readPref(OVERWRITE_KEY) !== 'off';
if (!document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp')) {
  els.format.querySelector('option[value="image/webp"]').remove(); // it would save PNG instead
}
if (isMobile) {
  els.aiScale.value = '2';
  $('reset-hint').textContent = "Double-tap a slider's name to reset it.";
  $('drop-text').textContent = 'Tap here to add photos.';
}
updateOutputs();
$('text-author').value = readPref(AUTHOR_KEY) ?? '';
restoreFrame();
updateFrame();
listStyles();
updateFolderUi();
updateQueueUi();
initAi();
initFeedback().then((on) => {
  state.feedbackOn = on;
  els.feedbackNote.hidden = !on;
});
/**
 * AI on iPhone and iPad is several times faster with threads, which need headers that the Service Worker
 * adds from the second load on. So the first visit refreshes once, unless there are photos already.
 */
async function refreshForThreads() {
  if (!isIOS || self.crossOriginIsolated || sessionStorage.getItem('refreshed')) return;
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  }
  if (state.items.length || state.running) return;
  sessionStorage.setItem('refreshed', '1');
  window.location.reload();
}

if ('serviceWorker' in navigator) {
  refreshForThreads().catch(() => {}); // without it AI still works, only slower
  navigator.serviceWorker.register('sw.js').catch((e) => setStatus(`Offline support is off: ${errorText(e)}`, true));
}
restoreResults(ZIP_NAME).then((files) => {
  if (!files.length || state.running || state.results) return;
  setResults(files, true);
  setStatus('Your last result is still on this device.');
}).then(offerResume);
loadOutputFolder().then((dir) => {
  state.outputDir = dir;
  updateFolderUi();
});
try {
  getRenderer();
  updateQueueUi();
} catch (e) {
  setStatus(errorText(e), true);
}
