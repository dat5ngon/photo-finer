// Google Drive through the user's Safe Place app: messages to drive.html, which runs Safe Place's bridge.js.
const PHOTOS = 'photo-finer';
/** Small copies for the gallery, in their own folder so the photo folder holds only photos. */
const THUMBS = 'photo-finer-thumbs';
const SETTINGS_FILE = 'settings.json';
const LOAD_MS = 20_000;
const REPLY_MS = 30_000;
const TRANSFER_MS = 180_000;

/** Safe Place's own limit for one file. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

let framePromise = null;
let lastId = 0;

function loadFrame() {
  framePromise ??= new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.src = 'drive.html';
    frame.title = 'Safe Place connection';
    frame.hidden = true;
    const timer = setTimeout(() => {
      frame.remove();
      framePromise = null;
      reject(new Error('Safe Place did not load'));
    }, LOAD_MS);
    frame.onload = () => {
      clearTimeout(timer);
      resolve(frame);
    };
    document.body.append(frame);
  });
  return framePromise;
}

/** Drops the frame, so the next request loads a fresh one. */
function resetFrame(frame) {
  frame.remove();
  framePromise = null;
}

async function request(action, params = {}, timeout = REPLY_MS) {
  const frame = await loadFrame();
  return new Promise((resolve, reject) => {
    const id = `pf-${++lastId}`;
    const finish = (settle, value) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      settle(value);
    };
    const onMessage = (event) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
      const { data } = event;
      if (data?.type !== 'safeplace-response' || data.id !== id) return;
      if (data.ok) {
        finish(resolve, data);
        return;
      }
      const error = new Error(data.error || 'Safe Place error');
      error.signedOut = /not authenticated|invalid authentication|invalid credentials/i.test(error.message);
      finish(reject, error);
    };
    const timer = setTimeout(() => {
      // Without an answer to a ping, the frame did not get its script, for example offline.
      if (action === 'ping') resetFrame(frame);
      finish(reject, new Error('Safe Place is not responding'));
    }, timeout);
    window.addEventListener('message', onMessage);
    frame.contentWindow.postMessage({ type: 'safeplace-request', id, action, ...params }, location.origin);
  });
}

/** False when the user has to sign in on Safe Place first. Throws when it cannot be reached. */
export async function isSignedIn() {
  try {
    await request('ping', {}, 8000);
    return true;
  } catch (e) {
    if (e.signedOut) return false;
    throw e;
  }
}

/** @returns {Promise<{ name: string, size: number, modifiedTime: string }[]>} newest first */
export async function listPhotos() {
  const { files } = await request('listFiles', { app: PHOTOS });
  return files.filter(({ name }) => /\.(jpe?g|png|webp)$/i.test(name)).sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
}

export async function listThumbs() {
  return (await request('listFiles', { app: THUMBS })).files;
}

async function loadBlob(app, filename) {
  const { bytes, mimeType } = await request('loadFile', { app, filename }, TRANSFER_MS);
  if (!bytes) throw new Error(`${filename} is no longer in Safe Place`);
  return new Blob([bytes], { type: mimeType });
}

/** Replaces a photo with that name. @param {ArrayBuffer} bytes */
export async function savePhoto(filename, bytes, mimeType) {
  await request('saveFile', { app: PHOTOS, filename, bytes, mimeType }, TRANSFER_MS);
}

export const loadPhoto = (filename) => loadBlob(PHOTOS, filename);
export const loadThumb = (filename) => loadBlob(THUMBS, filename);

export async function saveThumb(filename, blob) {
  await request('saveFile', { app: THUMBS, filename, bytes: await blob.arrayBuffer(), mimeType: blob.type }, TRANSFER_MS);
}

/** Moves the photo to the Google Drive trash. */
export async function deletePhoto(filename) {
  await request('deleteFile', { app: PHOTOS, filename });
  await request('deleteFile', { app: THUMBS, filename }).catch(() => {}); // unused without its photo
}

/** The synced settings, or null before the first sync. */
export async function loadSettings() {
  return (await request('load', { app: PHOTOS, filename: SETTINGS_FILE })).data;
}

export async function saveSettings(data) {
  await request('save', { app: PHOTOS, filename: SETTINGS_FILE, data });
}
