import { Renderer, DEFAULT_PARAMS } from './gl/renderer.js';
import { decode, decodeError, fitWithin, isHeic, SAFE_CANVAS_AREA } from './lib/process.js';
import { autoParams, withoutDetail } from './lib/auto.js';
import { captionLines } from './lib/caption.js';
import { fitShape, isPlain, NO_EDIT, planEdit, shapeRatio, tidyCrop, turnEdit } from './lib/crop.js';
import { CropBox } from './lib/crop-box.js';
import { readExif } from './lib/exif.js';
import { detailsLayout, frameGrowth, frameWidth, placeInFrame } from './lib/frame.js';
import { EditHistory } from './lib/history.js';
import { canGoOffline, missingFiles, storeFiles, totalBytes } from './lib/offline.js';
import { readPref, writePref } from './lib/prefs.js';
import { isSignedIn, loadSettings, saveSettings } from './lib/safe-place.js';
import { findStyle, loadStyles, MAX_STYLES, putStyle, sameParams, storeStyles } from './lib/styles.js';
import { dropThumbnails, lazyThumbnail } from './lib/thumbs.js';
import { inputSize, tileCount } from './lib/tile.js';
import { visibleArea } from './lib/view.js';
import { crashSuspect, describeStop, dropJob, endRecord, enhanceInSections, finishPhoto, loadJob, noteEngine, noteProgress, photoKeys, saveJob, startRecord } from './lib/resume.js';
import { Ruler } from './lib/ruler.js';
import { createRunner } from './lib/runner.js';
import { isIOS, isMobile, savesOnTap } from './lib/device.js';
import { canSharePhotos, shareGroups, SharePile, sharePhotos } from './lib/share.js';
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
  pickSavedPhoto,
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
/** For a cropped photo, which needs more of its pixels to fill the screen. */
const MAX_CROPPED_EDGE = 4096;
const TILE_SIZE = 116;
const SWIPE_PX = 50;
const MESSAGE_MS = 4000;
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
  share: $('share'),
  viewSaved: $('view-saved'),
  downloadResult: $('download-result'),
  discardResult: $('discard-result'),
  retryUpload: $('retry-upload'),
  showFailed: $('show-failed'),
  undoClear: $('undo-clear'),
  backToEditor: $('back-to-editor'),
  scopeNote: $('scope-note'),
  useOnAll: $('use-on-all'),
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
  thickness: $('thickness'),
  frameText: $('frame-text'),
  textTitle: $('text-title'),
  textLocation: $('text-location'),
  textNote: $('text-note'),
  panel: $('panel'),
  panelScroll: document.querySelector('.panel-scroll'),
  tabs: $('tabs'),
  infoBar: $('info-bar'),
  infoName: $('info-name'),
  history: $('history'),
  undo: $('undo'),
  redo: $('redo'),
  previous: $('previous'),
  next: $('next'),
  closePhotos: $('close-photos'),
  photoCount: $('photo-count'),
  more: $('more'),
  done: $('done'),
  moreDialog: $('more-dialog'),
  offline: $('offline'),
  offlineGet: $('offline-get'),
  offlineNote: $('offline-note'),
  photoList: $('photo-list'),
  textDialog: $('text-dialog'),
  editText: $('edit-text'),
  frameFields: $('frame-fields'),
  frameTiles: $('frame-tiles'),
  original: $('original'),
  dials: $('dials'),
  cropArea: $('crop-area'),
  viewTools: $('view-tools'),
  cropTools: $('crop-tools'),
  cropReset: $('crop-reset'),
  shapes: $('shapes'),
  flipShape: $('flip-shape'),
  straighten: $('straighten'),
  uploadResult: $('upload-result'),
  editMore: $('edit-more'),
};
const sliders = Object.keys(DEFAULT_PARAMS).map((name) => $(name));
/** Photo on top, tools below, like a phone's photo editor. The same condition as in style.css. */
const phoneLayout = window.matchMedia('(max-width: 760px), (max-height: 480px) and (pointer: coarse)');

const state = {
  /** @type {{ file: File, status: string, button: HTMLButtonElement, stateEl: HTMLElement, edit: import('./lib/crop.js').Edit | null, look: Look, size: { width: number, height: number } | null }[]} */
  items: [],
  /** What Clear removed, until photos are added again. */
  cleared: null,
  selected: null,
  previewBitmap: null,
  /** Size of the preview image against the photo, 0..1. */
  previewScale: 1,
  /** Photos are read one after another, so fast swiping does not fill the memory. */
  previewChain: Promise.resolve(),
  history: new EditHistory(),
  cropping: false,
  /** Photos of the last run for the share menu: { photos, groups, next, complete }, see setShare. */
  share: null,
  /** The folder the last run saved to. */
  savedDir: null,
  /** Border thickness the user chose, for each kind of frame. */
  thickness: {},
  /** The slider that the ruler moves, on phones. */
  dial: 'exposure',
  /** Values that a second tap on a dial brings back. */
  dialsOff: {},
  /** Phones: the user went back to editing while a result waits. */
  sheetClosed: false,
  /** Phones: the main page is shown instead of the editor. */
  home: false,
  scopeTold: false,
  tileRenderer: null,
  previewToken: 0,
  /** The graphics were reset during a run; the preview is read again when it ends. */
  previewLost: false,
  renderer: null,
  /** The sliders while there is no photo; the first one added gets it. */
  look: newLook(),
  /** The photo in the preview: the selected one, once it is read. */
  shown: null,
  styles: loadStyles(DEFAULT_PARAMS),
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

let messageTimer = 0;

function hideMessage() {
  if (!els.status.classList.contains('error')) els.status.classList.remove('fresh');
}

/** On phones the message lies over the photo for a moment; errors stay until tapped. */
function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle('error', isError);
  els.status.classList.toggle('fresh', Boolean(message));
  clearTimeout(messageTimer);
  if (!isError) messageTimer = setTimeout(() => els.status.classList.remove('fresh'), MESSAGE_MS);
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
    state.renderer?.render((state.shown?.look ?? openLook()).params, state.bypass);
  });
}

function updateOutputs() {
  for (const slider of sliders) {
    const value = Number(slider.value);
    const out = outputFor(slider.id);
    out.textContent = slider.id === 'exposure' ? `${value > 0 ? '+' : ''}${value.toFixed(2)} EV` : value.toFixed(2);
  }
  outputFor('ai-strength').textContent = `${els.aiStrength.value}%`;
  outputFor('quality').textContent = `${Math.round(Number(els.quality.value) * 100)}%`;
  outputFor('straighten').textContent = degrees(Number(els.straighten.value));
  updateDials();
}

function outputFor(id) {
  return document.querySelector(`output[for="${id}"]`);
}

function signed(value, digits = 0) {
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
}

function degrees(angle) {
  return `${signed(angle, 1)}\u00b0`;
}

/**
 * A photo's sliders and filter. style is the one applied last, offered again when saving.
 * With auto on, params are measured from the photo.
 * @typedef {{ auto: boolean, style: string, params: Record<string, number> }} Look
 * @returns {Look}
 */
function newLook() {
  return { auto: false, style: '', params: { ...DEFAULT_PARAMS } };
}

/** The look that the sliders and filters change: the selected photo's. */
function openLook() {
  return state.selected?.look ?? state.look;
}

function readParams() {
  const { params } = openLook();
  for (const slider of sliders) params[slider.id] = Number(slider.value);
}

function resetSlider(slider) {
  slider.value = String(DEFAULT_PARAMS[slider.id]);
}

// ---- Dials and rulers (phones) ----

const ruler = new Ruler($('ruler'));
const straightenRuler = new Ruler($('straighten-ruler'));
const strengthRuler = new Ruler($('strength-ruler'));
const thicknessRuler = new Ruler($('thickness-ruler'));

/** A slider's value as a share of its full range, the way photo editors on phones show it. */
function dialValue(slider) {
  return Math.round((Number(slider.value) / Number(slider.max)) * 100);
}

function updateDials() {
  for (const dial of els.dials.children) {
    const name = dial.dataset.slider;
    dial.setAttribute('aria-pressed', String(name === 'auto' ? openLook().auto : name === state.dial));
    if (name === 'auto') continue;
    const value = dialValue($(name));
    const label = dial.querySelector('.value');
    label.textContent = signed(value);
    label.hidden = !value;
    dial.setAttribute('aria-label', `${dial.title}${value ? ` ${signed(value)}` : ''}`);
  }
  ruler.show();
  straightenRuler.show();
  strengthRuler.show();
  updateInfoName();
}

function chooseDial(name) {
  state.dial = name;
  const slider = $(name);
  const title = els.dials.querySelector(`[data-slider="${name}"]`).title;
  ruler.use(slider, { label: title, describe: () => signed(dialValue(slider)) });
  updateDials();
}

/** A tap picks a dial. A tap on the one in use turns its effect off, and the next one on again. */
function tapDial(name) {
  if (name === 'auto') {
    if (openLook().auto) applyFilter(DEFAULT_PARAMS);
    else startAuto();
    return;
  }
  if (name !== state.dial) {
    chooseDial(name);
    return;
  }
  const slider = $(name);
  const value = slider.value;
  const back = Number(value) === DEFAULT_PARAMS[name] ? state.dialsOff[name] : String(DEFAULT_PARAMS[name]);
  if (back === undefined) return;
  state.dialsOff[name] = value;
  openLook().auto = false;
  slider.value = back;
  slidersChanged();
}

/** What the tool in use is set to, between the photo and the tools. */
function updateInfoName() {
  const names = {
    adjust: () => els.dials.querySelector(`[data-slider="${state.dial}"]`).title,
    filters: () => (openLook().auto ? 'Auto' : activeStyle()?.name ?? (sameParams(DEFAULT_PARAMS, openLook().params) ? 'Original' : 'Your own settings')),
    crop: () => `Straighten ${degrees(Number(els.straighten.value))}`,
    frame: () => els.frame.selectedOptions[0].textContent,
    export: () => '',
    ai: () => (aiChoice() === 'off' ? 'AI off' : `${els.aiChoices.find((radio) => radio.checked).nextElementSibling.textContent}, strength ${els.aiStrength.value}%`),
  };
  els.infoName.textContent = names[els.panel.dataset.tab]();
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

/** What a run applies to a photo: its slider values, or the order to measure it. @param {Look} look */
function jobParams(look) {
  return look.auto ? { auto: aiOn() ? 'tone' : 'all' } : { ...look.params };
}

/** Sets the sliders to the open look. Auto's values follow once the photo is measured. */
function showLook() {
  const { auto, params } = openLook();
  const measured = auto && state.selected?.auto;
  if (measured) showParams(aiOn() ? withoutDetail(measured) : measured);
  else showParams(params);
}

function startAuto() {
  Object.assign(openLook(), { auto: true, style: '' });
  showLook();
}

/** Applies a saved style, or without a name the original. */
function applyFilter(params, style = '') {
  Object.assign(openLook(), { auto: false, style });
  showParams(params);
}

/** Gives every photo the selected one's sliders and filter. With Auto, each is measured by itself. */
function useOnAll() {
  const { selected } = state;
  if (!selected || state.running || state.trying) return;
  for (const item of state.items) if (item !== selected) item.look = structuredClone(selected.look);
  updateScopeNote();
  refreshSaved();
  const n = state.items.length;
  setStatus(selected.look.auto ? `Auto is on for all ${n} photos. Each gets its own values.` : `All ${n} photos now have these sliders and filter.`);
}

function activeStyle() {
  const { auto, params } = openLook();
  return auto ? undefined : state.styles.find((style) => sameParams(style.params, params));
}

function updateStyles() {
  const { auto, params } = openLook();
  els.auto.setAttribute('aria-pressed', String(auto));
  els.original.setAttribute('aria-pressed', String(!auto && sameParams(DEFAULT_PARAMS, params)));
  const active = activeStyle();
  state.styles.forEach((style, index) => {
    els.styleList.children[index].setAttribute('aria-pressed', String(!auto && sameParams(style.params, params)));
  });
  els.saveStyle.disabled = sameParams(DEFAULT_PARAMS, params);
  els.deleteStyle.hidden = !active;
  els.deleteStyle.textContent = active ? `Delete style "${active.name}"` : '';
  els.deleteStyle.dataset.name = active?.name ?? '';
  updateDials();
  updateScopeNote();
}

function listStyles() {
  els.styleList.replaceChildren(
    ...state.styles.map((style) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      const label = document.createElement('span');
      label.textContent = style.name;
      const tile = document.createElement('canvas');
      tile.className = 'tile';
      chip.append(tile, label);
      chip.addEventListener('click', () => applyFilter(style.params, style.name));
      return chip;
    }),
  );
  updateStyles();
  drawTiles();
}

/** The row of small previews on phones: the photo with each style, and in each frame. */
function drawTiles() {
  const { previewBitmap: photo, selected } = state;
  if (!phoneLayout.matches || !photo || !selected) return;
  const tab = els.panel.dataset.tab;
  if (tab === 'filters') drawStyleTiles(photo, selected);
  else if (tab === 'frame') drawFrameTiles(photo);
}

function drawStyleTiles(photo, { auto }) {
  const square = document.createElement('canvas');
  square.width = TILE_SIZE;
  square.height = TILE_SIZE;
  const side = Math.min(photo.width, photo.height);
  square.getContext('2d').drawImage(photo, (photo.width - side) / 2, (photo.height - side) / 2, side, side, 0, 0, TILE_SIZE, TILE_SIZE);
  if (state.tileRenderer?.gl.isContextLost()) state.tileRenderer = null;
  try {
    state.tileRenderer ??= new Renderer(document.createElement('canvas'));
  } catch {
    return; // the names still work
  }
  state.tileRenderer.setImage(square);
  const tiles = [[els.original, DEFAULT_PARAMS], [els.auto, auto ?? DEFAULT_PARAMS], ...state.styles.map((style, i) => [els.styleList.children[i], style.params])];
  for (const [chip, params] of tiles) {
    state.tileRenderer.render(params);
    const tile = chip.querySelector('canvas');
    tile.width = TILE_SIZE;
    tile.height = TILE_SIZE;
    tile.getContext('2d').drawImage(state.tileRenderer.canvas, 0, 0);
  }
}

function drawFrameTiles(photo) {
  const k = 200 / Math.max(photo.width, photo.height);
  const width = Math.round(photo.width * k);
  const height = Math.round(photo.height * k);
  for (const button of els.frameTiles.children) {
    const { kind } = button.dataset;
    // A line of text, so frames for camera details get their band.
    const place = placeInFrame(width, height, { kind, width: state.thickness[kind], lines: detailsLayout(kind) ? ['x'] : [] });
    const tile = button.querySelector('canvas');
    tile.width = place.width;
    tile.height = place.height;
    const ctx = tile.getContext('2d');
    if (place.color) {
      ctx.fillStyle = place.color;
      ctx.fillRect(0, 0, place.width, place.height);
    }
    ctx.drawImage(photo, place.x, place.y, width, height);
  }
}

/** The frame list as buttons, for phones. They drive the select. */
function listFrames() {
  els.frameTiles.replaceChildren(
    ...[...els.frame.options].map((option) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.dataset.kind = option.value;
      const tile = document.createElement('canvas');
      tile.className = 'tile';
      const label = document.createElement('span');
      label.textContent = option.textContent;
      button.append(tile, label);
      button.addEventListener('click', () => {
        els.frame.value = option.value;
        els.frame.dispatchEvent(new Event('change', { bubbles: true }));
      });
      return button;
    }),
  );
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
  els.styleName.value = openLook().style;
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
  if (!changeStyles((styles) => putStyle(styles, name, openLook().params))) return;
  openLook().style = name;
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
  openLook().style = '';
  setStatus(`Deleted style "${name}".`);
  els.auto.focus();
}

/** The chosen frame and what to write on it, or null. The same for all photos; see frameFor. */
/** The current frame's thickness in percent. */
function chosenWidth() {
  return frameWidth(els.frame.value, state.thickness[els.frame.value]);
}

function frameSettings() {
  if (els.frame.value === 'none') return null;
  const text = { location: els.textLocation.value };
  for (const key of PHOTO_TEXTS) text[key] = $(`show-${key}`).checked ? $(`text-${key}`).value : null;
  return { kind: els.frame.value, width: chosenWidth(), text };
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
  writePref(FRAME_KEY, JSON.stringify({ kind: els.frame.value, width: chosenWidth(), shown, ticked: Boolean(state.detailsTicked) }));
}

/** Keeps to the slider's limits, as stored values can be anything. */
function setThickness(kind, width) {
  els.frameWidth.value = String(frameWidth(kind, width));
  if (kind !== 'none') state.thickness[kind] = Number(els.frameWidth.value);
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
  setThickness(saved.kind, saved.width);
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
  const width = chosenWidth();
  els.thickness.hidden = !on;
  els.frameWidth.value = String(width);
  outputFor('frame-width').textContent = `${width}%`;
  thicknessRuler.show();
  els.frameText.hidden = !on;
  els.editText.hidden = !on;
  for (const tile of els.frameTiles.children) tile.setAttribute('aria-pressed', String(tile.dataset.kind === els.frame.value));
  updateInfoName();
  if (state.renderer?.source && !state.zoom && !state.cropping) {
    state.renderer.setFrame(selectedFrame());
    scheduleRender();
  }
}

// ---- Crop, turn and straighten ----

const cropBox = new CropBox(els.cropArea, (crop, dragging) => changeEdit({ crop }, dragging));

function selectedEdit() {
  return state.selected?.edit ?? NO_EDIT;
}

/** What the preview shows: while cropping, also the part that will be cut off. */
function shownEdit() {
  return state.cropping ? { ...selectedEdit(), crop: null } : selectedEdit();
}

/** Changes the selected photo only. @param {Partial<import('./lib/crop.js').Edit>} patch */
function changeEdit(patch, dragging = false) {
  const { selected } = state;
  if (!selected?.size) return;
  const edit = { ...selectedEdit(), ...patch };
  edit.crop = tidyCrop(edit.crop);
  selected.edit = isPlain(edit) && edit.shape === 'free' ? null : edit;
  // A drag of the zone changes nothing under it.
  if (!dragging || patch.angle !== undefined) showEdit();
  refreshSaved(dragging);
}

/** Draws the photo as its edit says, without reading it again. */
function showEdit() {
  if (state.zoom || !state.renderer?.source) return;
  state.renderer.frame = state.cropping ? null : selectedFrame();
  state.renderer.setEdit(shownEdit());
  scheduleRender();
  updateCropTools();
}

function updateCropTools() {
  const edit = selectedEdit();
  const { size } = state.selected ?? {};
  els.cropTools.hidden = !state.cropping;
  els.cropArea.hidden = !state.cropping || !size;
  els.stage.classList.toggle('cropping', state.cropping);
  els.compare.hidden = els.zoom.hidden = state.cropping;
  els.straighten.value = String(edit.angle);
  outputFor('straighten').textContent = degrees(edit.angle);
  straightenRuler.show();
  for (const chip of els.shapes.children) chip.setAttribute('aria-pressed', String(chip.dataset.shape === edit.shape));
  els.flipShape.disabled = edit.shape === 'free' || edit.shape === '1:1';
  els.cropReset.disabled = isPlain(edit) && edit.shape === 'free';
  if (state.cropping && size) {
    cropBox.show(edit.crop, shapeRatio(edit, size.width, size.height));
    placeCropBox(); // when the photo keeps its size, nothing else calls it
  }
  updateInfoName();
  updateNavigation();
}

function placeCropBox() {
  if (state.cropping) cropBox.place(els.preview.getBoundingClientRect(), els.stage.getBoundingClientRect());
}

function startCrop() {
  if (state.cropping) return;
  if (state.zoom) zoomOut();
  state.cropping = true;
  updateCropTools();
  showEdit();
}

function stopCrop() {
  if (!state.cropping) return;
  state.cropping = false;
  updateCropTools();
  showEdit();
  sharpenPreview();
}

/** Reads the photo again when its crop needs more pixels than the preview image has. */
function sharpenPreview() {
  const { selected } = state;
  if (!selected?.size || !state.previewBitmap) return;
  if (previewScaleFor(selected.size, shownEdit()) > state.previewScale * 1.15) showPreview(selected, true);
}

/** @param {string} shape one of SHAPES @param {boolean} wide */
function setShape(shape, wide) {
  const { size } = state.selected ?? {};
  if (!size) return;
  const edit = { ...selectedEdit(), shape, wide };
  const ratio = shapeRatio(edit, size.width, size.height);
  changeEdit({ shape, wide, ...(ratio && { crop: fitShape(ratio, edit.crop) }) });
}

/** The way round that suits the photo as it is shown now. */
function photoIsWide() {
  const { size } = state.selected;
  return selectedEdit().turn % 2 ? size.height >= size.width : size.width >= size.height;
}

// ---- Undo and redo ----

/** A photo's own settings as JSON. Auto's values are left out: they are measured, not chosen. */
function ownSettings({ edit, title, look }) {
  return JSON.stringify({ edit, title, look: look.auto ? { ...look, params: DEFAULT_PARAMS } : look });
}

/** Everything that undo brings back. */
function takeSnapshot() {
  const shown = Object.fromEntries(PHOTO_TEXTS.map((key) => [key, $(`show-${key}`).checked]));
  const texts = Object.fromEntries(['location', ...PHOTO_TEXTS].map((key) => [key, $(`text-${key}`).value]));
  const settings = {
    frame: { kind: els.frame.value, width: chosenWidth(), shown, texts, ticked: Boolean(state.detailsTicked) },
    ai: { choice: aiChoice(), level: els.aiLevel.value, scale: els.aiScale.value, strength: els.aiStrength.value },
  };
  return { settings: JSON.stringify(settings), photos: new Map(state.items.map((item) => [item, ownSettings(item)])) };
}

function noteHistory() {
  if (!state.items.length || state.restoring) return;
  state.history.note(takeSnapshot());
  updateHistory();
}

function updateHistory() {
  const busy = state.running || state.trying;
  els.undo.disabled = busy || !state.history.canUndo;
  els.redo.disabled = busy || !state.history.canRedo;
}

/** @param {'undo' | 'redo'} direction */
function travel(direction) {
  if (state.running || state.trying) return;
  const snapshot = state.history[direction]();
  if (!snapshot) return;
  state.restoring = true;
  try {
    applySnapshot(snapshot);
  } finally {
    state.restoring = false;
  }
  refreshSaved();
  updateHistory();
}

function applySnapshot({ settings, photos }) {
  const { frame, ai } = JSON.parse(settings);
  const changed = [];
  for (const item of state.items) {
    const own = photos.get(item);
    if (own === undefined || own === ownSettings(item)) continue;
    Object.assign(item, JSON.parse(own));
    changed.push(item);
  }
  els.aiChoices.find((radio) => radio.value === ai.choice).checked = true;
  els.aiLevel.value = ai.level;
  els.aiScale.value = ai.scale;
  els.aiStrength.value = ai.strength;
  els.frame.value = frame.kind;
  setThickness(frame.kind, frame.width);
  for (const [key, on] of Object.entries(frame.shown)) $(`show-${key}`).checked = on;
  for (const [key, text] of Object.entries(frame.texts)) $(`text-${key}`).value = text;
  state.detailsTicked = frame.ticked;
  updateAiUi();
  showLook();
  rememberFrame();
  updateFrame();
  // Shows the photo that changed. After a step for all photos the open one stays.
  if (changed.length === 1 && changed[0] !== state.selected) {
    selectItem(changed[0], { quiet: true });
    return;
  }
  updateFrameTexts();
  if (!changed.includes(state.selected)) return;
  if (state.zoom) zoomOut();
  showEdit();
  sharpenPreview();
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
  const edit = isPlain(item.edit) ? undefined : item.edit;
  return JSON.stringify({ params: jobParams(item.look), edit, frame: frame && { ...frame, title: item.title }, type: els.format.value, quality: els.quality.value, ai });
}

/**
 * Switches photos between Saved and Changed as the settings move away from, or back to, what was saved.
 * @param {boolean} [dragging] true while a control is moving: that is no step for Undo yet
 */
function refreshSaved(dragging = false) {
  if (!dragging) noteHistory();
  if (state.running) return;
  for (const item of state.items) {
    if (item.status !== 'saved' && item.status !== 'changed') continue;
    if (item.savedKey === settingsKey(item)) setItemStatus(item, 'saved', item.savedName);
    else setItemStatus(item, 'changed', 'settings changed since it was saved');
  }
  updateProcessButton();
  updateSheet();
}

/** Photos without a finished result for the current settings: what Process runs. */
function unfinishedItems() {
  return state.items.filter((item) => !((item.status === 'saved' || item.status === 'ready') && item.savedKey === settingsKey(item)));
}

function updateProcessButton() {
  if (state.running) return;
  const n = state.items.length;
  const todo = unfinishedItems();
  const allNew = todo.length < n && todo.every((item) => item.status === 'queued');
  els.process.textContent = !n ? 'Process photos' : todo.length ? `Process ${plural(todo.length, allNew ? 'new photo' : 'photo')}` : 'Process again';
  els.process.classList.toggle('primary', !state.results?.unsaved && (n === 0 || todo.length > 0));
  els.done.setAttribute('aria-label', canReopenSheet() ? 'Show the finished photo' : els.process.textContent);
}

// ---- Phone screens ----

/** Phones: the bottom bar covers the tools during a run, and until its result is dealt with. */
function updateSheet() {
  const waiting = Boolean(state.results) || !els.showFailed.hidden;
  const editing = document.body.classList.contains('has-photos');
  const finishing = editing && (state.running || (waiting && !state.sheetClosed));
  document.body.classList.toggle('finishing', finishing);
  // Phones: when all is saved, only the Share button shows, above the tools, until it is used or the photos change.
  document.body.classList.toggle('sharing', editing && !finishing && !state.sheetClosed && Boolean(state.share) && state.items.some((item) => item.status === 'saved'));
}

function closeSheet() {
  state.sheetClosed = true;
  updateSheet();
}

/** Whether the finished photos can be offered again: to save, or to share once that button is gone. */
function canReopenSheet() {
  return !unfinishedItems().length && Boolean(state.results || (state.share && state.sheetClosed));
}

function tapDone() {
  if (canReopenSheet()) {
    state.sheetClosed = false;
    updateSheet();
    return;
  }
  processAll();
}

/** Where each part that moves belongs on wide screens. */
const homes = new Map();

/** Phones keep the photo list, saving and the frame's texts in dialogs, and Undo at the top. */
function arrange() {
  const phone = phoneLayout.matches;
  for (const part of document.querySelectorAll('[data-dialog]')) {
    if (!homes.has(part)) {
      const mark = document.createComment(part.dataset.dialog);
      part.before(mark);
      homes.set(part, mark);
    }
    if (phone) $(part.dataset.dialog).append(part);
    else homes.get(part).after(part);
  }
  if (phone) {
    els.stage.after(els.photoList);
    els.closePhotos.after(els.history);
    els.infoName.before(els.compare);
    els.infoName.after(els.zoom);
  } else {
    els.actionBar.after(els.photoList);
    els.viewTools.append(els.history, els.compare, els.zoom);
    if (els.panel.dataset.tab === 'filters') showSection('adjust'); // one tab there
  }
  if (!phone) for (const dialog of [els.moreDialog, els.textDialog]) dialog.close();
  if (phone && els.panel.dataset.tab === 'export') showSection('adjust');
  updateScreen();
  drawTiles();
}

/** Arrows, and which photo this is. */
function updateNavigation() {
  const n = state.items.length;
  const index = state.items.indexOf(state.selected);
  els.previous.hidden = index < 1 || state.cropping;
  els.next.hidden = index < 0 || index === n - 1 || state.cropping;
  els.photoCount.textContent = n ? `${index + 1} of ${n}` : '';
  els.photoCount.setAttribute('aria-label', `Photo ${index + 1} of ${n}. Show all photos`);
}

/** @param {1 | -1} step */
function stepPhoto(step) {
  const item = state.items[state.items.indexOf(state.selected) + step];
  if (!item || state.trying) return;
  selectItem(item, { quiet: phoneLayout.matches });
  if (!phoneLayout.matches || state.scopeTold) return;
  state.scopeTold = true;
  setStatus('Each photo has its own adjustments, filter and crop. Frame and AI apply to all.');
}

function showSection(name) {
  hideMessage();
  els.panel.dataset.tab = name;
  for (const tab of els.tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.show === name));
  if (name === 'crop') startCrop();
  else stopCrop();
  els.panelScroll.scrollTop = 0;
  updateInfoName();
  drawTiles();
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
  for (const button of document.querySelectorAll('.add-more, #add-folder-more')) button.disabled = els.addPhotos.disabled;
  els.closePhotos.disabled = busy;
  els.done.disabled = busy || n === 0;
  els.uploadResult.disabled = busy;
  els.infoBar.hidden = n === 0;
  updateScopeNote();
  updateFrameTexts();
  updateAiUi();
  updateHistory();
  updateNavigation();
  updateScreen();
}

/** Phones: the main page, which lists the photos to remove, add or open. The editor keeps its place. */
function goHome() {
  if (state.running || state.trying) return;
  if (state.zoom) zoomOut();
  if (state.cropping) showSection('adjust');
  setStatus('');
  state.home = true;
  updateScreen();
  state.selected?.button.parentElement.scrollIntoView({ block: 'nearest' });
}

function openEditor() {
  setStatus('');
  state.home = false;
  updateScreen();
}

function updateScreen() {
  const any = state.items.length > 0;
  const home = any && state.home && phoneLayout.matches;
  document.body.classList.toggle('home', home);
  document.body.classList.toggle('has-photos', any && !home);
  updateSheet();
}

function updateScopeNote() {
  const n = state.items.length;
  els.scopeNote.hidden = n < 2;
  els.scopeNote.textContent = `Sliders, filters and crop change the selected photo. Frame, AI and export settings apply to all ${n}.`;
  els.useOnAll.hidden = n < 2;
  const look = JSON.stringify(jobParams(openLook()));
  els.useOnAll.disabled = state.running || state.trying || state.items.every((item) => JSON.stringify(jobParams(item.look)) === look);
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

    const item = { file, status: 'queued', button, stateEl, reasonEl, removeButton, thumb, savedKey: '', savedName: '', auto: null, title: '', exif: null, edit: null, look: state.items.length ? newLook() : state.look, size: null };
    button.addEventListener('click', () => selectItem(item));
    removeButton.addEventListener('click', () => removeItem(item));
    setItemStatus(item, 'queued');
    state.items.push(item);
    added++;
  }

  if (added) forgetCleared();
  els.showFailed.hidden = true;
  updateQueueUi();
  if (wasEmpty && added) {
    state.home = false;
    updateScreen();
    showSection('adjust');
    state.history.reset(takeSnapshot());
  } else if (added) {
    noteHistory(); // or the first edit of a new photo is no step of its own
  }
  if (added) state.sheetClosed = true; // what still waits is offered again after the next run
  updateSheet();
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
  state.shown = null;
  state.look = newLook();
  state.previewToken++;
  endZoom();
  stopCrop();
  state.history.reset(null);
  state.previewBitmap?.close();
  state.previewBitmap = null;
  els.queue.replaceChildren();
  els.preview.hidden = true;
  els.dropHint.hidden = false;
  els.compare.disabled = true;
  els.reset.disabled = true;
  els.progress.hidden = true;
  els.showFailed.hidden = true;
  showLook();
  updateQueueUi();
  showSection('adjust');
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
  state.history.reset(takeSnapshot());
  refreshSaved();
  updateQueueUi();
  if (selected) selectItem(selected, { quiet: true });
  setStatus(`Restored ${plural(items.length, 'photo')}.`);
  els.clear.focus();
}

/** @param {{ quiet?: boolean }} [opts] quiet keeps the current status message */
function selectItem(item, { quiet = false } = {}) {
  if (state.selected) state.selected.button.removeAttribute('aria-current');
  if (state.selected !== item) state.dialsOff = {};
  state.selected = item;
  state.tryPoint = { x: 0.5, y: 0.5 };
  item.button.setAttribute('aria-current', 'true');
  showLook();
  updateFrameTexts();
  updateNavigation();
  showPreview(item, quiet);
}

/** How much of a photo's size the preview needs to fill the space on screen after its crop, 0..1. */
function previewScaleFor(size, edit) {
  const dpr = window.devicePixelRatio || 1;
  const box = els.stage.getBoundingClientRect();
  // On phones the photo grows and shrinks with the tools under it.
  const boxHeight = phoneLayout.matches ? Math.max(box.height, window.innerHeight * 0.6) : box.height;
  const plan = planEdit(size.width, size.height, edit);
  const fitted = fitWithin(plan.width, plan.height, Math.min(MAX_PREVIEW_EDGE, Math.max(320, box.width * dpr)), Math.min(MAX_PREVIEW_EDGE, Math.max(320, boxHeight * dpr)));
  const limit = Math.min(MAX_CROPPED_EDGE, getRenderer().maxTextureSize);
  return Math.min(1, fitted.width / plan.width, limit / size.width, limit / size.height);
}

function showPreview(item, quiet) {
  const token = ++state.previewToken;
  state.previewChain = state.previewChain.then(() => (token === state.previewToken ? readPreview(item, quiet, token) : undefined));
}

async function readPreview(item, quiet, token) {
  const { file } = item;
  let full;
  try {
    item.exif ??= await readExif(file);
    if (token === state.previewToken) updateFrameTexts();
    full = await createImageBitmap(file);
  } catch (e) {
    if (token !== state.previewToken) return;
    endZoom();
    els.preview.hidden = true;
    els.cropArea.hidden = true;
    els.zoom.disabled = els.compare.disabled = true;
    setStatus(`Cannot preview ${file.name}: ${decodeError(file, e).message}`, true);
    return;
  }

  try {
    const renderer = getRenderer();
    item.size = { width: full.width, height: full.height };
    const scale = previewScaleFor(item.size, shownEdit());
    const preview = await createImageBitmap(full, {
      resizeWidth: Math.max(1, Math.round(full.width * scale)),
      resizeHeight: Math.max(1, Math.round(full.height * scale)),
      resizeQuality: 'high',
    });
    if (token !== state.previewToken) {
      preview.close();
      return;
    }

    endZoom();
    state.previewBitmap?.close();
    state.previewBitmap = preview;
    state.previewScale = scale;
    renderer.setImage(preview);
    state.shown = item;
    showEdit();
    item.auto ??= autoParams(full, () => document.createElement('canvas'));
    if (item.look.auto) showLook();
    els.preview.setAttribute('aria-label', `Preview of ${file.name}`);
    els.preview.hidden = false;
    els.dropHint.hidden = true;
    els.zoom.disabled = false;
    els.compare.disabled = false;
    els.reset.disabled = false;
    updateCropTools();
    scheduleRender();
    drawTiles();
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
  labelZoom('Zoom to 100%');
  els.zoom.setAttribute('aria-pressed', 'false');
}

function zoomOut() {
  if (!state.zoom) return;
  endZoom();
  state.renderer.setImage(state.previewBitmap);
  showEdit();
}

/** Centers the 100% view on a point in pixels of the cropped photo. */
function showArea(centerX, centerY) {
  const { zoom } = state;
  const dpr = window.devicePixelRatio || 1;
  const style = getComputedStyle(els.stage);
  const width = (els.stage.clientWidth - parseFloat(style.paddingLeft) * 2) * dpr;
  const height = (els.stage.clientHeight - parseFloat(style.paddingTop) * 2) * dpr;
  const { plan } = state.renderer;
  zoom.area = visibleArea(centerX, centerY, width, height, plan.width, plan.height);
  state.renderer.setView(zoom.area);
  els.preview.style.width = `${zoom.area.w / dpr}px`;
  scheduleRender();
}

/** Shows the photo at 100% from the same full-size image and shader as export. @param {{ x: number, y: number }} point 0..1 */
async function zoomIn(point) {
  if (!state.selected || state.zoom || state.cropping) return;
  const { file } = state.selected;
  const token = state.previewToken;
  try {
    const { image } = await decode(file, state.renderer.maxTextureSize, Infinity);
    if (token !== state.previewToken || state.zoom || state.cropping) {
      image.close();
      return;
    }
    state.zoom = { image, area: null };
    state.renderer.setFrame(null);
    state.renderer.setImage(image);
    const { plan } = state.renderer;
    showArea(point.x * plan.width, point.y * plan.height);
    if (state.renderer.gl.getError()) {
      zoomOut();
      throw new Error('not enough graphics memory');
    }
    els.preview.tabIndex = 0;
    els.stage.classList.add('zoomed');
    labelZoom('Fit to screen');
    els.zoom.setAttribute('aria-pressed', 'true');
  } catch (e) {
    setStatus(`Cannot zoom ${file.name}: ${errorText(e)}`, true);
  }
}

function panBy(dx, dy) {
  const { x, y, w, h } = state.zoom.area;
  showArea(x + w / 2 + dx, y + h / 2 + dy);
}

function labelZoom(text) {
  els.zoom.setAttribute('aria-label', text);
  els.zoom.title = text;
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
  const { area } = state.zoom;
  const { plan } = state.renderer;
  return { x: (area.x + x * area.w) / plan.width, y: (area.y + y * area.h) / plan.height };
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
  state.sheetClosed = false;
  updateResults();
}

function updateResults() {
  const { results } = state;
  els.results.hidden = !results && !state.share && !state.savedDir;
  els.viewSaved.hidden = !state.savedDir;
  els.results.classList.toggle('done', !results?.unsaved);
  updateProcessButton();
  updateSheet();
  els.saveResult.hidden = !results;
  if (!results) {
    for (const button of [els.downloadResult, els.discardResult, els.retryUpload, els.uploadResult]) button.hidden = true;
    return;
  }
  const file = results.files[results.next];
  const what = file.name.endsWith('.zip') ? 'ZIP' : 'photo';
  const part = results.files.length > 1 ? ` ${results.next + 1} of ${results.files.length}` : '';
  els.saveResult.textContent = `Save ${what}${part}${results.unsaved ? (results.restored ? ' from last time' : '') : ' again'}`;
  els.saveResult.classList.toggle('primary', results.unsaved);
  results.share = canShare(file);
  els.downloadResult.hidden = !results.share;
  els.discardResult.hidden = !results.restored;
  els.retryUpload.hidden = !results.unsaved || !results.uploads.length;
  els.uploadResult.hidden = !results.unsaved || !results.entries;
}

/** @param {import('./lib/share.js').Photo[]} photos @param {boolean} complete whether they are all there is to save */
function setShare(photos, complete = false) {
  state.share = canSharePhotos(photos.slice(0, 1)) ? { photos, groups: shareGroups(photos), next: 0, complete } : null;
  updateShare();
  updateResults();
}

function updateShare() {
  const { share } = state;
  els.share.hidden = !share;
  if (!share) return;
  const { from, photos } = share.groups[share.next];
  const total = share.photos.length;
  const to = from + photos.length - 1;
  if (total === 1) els.share.textContent = 'Share photo';
  else if (photos.length === total) els.share.textContent = `Share ${total} photos`;
  else els.share.textContent = `Share ${photos.length > 1 ? `photos ${from} to ${to}` : `photo ${from}`} of ${total}`;
}

async function viewSaved() {
  try {
    const file = await pickSavedPhoto(state.savedDir);
    const url = URL.createObjectURL(file);
    if (!window.open(url)) setStatus('The browser blocked the new tab. Allow pop-ups for this page, then try again.', true);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    if (e?.name !== 'AbortError') setStatus(`Cannot open the folder: ${errorText(e)}`, true);
  }
}

/** Must call sharePhotos() straight from the tap. */
async function shareResult() {
  const { share } = state;
  const { photos } = share.groups[share.next];
  try {
    await sharePhotos(photos);
  } catch (e) {
    if (e?.name !== 'AbortError') setStatus(`Could not open the share menu (${errorText(e)}).`, true);
    return;
  }
  if (state.share !== share) return;
  setStatus(photos.length === 1 ? `Shared ${photos[0].name}.` : `Shared ${photos.length} photos.`);
  share.next = (share.next + 1) % share.groups.length;
  updateShare();
  if (share.next) return;
  // The menu does not say what was picked. On iPhone and iPad it is also how Save works, so there it counts as saved.
  if (isIOS && share.complete && state.results?.unsaved) {
    state.results.next = state.results.files.length - 1;
    resultSaved();
    dropStoredResults();
  }
  if (!state.results?.unsaved) closeSheet();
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
      closeSheet();
    }
  } catch (e) {
    if (e?.name !== 'AbortError') setStatus(`Could not open the share menu (${errorText(e)}). Use Download instead.`, true);
  }
}

/** Uploads finished photos that were kept here to save. */
async function uploadResult() {
  const { results } = state;
  setStatus('Uploading...');
  const target = new SafePlaceTarget(ZIP_NAME, els.overwrite.checked);
  let count = 0;
  for (const { name, data, type } of results.entries) {
    const { kept } = await target.save(name, new Blob([data], { type }));
    if (!kept) count++;
  }
  if (state.results !== results) return;
  if (count < results.entries.length) {
    setStatus(`${count} of ${results.entries.length} uploaded; the rest: ${target.problem || 'cut off'}. Everything is still here to save.`, true);
    return;
  }
  results.next = results.files.length - 1;
  resultSaved();
  await dropStoredResults();
  closeSheet();
  setStatus(`Saved ${plural(count, 'photo')} to Safe Place.`);
}

function discardResult() {
  dropStoredResults();
  setShare([]);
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
  setStatus(`The last ${job.settings.ai ? 'AI run' : 'run'} ${stop || 'was cut off'}. The finished part is still here.`);
}

/** Puts the interrupted run's photos and settings back, then carries on. */
async function resumeRun() {
  const { job } = state;
  const { params, format, quality, frame, titles, edits, ai } = job.settings;
  if (ai && !state.manifest) {
    setStatus('The AI model list is still loading. Try again in a moment.', true);
    return;
  }
  if (state.items.length) clearItems();
  forgetCleared();
  els.frame.value = frame?.kind ?? 'none';
  if (frame) setThickness(frame.kind, frame.width);
  els.textLocation.value = frame?.text?.location ?? '';
  for (const key of PHOTO_TEXTS) {
    const text = frame?.text?.[key] ?? null;
    $(`show-${key}`).checked = text !== null;
    if (text !== null) $(`text-${key}`).value = text;
  }
  updateFrame();
  els.format.value = format;
  els.quality.value = quality;
  const [choice, level] = (ai?.mode ?? 'off').split('-');
  els.aiChoices.find((radio) => radio.value === choice).checked = true;
  if (level) els.aiLevel.value = level;
  if (ai) {
    if (choice === 'upscale') els.aiScale.value = String(ai.scale);
    els.aiStrength.value = String(Math.round(ai.strength * 100));
    els.aiVersion.value = versionById(ai.versionId).id;
  }
  addFiles(job.photos.map(({ file }) => file));
  for (const item of state.items) {
    item.jobIndex = job.photos.find(({ file }) => file === item.file).index;
    item.title = titles?.[item.jobIndex] ?? '';
    item.edit = edits?.[item.jobIndex] ?? null;
    // Runs stored by older versions have one set of values for all photos.
    const own = Array.isArray(params) ? params[item.jobIndex] : params;
    item.look = { ...newLook(), ...(own.auto ? { auto: true } : { params: { ...own } }) };
  }
  showLook();
  state.history.reset(takeSnapshot());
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
  const keptPhotos = (kept.length && state.share?.photos) || [];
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

  // As they are now: photos can be edited while the run goes on.
  const looks = new Map(items.map((item) => [item, jobParams(item.look)]));
  const options = { type: els.format.value, quality: Number(els.quality.value) };
  const frame = frameSettings();
  const titles = new Map(items.map((item) => [item, item.title]));
  const edits = new Map(items.map((item) => [item, isPlain(item.edit) ? null : item.edit]));
  const savedKeys = new Map(items.map((item) => [item, settingsKey(item)]));
  const useAi = aiChoice() !== 'off' && Boolean(state.manifest);
  const ai = useAi ? aiSettings() : null;
  const notes = new Set();
  let done = 0;
  let saved = 0;
  let failed = 0;
  let cancelled = 0;
  /** Photos that are not done as far as a later page is concerned. */
  let toResume = items.length;

  const pile = canSharePhotos([{ name: 'photo.jpg', type: options.type }]) ? new SharePile() : null;
  els.showFailed.hidden = true;
  state.savedDir = null;
  setShare([]);
  setResults(null);
  setJob(null);
  if (isMobile) zoomOut(); // frees the full-size photo
  if (state.cropping) showSection('adjust');
  state.sheetClosed = false;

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
      if (isIOS) {
        items.forEach((item, index) => {
          item.jobIndex = index;
        });
        setStatus('Preparing...');
        const settings = { params: [...looks.values()], format: options.type, quality: els.quality.value, frame, titles: items.map((item) => item.title), edits: items.map((item) => edits.get(item)), ai: ai && { mode: ai.mode, scale: ai.scale, strength: ai.strength, versionId: ai.version.id } };
        // Without room to store the photos the run still works; it just cannot continue after a reload.
        await saveJob(settings, items.map((item) => item.file)).catch(() => dropJob());
      }
    }
    if (inSections) startRecord(backendLabel(aiInfo), aiInfo);
    const startedAt = performance.now();
    setStatus(`Processing ${plural(items.length, 'photo')}${how}...`);

    // With AI on, and always on iPhone and iPad, few photos are in flight so images do not pile up in memory.
    const limit = isIOS || (useAi && isMobile) ? 1 : useAi ? 2 : items.length;
    await forEachLimited(items, limit, async (item) => {
      try {
        if (state.cancelRequested) throw Object.assign(new Error('cancelled'), { name: 'CancelError' });
        let result;
        item.exif ??= await readExif(item.file);
        const output = { ...options, frame: frameFor(frame, titles.get(item), item.exif) };
        if (useAi) {
          const adjusted = await runner.run(
            { file: item.file, params: looks.get(item), options: { ...options, edit: edits.get(item), output: 'bitmap', maxPixels: aiInputLimit(ai, frame) } },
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
          if (result.resized || (isMobile && adjusted.resized)) notes.add(`some photos were reduced before AI to keep results under ${megapixels(aiOutputLimit(frame))} MP`);
          else if (adjusted.resized) notes.add("some photos were downscaled to fit this device's limits");
        } else {
          result = await runner.run({ file: item.file, params: looks.get(item), options: { ...output, edit: edits.get(item) } }, () => setItemStatus(item, 'working'));
          if (result.resized) notes.add("some photos were downscaled to fit this device's limits");
        }
        setItemStatus(item, 'saving');
        const { name, kept: waits, stored } = await target.save(outputName(item.file.name, result.blob.type, item.exif.camera), result.blob, result.crc, isIOS ? photoKeys(item.jobIndex) : []);
        if (isIOS && (stored || !waits)) {
          if (!stored) await finishPhoto(item.jobIndex);
          toResume--;
        }
        if (!target.entries) await pile?.add(name, result.blob, savesOnTap).catch(() => {});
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
        if (inSections) state.ai.retryGpu();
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
    if (target instanceof FolderTarget && saved) state.savedDir = state.outputDir;
    const finished = target.entries ?? pile?.photos ?? [];
    // Sharing only some of the finished photos would look like all of them.
    const allThere = finished.length >= items.length - failed - cancelled;
    setShare(allThere ? [...keptPhotos, ...finished] : [], (!kept.length || keptPhotos.length > 0) && (!before || Boolean(target.entries)));
    if (failedUploads) parts.push(`${failedUploads} could not be uploaded (${target.problem || 'cut off'}) and ${failedUploads === 1 ? 'is' : 'are'} kept here`);
    if (isIOS) {
      // A page that is being reloaded does not get past this wait, so its unfinished photos stay stored.
      if (toResume > cancelled) await new Promise((resolve) => setTimeout(resolve, 500));
      await dropJob();
    }
    if (cancelled) parts.push(`${cancelled} cancelled`);
    parts.push(...notes);
    setStatus(`${parts.join('; ')}.`, allFailed || failedUploads > 0);
    // Not with photos from before or in a ZIP: those are not all in entries.
    if (state.results && !kept.length && target instanceof ZipTarget && !before) {
      state.results.entries = target.entries;
      updateResults();
    }
    els.showFailed.hidden = failed === 0;
    els.showFailed.textContent = `${failed} failed: show why`;
    updateSheet();
  } catch (e) {
    setResults(kept, false, keptUploads);
    setShare(keptPhotos, true);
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
function aiInputLimit(ai, frame) {
  return isMobile ? aiOutputLimit(frame) / ai.scale ** 2 : undefined;
}

/** On phones a thick frame leaves less of Safari's canvas for the photo. Counts with text, which some photos may not have. */
function aiOutputLimit(frame) {
  if (!isMobile || !frame) return MAX_OUTPUT_PIXELS;
  const { area } = frameGrowth({ ...frame, lines: [{ text: 'x' }] });
  return Math.min(MAX_OUTPUT_PIXELS, SAFE_CANVAS_AREA / area);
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
  updateInfoName();
  strengthRuler.show();
  els.stage.classList.toggle('can-try', !els.aiTry.disabled);
  if (!on) return;

  const lightOption = els.aiLevel.querySelector('option[value="light"]');
  lightOption.disabled = !hasVariant(versionById(els.aiVersion.value), 'light');
  if (lightOption.disabled) els.aiLevel.value = 'strong';

  const ai = aiSettings();
  els.aiAbout.textContent += ` The preview shows the sliders only; ${isMobile ? 'tap' : 'click'} a spot in it to try AI there.`;
  const notes = [];
  if (isMobile) {
    els.aiAbout.textContent += ` On this phone, photos above ${megapixels(aiInputLimit(ai, frameSettings()))} MP are reduced first so results stay under ${megapixels(aiOutputLimit(frameSettings()))} MP.`;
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
  const active = Boolean(overlap) && openLook().params[overlap.slider] > 0;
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
  const { file, edit, look } = state.selected;
  const { zoom } = state;
  const { plan } = state.renderer;
  const point = at ?? (zoom ? { x: (zoom.area.x + zoom.area.w / 2) / plan.width, y: (zoom.area.y + zoom.area.h / 2) / plan.height } : state.tryPoint);
  const ai = aiSettings();
  const params = jobParams(look);
  state.trying = true;
  updateQueueUi();
  let before;
  try {
    let info = await loadAi(ai);
    setStatus(`Trying ${ai.label} on ${file.name}...`);
    state.runner ??= createRunner();
    const runner = await state.runner;
    const { bitmap, width, height } = await runner.run({ file, params, options: { edit, output: 'bitmap', maxPixels: aiInputLimit(ai, frameSettings()) } });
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
  showLook();
  prefetchNewVersion(state.manifest);
  updateOffline().catch(() => {}); // without storage the section stays hidden
}

// ---- Offline use ----

const roundMb = (bytes) => Math.max(1, Math.round(bytes / 1e6));

/** Shows whether every AI mode works offline with the chosen model. */
async function updateOffline() {
  if (!canGoOffline || els.offlineGet.disabled) return;
  const missing = await missingFiles(versionById(els.aiVersion.value));
  els.offlineGet.hidden = !missing.length;
  // Safari keeps the storage of a Home Screen app apart, and may clear that of a tab.
  const inTab = isIOS && !navigator.standalone;
  const parts = missing.length
    ? [`Editing already works offline. This adds every AI mode: ${roundMb(totalBytes(missing))} MB.`]
    : ['Ready offline, with every AI mode. Safe Place still needs internet.'];
  if (inTab) parts.push(missing.length ? 'First tap Share, then Add to Home Screen, and download from that icon: Safari may delete what a tab has stored.' : 'Safari may delete this after a week without a visit. The Home Screen app keeps it longer, but needs its own download.');
  els.offlineNote.textContent = parts.join(' ');
  els.offline.hidden = false;
}

async function getOffline() {
  els.offlineGet.disabled = true;
  let problem = '';
  try {
    const missing = await missingFiles(versionById(els.aiVersion.value));
    const total = roundMb(totalBytes(missing));
    const show = (done) => {
      els.offlineNote.textContent = `Downloading: ${Math.round(done / 1e6)} of ${total} MB. Keep the app open.`;
    };
    show(0);
    await storeFiles(missing, show);
  } catch (e) {
    problem = `The download stopped (${errorText(e)}). Tap again to carry on. `;
  }
  els.offlineGet.disabled = false;
  await updateOffline().catch(() => {});
  if (problem) els.offlineNote.textContent = problem + els.offlineNote.textContent;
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

// The dialogs hold parts of the form on phones.
const forms = [els.controls, els.moreDialog, els.textDialog];
for (const form of forms) {
  form.addEventListener('input', ({ target }) => {
    if (sliders.includes(target)) {
      openLook().auto = false;
      delete state.dialsOff[target.id];
      slidersChanged(true);
      return;
    }
    if (target === els.straighten) changeEdit({ angle: Number(target.value) }, true);
    updateOutputs();
    refreshSaved(target.type === 'range' || target.type === 'text');
  });
}
for (const slider of sliders) {
  onTaps(slider.closest('.control'), {
    double: () => {
      openLook().auto = false;
      resetSlider(slider);
      slidersChanged();
    },
  });
}
els.controls.addEventListener('submit', (event) => event.preventDefault());

els.reset.addEventListener('click', () => {
  if (state.selected) state.selected.edit = null;
  if (state.zoom) zoomOut();
  showEdit();
  applyFilter(DEFAULT_PARAMS);
  els.moreDialog.close();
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
// The message about it is behind the dialog on phones.
els.openGallery.addEventListener('click', () => {
  els.moreDialog.close();
  withSafePlace(showGallery);
});
els.sync.addEventListener('click', () => {
  els.moreDialog.close();
  withSafePlace(syncSettings);
});
els.uploadResult.addEventListener('click', () => withSafePlace(uploadResult));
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
for (const radio of els.aiChoices) radio.addEventListener('change', showLook);
els.auto.addEventListener('click', startAuto);
els.useOnAll.addEventListener('click', useOnAll);
els.saveStyle.addEventListener('click', openStyleDialog);
els.deleteStyle.addEventListener('click', deleteStyle);
els.styleName.addEventListener('input', updateStyleHint);
els.styleForm.addEventListener('submit', saveStyle);
els.styleCancel.addEventListener('click', () => els.styleDialog.close());
els.frame.addEventListener('change', tickDetails);
els.frame.addEventListener('change', updateFrame);
els.frameWidth.addEventListener('input', () => {
  setThickness(els.frame.value, els.frameWidth.value);
  updateFrame();
});
for (const control of [els.frame, els.frameWidth]) {
  control.addEventListener('change', rememberFrame);
  control.addEventListener('change', updateAiUi); // names the size limit, which depends on the frame
}
els.frameWidth.addEventListener('change', drawTiles);
els.frameFields.addEventListener('input', (event) => {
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
const watchSize = new ResizeObserver(() => {
  if (state.zoom?.area) panBy(0, 0);
  placeCropBox();
});
watchSize.observe(els.stage);
watchSize.observe(els.preview);

// Swiping sideways over the photo, or beside it, shows the next one. The photo follows the finger.
let swipe = null;
els.stage.addEventListener('pointerdown', (event) => {
  swipe = null;
  if (event.pointerType !== 'touch' || !event.isPrimary || state.zoom || state.cropping || state.trying || state.items.length < 2) return;
  if (event.target.closest('button')) return;
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, on: false };
});
els.stage.addEventListener('pointermove', (event) => {
  if (swipe?.id !== event.pointerId) return;
  swipe.dx = event.clientX - swipe.x;
  if (!swipe.on) {
    if (Math.abs(swipe.dx) < 8) return;
    if (Math.abs(event.clientY - swipe.y) > Math.abs(swipe.dx)) {
      swipe = null;
      return;
    }
    swipe.on = true;
    drag = { moved: true }; // no tap for AI or zoom at the end
    els.stage.setPointerCapture(event.pointerId);
  }
  const atEnd = !state.items[state.items.indexOf(state.selected) - Math.sign(swipe.dx)];
  els.preview.style.transform = `translateX(${atEnd ? swipe.dx / 4 : swipe.dx}px)`;
});
for (const type of ['pointerup', 'pointercancel']) {
  els.stage.addEventListener(type, (event) => {
    if (swipe?.id !== event.pointerId) return;
    const { dx, on } = swipe;
    swipe = null;
    els.preview.style.transform = '';
    if (on && type === 'pointerup' && Math.abs(dx) > SWIPE_PX) stepPhoto(dx < 0 ? 1 : -1);
  });
}
els.previous.addEventListener('click', () => stepPhoto(-1));
els.next.addEventListener('click', () => stepPhoto(1));

window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  const typing = event.target.closest?.('input[type="text"], textarea');
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y') && !typing) {
    event.preventDefault();
    travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
  } else if ((key === 'arrowleft' || key === 'arrowright') && !state.zoom && !state.cropping && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.closest?.('input, select, [role="slider"]')) {
    stepPhoto(key === 'arrowright' ? 1 : -1);
  }
});
els.undo.addEventListener('click', () => travel('undo'));
els.redo.addEventListener('click', () => travel('redo'));

$('turn-left').addEventListener('click', () => changeEdit(turnEdit(selectedEdit(), -1)));
$('turn-right').addEventListener('click', () => changeEdit(turnEdit(selectedEdit(), 1)));
els.shapes.addEventListener('click', (event) => {
  const shape = event.target.dataset.shape;
  if (shape && state.selected?.size) setShape(shape, photoIsWide());
});
els.flipShape.addEventListener('click', () => setShape(selectedEdit().shape, !selectedEdit().wide));
els.cropReset.addEventListener('click', () => changeEdit(NO_EDIT));

els.dials.addEventListener('click', (event) => {
  const dial = event.target.closest('.dial');
  if (dial) tapDial(dial.dataset.slider);
});
els.original.addEventListener('click', () => applyFilter(DEFAULT_PARAMS));
for (const button of [els.closePhotos, els.photoCount]) button.addEventListener('click', goHome);
els.backToEditor.addEventListener('click', openEditor);
els.more.addEventListener('click', () => els.moreDialog.showModal());
els.editText.addEventListener('click', () => els.textDialog.showModal());
els.done.addEventListener('click', tapDone);
els.editMore.addEventListener('click', () => {
  hideMessage();
  closeSheet();
});
els.status.addEventListener('click', () => {
  if (phoneLayout.matches && document.body.classList.contains('has-photos') && !document.body.classList.contains('finishing')) setStatus('');
});
els.queue.addEventListener('click', (event) => {
  if (state.home && event.target.closest('.item')) openEditor();
});
for (const button of document.querySelectorAll('.add-more')) {
  button.addEventListener('click', () => {
    button.closest('dialog')?.close();
    els.addPhotos.click();
  });
}
$('add-folder-more').addEventListener('click', () => {
  els.moreDialog.close();
  els.addFolder.click();
});
phoneLayout.addEventListener('change', arrange);
els.aiVersion.addEventListener('change', () => {
  saveVersionChoice(els.aiVersion.value, state.manifest);
  state.ai.info = null;
  updateAiUi();
  updateOffline().catch(() => {});
});
els.offlineGet.addEventListener('click', getOffline);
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
els.share.addEventListener('click', shareResult);
els.viewSaved.addEventListener('click', viewSaved);
els.downloadResult.addEventListener('click', downloadResult);
els.discardResult.addEventListener('click', discardResult);
els.showFailed.addEventListener('click', () => {
  if (phoneLayout.matches) goHome();
  const item = state.items.find((i) => i.status === 'failed');
  item?.button.parentElement.scrollIntoView({ block: 'center' });
  item?.button.focus();
});
els.tabs.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-show]');
  if (tab) showSection(tab.dataset.show);
});
// After the per-control handlers, which may adjust other AI fields.
for (const form of forms) form.addEventListener('change', () => refreshSaved());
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
listFrames();
chooseDial(state.dial);
straightenRuler.use(els.straighten, { label: 'Straighten', ticks: 30, major: 5, describe: degrees });
strengthRuler.use(els.aiStrength, { label: 'AI strength', ticks: 18, major: 6, describe: (value) => `${value}%` });
thicknessRuler.use(els.frameWidth, { label: 'Border thickness', ticks: 30, major: 10, describe: (value) => `${value}%` });
arrange();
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
restoreResults(ZIP_NAME).then((target) => {
  if (!target || state.running || state.results) return;
  setResults(target.files, true);
  setShare(target.entries, true);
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
