// Reads the author and camera details from a JPEG's EXIF data. Leaves the GPS position alone on purpose.
const HEAD_BYTES = 256 * 1024;

/** @typedef {{ author?: string, camera?: string, lens?: string, settings?: string, date?: string }} Exif display texts; missing when the photo does not say */

/** @param {Blob} file @returns {Promise<Exif>} */
export async function readExif(file) {
  try {
    return parseExif(await file.slice(0, HEAD_BYTES).arrayBuffer());
  } catch {
    return {}; // damaged or cut off
  }
}

/** @param {ArrayBuffer} buffer the start of a JPEG file @returns {Exif} */
export function parseExif(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return {};
  let at = 2;
  while (at + 10 < view.byteLength && view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    if (marker === 0xda) break; // image data starts
    const length = view.getUint16(at + 2);
    // "Exif" and two zero bytes, then a TIFF structure
    if (marker === 0xe1 && view.getUint32(at + 4) === 0x45786966) return describe(readTags(new DataView(buffer, at + 10)));
    at += 2 + length;
  }
  return {};
}

function readTags(tiff) {
  const little = tiff.getUint16(0) === 0x4949;
  const main = readDirectory(tiff, tiff.getUint32(4, little), little);
  const exif = main.get(0x8769) ? readDirectory(tiff, main.get(0x8769), little) : new Map();
  return {
    author: main.get(0x013b),
    make: main.get(0x010f),
    model: main.get(0x0110),
    exposure: exif.get(0x829a),
    aperture: exif.get(0x829d),
    iso: exif.get(0x8827),
    taken: exif.get(0x9003),
    focal: exif.get(0x920a),
    focal35: exif.get(0xa405),
    lens: exif.get(0xa434),
  };
}

/** Tag numbers and values of one directory: text, whole numbers and fractions only. */
function readDirectory(tiff, start, little) {
  const tags = new Map();
  const count = tiff.getUint16(start, little);
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    const type = tiff.getUint16(entry + 2, little);
    const size = tiff.getUint32(entry + 4, little);
    let value;
    if (type === 2) {
      const from = size > 4 ? tiff.getUint32(entry + 8, little) : entry + 8;
      const bytes = new Uint8Array(tiff.buffer, tiff.byteOffset + from, size);
      value = new TextDecoder().decode(bytes).split('\0')[0].trim();
    } else if (type === 3) value = tiff.getUint16(entry + 8, little);
    else if (type === 4) value = tiff.getUint32(entry + 8, little);
    else if (type === 5) {
      const from = tiff.getUint32(entry + 8, little);
      value = tiff.getUint32(from, little) / tiff.getUint32(from + 4, little);
    }
    if (value) tags.set(tiff.getUint16(entry, little), value);
  }
  return tags;
}

function describe({ author, make = '', model = '', exposure, aperture, iso, taken, focal, focal35, lens }) {
  const brand = make.split(' ')[0];
  const known = !brand || brand === 'Apple' || model.toLowerCase().startsWith(brand.toLowerCase());
  const settings = [
    // Phones report tiny real focal lengths; the 35 mm equivalent is the familiar number.
    Number.isFinite(focal35 ?? focal) && `${Math.round(focal35 ?? focal)} mm`,
    Number.isFinite(aperture) && `f/${Number(aperture.toFixed(1))}`,
    Number.isFinite(exposure) && (exposure < 0.4 ? `1/${Math.round(1 / exposure)} s` : `${Number(exposure.toFixed(1))} s`),
    iso && `ISO ${iso}`,
  ].filter(Boolean);
  const texts = { author, camera: model && (known ? model : `${brand} ${model}`), lens, settings: settings.join('  '), date: dateText(taken) };
  return Object.fromEntries(Object.entries(texts).filter(([, text]) => text));
}

/** "2026:12:23 10:15:00" as "Dec 23, 2026". */
function dateText(taken = '') {
  const [year, month, day] = taken.split(' ')[0].split(':').map(Number);
  const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1];
  return name && day && year ? `${name} ${day}, ${year}` : '';
}
