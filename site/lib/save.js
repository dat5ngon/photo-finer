import { savesOnTap } from './device.js';
import { ZipBuilder } from './zip.js';

export const canPickFolder = typeof globalThis.showDirectoryPicker === 'function';

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };
const DB_NAME = 'photo-finer';
const STORE = 'kv';
const FOLDER_KEY = 'outputDir';
const RESULT_PREFIX = 'result:';
const resultRange = () => IDBKeyRange.bound(RESULT_PREFIX, `${RESULT_PREFIX}~`);

export function extensionFor(type) {
  return EXTENSIONS[type] ?? 'img';
}

/** "My photo.HEIC" -> "My_photo-enhanced.jpg"; keeps names safe for every file system. */
export function outputName(originalName, type) {
  const base = originalName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 100) || 'photo';
  return `${base}-enhanced.${extensionFor(type)}`;
}

function withSuffix(name, n) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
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

function withStore(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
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
    this.label = `folder "${dir.name}"`;
  }

  /** Writes are serialized so two results with the same name cannot both claim it. */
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
    return finalName;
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

/** Deletes the results kept on this device for recovery. */
export async function dropStoredResults() {
  if (savesOnTap) await withStore('readwrite', (store) => store.delete(resultRange())).catch(() => {});
}

/** Files from a run that ended in a page reload before they were saved, as ZipTarget.files; empty if none. */
export async function restoreResults(baseName) {
  if (!savesOnTap) return [];
  try {
    const entries = await withStore('readonly', (store) => store.getAll(resultRange()));
    const target = new ZipTarget(baseName);
    for (const entry of entries) target.collect(entry);
    await target.finish();
    return target.files;
  } catch {
    return [];
  }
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
 * Collects results as ZIP parts; a batch of one stays a plain photo. Downloads them at the end, or with
 * savesOnTap leaves them in `files` as { name, make } for the user to save, where make() returns a new Blob.
 */
export class ZipTarget {
  savesOnTap = savesOnTap;
  files = [];
  #baseName;
  #zip = new ZipBuilder();
  #names = new Set();
  #first = null;
  #partsSaved = 0;
  #stored = 0;

  constructor(baseName) {
    this.#baseName = baseName;
    this.label = 'ZIP download';
  }

  async save(name, blob, crc) {
    let finalName = name;
    for (let n = 1; this.#names.has(finalName); n++) finalName = withSuffix(name, n);
    this.#names.add(finalName);
    // A copy in page memory: Safari may drop a blob made in a worker, but not this.
    let data = blob;
    if (savesOnTap) {
      try {
        data = new Uint8Array(await blob.arrayBuffer());
      } catch {
        throw new Error('the browser lost the finished photo, probably because memory ran low. Try a smaller size or fewer photos');
      }
    }
    const entry = { name: finalName, data, type: blob.type, crc };
    this.collect(entry);
    if (savesOnTap) {
      // Safari may reload the page when memory runs low; the copy on this device survives that.
      const key = RESULT_PREFIX + String(this.#stored++).padStart(6, '0');
      await withStore('readwrite', (store) => store.put(entry, key)).catch(() => {});
    }
    return finalName;
  }

  collect({ name, data, type, crc }) {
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
    if (savesOnTap) this.files.push({ name, make });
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
