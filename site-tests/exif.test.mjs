// Run: node --test site-tests/exif.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { captionLines } from '../site/lib/caption.js';
import { parseExif, readExif } from '../site/lib/exif.js';

/** A JPEG start with an EXIF block. Tags: [number, type, value]; type 2 is text, 3 a number, 5 a fraction. */
export function jpegWithExif(main, exif, little = true) {
  const bytes = new Uint8Array(2048);
  const tiff = new DataView(bytes.buffer, 12);
  let free = 600;
  const directory = (start, tags) => {
    tiff.setUint16(start, tags.length, little);
    tags.forEach(([tag, type, value], i) => {
      const at = start + 2 + i * 12;
      tiff.setUint16(at, tag, little);
      tiff.setUint16(at + 2, type, little);
      const text = type === 2 ? new TextEncoder().encode(`${value}\0`) : null;
      tiff.setUint32(at + 4, text ? text.length : 1, little);
      if (type === 3) tiff.setUint16(at + 8, value, little);
      else if (type === 4) tiff.setUint32(at + 8, value, little);
      else if (text && text.length <= 4) bytes.set(text, 12 + at + 8);
      else {
        tiff.setUint32(at + 8, free, little);
        if (text) bytes.set(text, 12 + free);
        else value.forEach((v, k) => tiff.setUint32(free + 4 * k, v, little));
        free += text ? text.length + 1 : 8;
      }
    });
  };
  const head = new DataView(bytes.buffer);
  head.setUint16(0, 0xffd8);
  head.setUint16(2, 0xffe1);
  head.setUint16(4, 2042);
  bytes.set([0x45, 0x78, 0x69, 0x66, 0, 0], 6);
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little);
  directory(8, [...main, [0x8769, 4, 300]]);
  directory(300, exif);
  return bytes;
}

const PHONE = [[[0x010f, 2, 'Apple'], [0x0110, 2, 'iPhone SE (3rd generation)'], [0x013b, 2, 'Nguyễn An']],
  [[0x829a, 5, [1, 120]], [0x829d, 5, [18, 10]], [0x8827, 3, 50], [0x9003, 2, '2026:12:03 10:15:00'], [0x920a, 5, [399, 100]], [0xa405, 3, 28], [0xa434, 2, 'iPhone SE back camera']]];

test('reads camera, lens, settings and date in both byte orders', () => {
  for (const little of [true, false]) {
    assert.deepEqual(parseExif(jpegWithExif(...PHONE, little).buffer), {
      author: 'Nguyễn An',
      camera: 'iPhone SE (3rd generation)',
      lens: 'iPhone SE back camera',
      settings: '28 mm  f/1.8  1/120 s  ISO 50',
      date: 'Dec 3, 2026',
    });
  }
});

test('adds the brand only when the model does not say it', () => {
  const camera = (make, model) => parseExif(jpegWithExif([[0x010f, 2, make], [0x0110, 2, model]], []).buffer).camera;
  assert.equal(camera('NIKON CORPORATION', 'NIKON D750'), 'NIKON D750');
  assert.equal(camera('SONY', 'ILCE-7M4'), 'SONY ILCE-7M4');
  assert.equal(camera('LG', 'G8'), 'LG G8');
});

test('gives nothing for other files, missing data and damaged data', async () => {
  const good = jpegWithExif(...PHONE);
  assert.deepEqual(await readExif(new Blob([good.slice(0, 200)])), {});
  assert.deepEqual(await readExif(new Blob(['hello'])), {});
  assert.deepEqual(await readExif(new Blob([])), {});
  assert.deepEqual(parseExif(jpegWithExif([], [[0x829a, 5, [1, 0]], [0x9003, 2, '0000:00:00 00:00:00']]).buffer), {});
});

test('builds caption lines from typed text and the photo', () => {
  const none = { location: '', author: null, camera: null, lens: null, settings: null, date: null };
  const exif = { author: 'Exif Name', camera: 'X100', lens: '23 mm', settings: 'f/2', date: 'Dec 3, 2026' };
  const lines = (text, title = '') => captionLines({ ...none, ...text }, title, exif).map((l) => l.text);
  assert.deepEqual(lines({}), []);
  assert.deepEqual(lines({ author: 'An', camera: '', settings: '', date: '' }, ' Dawn '), ['Dawn', 'An', 'X100', 'f/2  \u00b7  Dec 3, 2026']);
  assert.deepEqual(lines({ location: 'Hanoi', author: 'An', camera: 'Leica', lens: '' }), ['An  \u00b7  Hanoi', 'Leica  \u00b7  23 mm']);
  assert.deepEqual(lines({ author: '', date: '2025' }), ['Exif Name', '2025']);
  assert.deepEqual(captionLines({ ...none, camera: '', lens: '' }, '', {}), []);
});

test('lays camera details out in columns or as a card', () => {
  const text = { location: '', author: null, camera: '', lens: '', settings: '', date: '' };
  const exif = { camera: 'iPhone SE', lens: 'iPhone SE back camera', settings: '28 mm', date: 'Dec 3, 2026' };
  const lines = (layout, title = '', from = exif) => captionLines(text, title, from, layout).map((l) => `${l.right ? '>' : ''}${l.title ? '#' : ''}${l.text}`);
  assert.deepEqual(lines('split'), ['#iPhone SE', 'Back camera', '>#28 mm', '>Dec 3, 2026']);
  assert.deepEqual(lines('split', 'Dawn'), ['#Dawn', 'iPhone SE  \u00b7  Back camera', '>#28 mm', '>Dec 3, 2026']);
  assert.deepEqual(lines('split', '', { settings: 'f/2' }), ['>#f/2']);
  assert.deepEqual(lines('left'), ['#iPhone SE', 'Back camera', '28 mm  \u00b7  Dec 3, 2026']);
  assert.deepEqual(lines('left', '', { date: '2026' }), ['#2026']);
  assert.deepEqual(lines('left', '', {}), []);
});
