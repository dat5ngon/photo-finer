// The gallery of photos saved in Safe Place: a grid of small copies, and one photo at a time in full.
import { isMobile } from './device.js';
import { canShare, downloadFile, shareFile } from './save.js';
import { deletePhoto, listPhotos, listThumbs, loadPhoto, loadThumb, saveThumb } from './safe-place.js';

const THUMB_EDGE = 320;
const THUMB_TYPE = 'image/jpeg';
const PARALLEL = isMobile ? 1 : 3;

const $ = (id) => document.getElementById(id);
const els = {
  dialog: $('gallery'),
  title: $('gallery-title'),
  note: $('gallery-note'),
  grid: $('gallery-grid'),
  viewer: $('gallery-viewer'),
  image: $('gallery-image'),
  previous: $('gallery-previous'),
  next: $('gallery-next'),
  save: $('gallery-save'),
  remove: $('gallery-delete'),
  back: $('gallery-back'),
};

/** @type {{ name: string, size: number, modifiedTime: string, button: HTMLButtonElement, image: HTMLImageElement }[]} */
let photos = [];
let thumbTimes = new Map();
let current = null;
let fullUrl = null;
/** The photo in view once it is loaded, as { name, make }. */
let fullFile = null;
/** Changes when the gallery opens or closes, so late answers are ignored. */
let session = 0;
/** The same for the photo in view. */
let view = 0;
let queue = [];
let loading = 0;
let observer = null;

function errorText(e) {
  return e instanceof Error ? e.message : String(e);
}

function note(text, isError = false) {
  els.note.textContent = text;
  els.note.classList.toggle('error', isError);
  els.note.hidden = !text;
}

function showCount() {
  els.title.textContent = `Safe Place gallery (${photos.length})`;
  if (!photos.length) note('No photos yet. Choose Safe Place under "Save to", then process a photo.');
}

/** Shrinks a photo to a small JPEG. */
async function makeThumb(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, THUMB_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const thumb = await new Promise((resolve) => canvas.toBlob(resolve, THUMB_TYPE, 0.8));
    if (!thumb) throw new Error('the browser could not make a small copy');
    return thumb;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The stored small copy, or a new one when it is missing or older than the photo. */
async function thumbFor(photo) {
  const time = thumbTimes.get(photo.name);
  if (time && time >= photo.modifiedTime) return loadThumb(photo.name);
  const thumb = await makeThumb(await loadPhoto(photo.name));
  saveThumb(photo.name, thumb).catch(() => {}); // made again next time
  return thumb;
}

function loadThumbs() {
  while (loading < PARALLEL && queue.length) {
    const photo = queue.shift();
    const opened = session;
    loading++;
    thumbFor(photo)
      .then((blob) => {
        if (opened === session && photos.includes(photo)) photo.image.src = URL.createObjectURL(blob);
      })
      .catch((e) => {
        if (opened === session) photo.button.title = `No preview: ${errorText(e)}`;
      })
      .finally(() => {
        loading--;
        loadThumbs();
      });
  }
}

function addTile(file) {
  const image = document.createElement('img');
  image.alt = '';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = file.name;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gallery-item';
  button.append(image, name);
  const photo = { ...file, button, image };
  button.addEventListener('click', () => show(photo));
  const tile = document.createElement('li');
  tile.append(button);
  els.grid.append(tile);
  return photo;
}

/** Frees the photos in memory. */
function reset() {
  session++;
  observer?.disconnect();
  observer = null;
  queue = [];
  freeFull();
  current = null;
  for (const { image } of photos) if (image.src) URL.revokeObjectURL(image.src);
  photos = [];
  els.grid.replaceChildren();
}

/** Call only when signed in. */
export async function openGallery() {
  reset();
  const opened = session;
  els.title.textContent = 'Safe Place gallery';
  showGrid();
  note('Loading...');
  els.dialog.showModal();
  try {
    const files = await listPhotos();
    const thumbs = files.length ? await listThumbs() : [];
    if (opened !== session) return;
    thumbTimes = new Map(thumbs.map(({ name, modifiedTime }) => [name, modifiedTime]));
    note('');
    photos = files.map(addTile);
    showCount();
    observer = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        queue.push(photos.find(({ button }) => button === target));
      }
      loadThumbs();
    }, { root: els.grid, rootMargin: '200px' });
    for (const { button } of photos) observer.observe(button);
  } catch (e) {
    if (opened === session) note(`Cannot open the gallery: ${errorText(e)}.`, true);
  }
}

function freeFull() {
  view++;
  els.image.removeAttribute('src');
  if (fullUrl) URL.revokeObjectURL(fullUrl);
  fullUrl = null;
  fullFile = null;
  els.save.disabled = true;
}

function showGrid() {
  freeFull();
  els.viewer.hidden = true;
  els.grid.hidden = false;
  note('');
  current?.button.focus();
  current = null;
}

async function show(photo) {
  freeFull();
  const shown = view;
  current = photo;
  els.grid.hidden = true;
  els.viewer.hidden = false;
  const index = photos.indexOf(photo);
  els.previous.disabled = index === 0;
  els.next.disabled = index === photos.length - 1;
  els.image.alt = photo.name;
  if (photo.image.src) els.image.src = photo.image.src; // the small copy until the photo is here
  const about = `${photo.name}, ${(photo.size / 1e6).toFixed(1)} MB, ${new Date(photo.modifiedTime).toLocaleString()}`;
  note(`${about}. Loading...`);
  try {
    const blob = await loadPhoto(photo.name);
    if (shown !== view) return;
    fullUrl = URL.createObjectURL(blob);
    els.image.src = fullUrl;
    fullFile = { name: photo.name, make: () => blob };
    els.save.disabled = false;
    note(about);
  } catch (e) {
    if (shown === view) note(`Cannot load the photo: ${errorText(e)}.`, true);
  }
}

function step(by) {
  const photo = photos[photos.indexOf(current) + by];
  if (photo) show(photo);
}

/** Must call shareFile() straight from the tap. */
async function saveCurrent() {
  const file = fullFile;
  if (!canShare(file)) {
    downloadFile(file);
    return;
  }
  try {
    await shareFile(file);
  } catch (e) {
    if (e?.name === 'AbortError') return;
    downloadFile(file);
  }
}

async function removeCurrent() {
  const photo = current;
  if (!window.confirm(`Delete ${photo.name} from Safe Place? It moves to the Google Drive trash, where you can restore it for 30 days.`)) return;
  const opened = session;
  els.remove.disabled = true;
  try {
    await deletePhoto(photo.name);
    if (opened !== session) return;
    const index = photos.indexOf(photo);
    photos.splice(index, 1);
    queue = queue.filter((other) => other !== photo);
    if (photo.image.src) URL.revokeObjectURL(photo.image.src);
    photo.button.parentElement.remove();
    if (current === photo) {
      const neighbor = photos[Math.min(index, photos.length - 1)];
      if (neighbor) show(neighbor);
      else showGrid();
    }
    showCount();
  } catch (e) {
    if (opened === session) note(`Cannot delete ${photo.name}: ${errorText(e)}.`, true);
  } finally {
    els.remove.disabled = false;
  }
}

els.previous.addEventListener('click', () => step(-1));
els.next.addEventListener('click', () => step(1));
els.back.addEventListener('click', showGrid);
els.save.addEventListener('click', saveCurrent);
els.remove.addEventListener('click', removeCurrent);
els.dialog.addEventListener('keydown', (event) => {
  if (!current) return;
  if (event.key === 'ArrowLeft') step(-1);
  if (event.key === 'ArrowRight') step(1);
});
// Escape goes back to the grid first.
els.dialog.addEventListener('cancel', (event) => {
  if (!current) return;
  event.preventDefault();
  showGrid();
});
// The event comes late: by then the gallery may be open again.
els.dialog.addEventListener('close', () => {
  if (!els.dialog.open) reset();
});
