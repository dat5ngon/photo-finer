import { isIOS, isMobile, savesOnTap } from './device.js';
import { listPhotos, MAX_UPLOAD_BYTES, savePhoto } from './safe-place.js';
import { keysFrom, paddedKey, withStore } from './store.js';
import { ZipBuilder } from './zip.js';

/** Not on phones: Chrome on Android has the picker too, but there a plain download is simpler than choosing a folder. */
export const canPickFolder = !isMobile && typeof globalThis.showDirectoryPicker === 'function';

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };
const FOLDER_KEY = 'outputDir';
const RESULT_PREFIX = 'result:';

export function extensionFor(type) {
  return EXTENSIONS[type] ?? 'img';
}

/**
 * "My photo.HEIC" -> "My_photo-enhanced.jpg"; keeps letters of any language, and is safe for every file system.
 * The camera model goes first, as cameras number their photos alike: "iPhone-SE_IMG_0001-enhanced.jpg".
 */
export function outputName(originalName, type, camera = '') {
  const base = [...originalName.normalize('NFC').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_')].slice(0, 60).join('') || 'photo';
  const model = [...camera.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')].slice(0, 40).join('').replace(/^-+|-+$/g, '');
  return `${model && `${model}_`}${base}-enhanced.${extensionFor(type)}`;
}

function withSuffix(name, n) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
}

async function bytesOf(blob) {
  try {
    return await blob.arrayBuffer();
  } catch {
    throw new Error('the browser lost the finished photo, probably because memory ran low. Try a smaller size or fewer photos');
  }
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The folder chosen on an earlier visit, or null. */
export async function loadOutputFolder() {
  if (!canPickFolder) return null;
  try {
    return (await withStore('readonly', (store) => store.get(FOLDER_KEY))) ?? null;
  } catch {
    return null;
  }
}

/** Opens the folder picker and remembers the choice. Throws AbortError when the user cancels. */
export async function pickOutputFolder() {
  const dir = await globalThis.showDirectoryPicker({ id: 'enhanced-output', mode: 'readwrite' });
  await withStore('readwrite', (store) => store.put(dir, FOLDER_KEY)).catch(() => {});
  return dir;
}

/**
 * Opens the browser's file window in that folder, as a page cannot open the folder itself. Resolves with the photo
 * the user picks. Call from a click handler; throws AbortError when the user closes the window.
 */
export async function pickSavedPhoto(dir) {
  const [handle] = await globalThis.showOpenFilePicker({ startIn: dir, types: [{ description: 'Photos', accept: { 'image/*': ['.jpg', '.png', '.webp'] } }] });
  return handle.getFile();
}

/** Call from a click handler: the permission prompt needs a user gesture. */
export async function ensureWriteAccess(dir) {
  if (typeof dir.queryPermission !== 'function') return true;
  const opts = { mode: 'readwrite' };
  if ((await dir.queryPermission(opts)) === 'granted') return true;
  return (await dir.requestPermission(opts)) === 'granted';
}

/** Writes each result into a folder as soon as it is ready; never overwrites an existing file. */
export class FolderTarget {
  #dir;
  #chain = Promise.resolve();

  constructor(dir) {
    this.#dir = dir;
  }

  /** For the status line; `count` is like "2 of 3". */
  report(count) {
    return `Saved ${count} to folder "${this.#dir.name}"`;
  }

  /** Writes are serialized so two results with the same name cannot both claim it. Resolves with { name, kept }. */
  save(name, blob) {
    const write = this.#chain.then(() => this.#write(name, blob));
    this.#chain = write.catch(() => {});
    return write;
  }

  async finish() {
    await this.#chain;
  }

  async #write(name, blob) {
    const finalName = await this.#freeName(name);
    const handle = await this.#dir.getFileHandle(finalName, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(blob);
      await writable.close();
    } catch (e) {
      await writable.abort().catch(() => {});
      throw e;
    }
    return { name: finalName, kept: false };
  }

  async #freeName(name) {
    for (let n = 0; n < 1000; n++) {
      const candidate = n === 0 ? name : withSuffix(name, n);
      if (!(await this.#exists(candidate))) return candidate;
    }
    throw new Error(`too many files named like ${name}`);
  }

  async #exists(name) {
    try {
      await this.#dir.getFileHandle(name);
      return true;
    } catch (e) {
      if (e?.name === 'NotFoundError') return false;
      if (e?.name === 'TypeMismatchError') return true; // a folder has that name
      throw e;
    }
  }
}

/** The first free number after the stored results. Their count is not enough: a failed write leaves a gap. */
async function nextResult() {
  const keys = await withStore('readonly', (store) => store.getAllKeys(keysFrom(RESULT_PREFIX)));
  return keys.length ? Number(keys.at(-1).slice(RESULT_PREFIX.length)) + 1 : 0;
}

/** Deletes the results kept on this device for recovery. */
export async function dropStoredResults() {
  if (savesOnTap) await withStore('readwrite', (store) => store.delete(keysFrom(RESULT_PREFIX))).catch(() => {});
}

/** Files from a run that ended in a page reload before they were saved, with their photos: a ZipTarget, or null if none. */
export async function restoreResults(baseName) {
  if (!savesOnTap) return null;
  try {
    const target = new ZipTarget(baseName);
    await target.addStored();
    await target.finish();
    return target.files.length ? target : null;
  } catch {
    return null;
  }
}

function shareData({ name, make }) {
  const blob = make();
  return { files: [new File([blob], name, { type: blob.type })] };
}

/** Whether to offer the share menu for a file: on iPhone and iPad, where it is the way into Photos. */
export function canShare(file) {
  return isIOS && Boolean(navigator.canShare?.(shareData(file)));
}

/** Must run straight from the tap. Throws AbortError when the user closes the menu. */
export async function shareFile(file) {
  await navigator.share(shareData(file));
}

let tapUrl = null;

/** Downloads a finished file from its own bytes, with a fresh link each time so a failed save can be repeated. */
export function downloadFile(file) {
  if (tapUrl) URL.revokeObjectURL(tapUrl);
  tapUrl = URL.createObjectURL(file.make());
  const link = document.createElement('a');
  link.href = tapUrl;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * Collects results as ZIP parts; a batch of one stays a plain photo. Downloads them at the end;
 * `keep` leaves them in `files` as { name, make } for the user to save, where make() returns a new Blob.
 */
export class ZipTarget {
  files = [];
  /** With keep: each result as { name, data, type }; otherwise null. */
  entries;
  #baseName;
  #zip = new ZipBuilder();
  #names = new Set();
  #first = null;
  #partsSaved = 0;
  #stored = 0;

  constructor(baseName, keep = savesOnTap) {
    this.#baseName = baseName;
    this.savesOnTap = keep;
    this.entries = keep ? [] : null;
  }

  /** For the status line, after finish(); `count` is like "2 of 3". */
  report(count) {
    const zips = this.#partsSaved;
    return `Downloaded ${count}${zips > 1 ? ` as ${zips} ZIPs` : zips ? ' as a ZIP' : ''}`;
  }

  /**
   * Resolves with { name, kept, stored }; kept means the user has yet to save it, stored that it survives a page reload.
   * @param {Array<string | IDBKeyRange>} [replaces] stored keys the result makes obsolete, deleted in the same step
   */
  async save(name, blob, crc, replaces = []) {
    let finalName = name;
    for (let n = 1; this.#names.has(finalName); n++) finalName = withSuffix(name, n);
    this.#names.add(finalName);
    // A copy in page memory: Safari may drop a blob made in a worker, but not this.
    let data = blob;
    if (savesOnTap) data = new Uint8Array(await bytesOf(blob));
    const entry = { name: finalName, data, type: blob.type, crc };
    this.collect(entry);
    let stored = false;
    if (savesOnTap) {
      // Safari may reload the page when memory runs low; the copy on this device survives that.
      const key = paddedKey(RESULT_PREFIX, this.#stored++);
      stored = await withStore('readwrite', (store) => {
        for (const old of replaces) store.delete(old);
        return store.put(entry, key);
      }).then(() => true, () => false);
    }
    return { name: finalName, kept: this.savesOnTap, stored };
  }

  /** Takes in the results an interrupted run left on this device; returns how many. */
  async addStored() {
    const entries = await withStore('readonly', (store) => store.getAll(keysFrom(RESULT_PREFIX)));
    for (const entry of entries) {
      this.#names.add(entry.name);
      this.collect(entry);
    }
    this.#stored = await nextResult();
    return entries.length;
  }

  /** Leaves earlier results stored on this device and adds to them, for files the user has not saved yet. */
  async keepStored() {
    const entries = await withStore('readonly', (store) => store.getAll(keysFrom(RESULT_PREFIX))).catch(() => []);
    for (const entry of entries) this.#names.add(entry.name);
    this.#stored = await nextResult().catch(() => 0);
  }

  collect({ name, data, type, crc }) {
    if (this.savesOnTap) this.entries.push({ name, data, type });
    if (!this.#zip.fits(data.size ?? data.byteLength)) this.#flush();
    this.#zip.add(name, data, crc);
    this.#first ??= { name, data, type };
  }

  async finish() {
    if (this.#partsSaved === 0 && this.#zip.count === 1) {
      const { name, data, type } = this.#first;
      this.#deliver(name, () => new Blob([data], { type }));
    } else if (this.#zip.count > 0) {
      this.#flush();
    }
    this.#first = null;
  }

  #deliver(name, make) {
    if (this.savesOnTap) this.files.push({ name, make });
    else downloadBlob(make(), name);
  }

  #flush() {
    this.#partsSaved++;
    const suffix = this.#partsSaved > 1 ? `-${this.#partsSaved}` : '';
    const zip = this.#zip;
    this.#deliver(`${this.#baseName}${suffix}.zip`, () => zip.finish());
    this.#zip = new ZipBuilder();
  }
}

/**
 * Uploads each result to Safe Place as soon as it is ready. What cannot be uploaded stays in `files` for the user
 * to save, and retry() uploads it later.
 */
export class SafePlaceTarget {
  savesOnTap = false;
  files = [];
  /** Why the last upload failed. */
  problem = '';
  #kept;
  #overwrite;
  #taken = new Set();
  #listed = false;
  #stopped = false;
  #chain = Promise.resolve();

  /** @param {boolean} overwrite replaces photos of earlier runs; photos of the same run never replace each other */
  constructor(baseName, overwrite) {
    this.#kept = new ZipTarget(baseName, true);
    this.#overwrite = overwrite;
  }

  report(count) {
    return `Saved ${count} to Safe Place`;
  }

  /** How many results wait for retry(). */
  get waiting() {
    return this.#kept.entries.length;
  }

  /** One at a time, so results with the same name get different ones. Like ZipTarget.save(). */
  save(name, blob, crc, replaces) {
    const saving = this.#chain.then(() => this.#save(name, blob, crc, replaces));
    this.#chain = saving.catch(() => {});
    return saving;
  }

  /**
   * Uploads what is waiting. onSaved gets the name it had and the name it got. Throws at the first failure,
   * except for photos that are too large, which stay.
   */
  async retry(onSaved) {
    for (const entry of [...this.#kept.entries]) {
      const bytes = await new Blob([entry.data]).arrayBuffer();
      if (bytes.byteLength > MAX_UPLOAD_BYTES) continue;
      const name = await this.#upload(entry.name, bytes, entry.type);
      this.#kept.entries.splice(this.#kept.entries.indexOf(entry), 1);
      onSaved(entry.name, name);
    }
  }

  addStored() {
    return this.#kept.addStored();
  }

  keepStored() {
    return this.#kept.keepStored();
  }

  async finish() {
    await this.#chain;
    await this.#kept.finish();
    this.files = this.#kept.files.map((file) => ({ ...file, uploadable: true }));
  }

  async #save(name, blob, crc, replaces) {
    const bytes = await bytesOf(blob);
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
      this.problem = `larger than Safe Place's limit of ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`;
    } else if (!this.#stopped) {
      try {
        return { name: await this.#upload(name, bytes, blob.type), kept: false };
      } catch (e) {
        this.problem = e.signedOut ? 'the Safe Place sign-in has ended' : e.message;
        this.#stopped = true; // the rest would wait for the same failure
      }
    }
    return this.#kept.save(name, new Blob([bytes], { type: blob.type }), crc, replaces);
  }

  async #upload(name, bytes, type) {
    if (!this.#overwrite && !this.#listed) {
      for (const photo of await listPhotos()) this.#taken.add(photo.name);
      this.#listed = true;
    }
    let finalName = name;
    for (let n = 1; this.#taken.has(finalName); n++) finalName = withSuffix(name, n);
    await savePhoto(finalName, bytes, type);
    this.#taken.add(finalName);
    return finalName;
  }
}
