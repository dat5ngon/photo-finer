// Finished photos for the device's share menu: always the photos themselves, never a ZIP.

/** Chrome refuses more than this in one share, so larger batches go in groups. */
const MAX_FILES = 10;
const MAX_BYTES = 50 * 1024 * 1024;
/** Photos that are saved already are kept in memory only for sharing, so a run larger than this cannot be shared. */
const MAX_KEPT_BYTES = 150e6;

/** @typedef {{ name: string, data: Blob | Uint8Array, type: string }} Photo */

const sizeOf = ({ data }) => data.size ?? data.byteLength;

/** Whether this browser has a share menu that takes such photos. */
export function canSharePhotos(photos) {
  const samples = photos.map(({ name, type }) => new File(['x'], name, { type }));
  return samples.length > 0 && Boolean(navigator.canShare?.({ files: samples }));
}

/** Collects photos during a run, for targets that do not keep them. */
export class SharePile {
  /** @type {Photo[]} */
  photos = [];
  #bytes = 0;

  /** @param {boolean} copy into page memory: Safari may drop a blob made in a worker */
  async add(name, blob, copy) {
    this.#bytes += blob.size;
    if (this.#bytes > MAX_KEPT_BYTES) {
      this.photos = [];
      return;
    }
    const data = copy ? new Uint8Array(await blob.arrayBuffer()) : blob;
    if (this.#bytes <= MAX_KEPT_BYTES) this.photos.push({ name, data, type: blob.type });
  }
}

/** Splits photos into groups that fit in one share, as { from, photos }. A photo over the limit gets its own. */
export function shareGroups(photos) {
  const groups = [];
  let bytes = 0;
  for (const [index, photo] of photos.entries()) {
    const size = sizeOf(photo);
    const group = groups.at(-1);
    if (group && group.photos.length < MAX_FILES && bytes + size <= MAX_BYTES) {
      group.photos.push(photo);
      bytes += size;
    } else {
      groups.push({ from: index + 1, photos: [photo] });
      bytes = size;
    }
  }
  return groups;
}

/** Must run straight from the tap. Throws AbortError when the user closes the menu. */
export function sharePhotos(photos) {
  return navigator.share({ files: photos.map(({ name, data, type }) => new File([data], name, { type })) });
}
