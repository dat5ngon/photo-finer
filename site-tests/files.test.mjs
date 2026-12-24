import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

globalThis.navigator ??= { userAgent: '' }; // Node 20 has none
const { outputName } = await import('../site/lib/save.js');

const site = new URL('../site/', import.meta.url);

test('the Service Worker lists every app file, and each exists', () => {
  const listed = readFileSync(new URL('sw.js', site), 'utf8').match(/APP_FILES = \[([^]*?)\]/)[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
  for (const path of listed) assert.ok(existsSync(new URL(path, site)), `${path} is listed but missing`);
  const scripts = ['lib', 'gl', 'shaders', 'workers'].flatMap((dir) => readdirSync(new URL(`${dir}/`, site)).map((name) => `${dir}/${name}`));
  for (const path of ['app.js', 'style.css', ...scripts]) assert.ok(listed.includes(path), `${path} would be missing offline`);
});

test('saved names keep letters of any language and drop unsafe characters', () => {
  assert.equal(outputName('My photo.HEIC', 'image/jpeg'), 'My_photo-enhanced.jpg');
  assert.equal(outputName('\u1ea2nh c\u01b0\u1edbi.jpg', 'image/webp'), '\u1ea2nh_c\u01b0\u1edbi-enhanced.webp');
  assert.equal(outputName('a/b\\c:d*?.png', 'image/jpeg'), 'a_b_c_d_-enhanced.jpg');
  assert.equal(outputName(`${'x'.repeat(300)}.jpg`, 'image/jpeg').length, 60 + '-enhanced.jpg'.length);
});

test('the camera model goes first when it is known', () => {
  assert.equal(outputName('IMG_0001.JPG', 'image/jpeg', 'iPhone SE (3rd generation)'), 'iPhone-SE-3rd-generation_IMG_0001-enhanced.jpg');
  assert.equal(outputName('IMG_0001.JPG', 'image/jpeg', 'SONY ILCE-7M4'), 'SONY-ILCE-7M4_IMG_0001-enhanced.jpg');
  assert.equal(outputName('IMG_0001.JPG', 'image/jpeg', ' ../ '), 'IMG_0001-enhanced.jpg');
  assert.equal(outputName('IMG_0001.JPG', 'image/jpeg', undefined), 'IMG_0001-enhanced.jpg');
});
