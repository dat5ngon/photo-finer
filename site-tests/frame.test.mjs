// Run: node --test site-tests/frame.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hasWidths, MAX_AREA_GROWTH, MAX_EDGE_GROWTH, placeInFrame } from '../site/lib/frame.js';

test('without a frame the photo fills the canvas', () => {
  for (const frame of [null, undefined, { kind: 'none', width: 'wide' }]) {
    assert.deepEqual(placeInFrame(400, 300, frame), { width: 400, height: 300, x: 0, y: 0, band: 0, color: null, ink: null, lines: [] });
  }
});

test('puts an even border around the photo, wider at the bottom for instant photos', () => {
  assert.deepEqual(placeInFrame(400, 300, { kind: 'white', width: 'medium' }), { width: 430, height: 330, x: 15, y: 15, band: 15, color: '#ffffff', ink: '#2b2b2b', lines: [] });
  assert.deepEqual(placeInFrame(400, 300, { kind: 'instant', width: 'wide' }), { width: 430, height: 363, x: 15, y: 15, band: 48, color: '#f8f6f0', ink: '#2b2b2b', lines: [] });
});

test('makes room for text at the bottom', () => {
  const lines = [{ text: 'Dawn', title: true }];
  assert.equal(placeInFrame(400, 300, { kind: 'black', width: 'thin', lines }).band, 48);
  assert.equal(placeInFrame(400, 300, { kind: 'black', width: 'thin', lines: [] }).band, 7);
});

test('an info bar needs details, and leaves the other edges of the photo alone', () => {
  const lines = [{ text: 'X100', title: true }];
  const bar = placeInFrame(400, 300, { kind: 'info-white', width: 'medium', lines });
  assert.deepEqual([bar.x, bar.y, bar.width, bar.height, bar.band], [0, 0, 400, 336, 36]);
  assert.equal(placeInFrame(400, 300, { kind: 'info-white', width: 'medium', lines: [] }).height, 300);
  assert.deepEqual(['white', 'instant', 'info-white', 'none'].map(hasWidths), [true, false, false, false]);
});

test('every frame stays within the growth limits', () => {
  for (const [w, h] of [[3464, 3464], [4032, 3024], [3024, 4032], [9000, 1000], [1, 1]]) {
    for (const kind of ['white', 'black', 'instant', 'info-white', 'info-black', 'museum', 'film']) {
      for (const width of ['thin', 'medium', 'wide']) {
        for (const lines of [[], [{ text: 'Dawn', title: true }]]) {
          const p = placeInFrame(w, h, { kind, width, lines });
          assert.ok(p.width * p.height <= w * h * MAX_AREA_GROWTH);
          assert.ok(p.width <= w * MAX_EDGE_GROWTH && p.height <= h * MAX_EDGE_GROWTH);
        }
      }
    }
  }
});
