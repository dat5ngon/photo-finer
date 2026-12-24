// Run: node --test site-tests/share.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shareGroups, SharePile } from '../site/lib/share.js';

const MB = 1024 * 1024;
const photos = (...sizes) => sizes.map((size, i) => ({ name: `${i}.jpg`, data: { size }, type: 'image/jpeg' }));
const shape = (list) => shareGroups(list).map((group) => [group.from, group.photos.length]);

test('groups photos by count and size, and keeps their order', () => {
  assert.deepEqual(shape([]), []);
  assert.deepEqual(shape(photos(MB, MB, MB)), [[1, 3]]);
  assert.deepEqual(shape(photos(...Array(24).fill(MB))), [[1, 10], [11, 10], [21, 4]]);
  assert.deepEqual(shape(photos(30 * MB, 20 * MB, MB, 60 * MB, MB)), [[1, 2], [3, 1], [4, 1], [5, 1]]);
});

test('counts photos kept as bytes too', () => {
  const data = new Uint8Array(30 * MB);
  assert.deepEqual(shape([{ name: 'a', data }, { name: 'b', data }]), [[1, 1], [2, 1]]);
});

test('keeps nothing of a run that is too large', async () => {
  const pile = new SharePile();
  const blob = { size: 80e6, type: 'image/jpeg' };
  await pile.add('a.jpg', blob, false);
  assert.equal(pile.photos.length, 1);
  await pile.add('b.jpg', blob, false);
  await pile.add('c.jpg', { size: 1, type: 'image/jpeg' }, false);
  assert.equal(pile.photos.length, 0);
});
