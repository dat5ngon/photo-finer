// Run: node --test site-tests/frame.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_AREA_GROWTH, MAX_EDGE_GROWTH, placeInFrame } from '../site/lib/frame.js';

test('without a frame the photo fills the canvas', () => {
  for (const frame of [null, undefined, { kind: 'none', width: 'wide' }]) {
    assert.deepEqual(placeInFrame(400, 300, frame), { width: 400, height: 300, x: 0, y: 0, color: null });
  }
});

test('puts an even border around the photo, wider at the bottom for instant photos', () => {
  assert.deepEqual(placeInFrame(400, 300, { kind: 'white', width: 'medium' }), { width: 430, height: 330, x: 15, y: 15, color: '#ffffff' });
  assert.deepEqual(placeInFrame(400, 300, { kind: 'instant', width: 'wide' }), { width: 430, height: 363, x: 15, y: 15, color: '#f8f6f0' });
});

test('every frame stays within the growth limits', () => {
  for (const [w, h] of [[3464, 3464], [4032, 3024], [3024, 4032], [9000, 1000], [1, 1]]) {
    for (const kind of ['white', 'black', 'instant']) {
      for (const width of ['thin', 'medium', 'wide']) {
        const p = placeInFrame(w, h, { kind, width });
        assert.ok(p.width * p.height <= w * h * MAX_AREA_GROWTH);
        assert.ok(p.width <= w * MAX_EDGE_GROWTH && p.height <= h * MAX_EDGE_GROWTH);
      }
    }
  }
});
