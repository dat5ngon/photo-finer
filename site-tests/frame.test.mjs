// Run: node --test site-tests/frame.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { frameGrowth, frameWidth, placeInFrame } from '../site/lib/frame.js';

test('without a frame the photo fills the canvas', () => {
  for (const frame of [null, undefined, { kind: 'none', width: 7.5 }]) {
    assert.deepEqual(placeInFrame(400, 300, frame), { width: 400, height: 300, x: 0, y: 0, band: 0, color: null, ink: null, lines: [] });
  }
});

test('puts an even border around the photo, wider at the bottom for instant photos', () => {
  assert.deepEqual(placeInFrame(400, 300, { kind: 'white', width: 5 }), { width: 430, height: 330, x: 15, y: 15, band: 15, color: '#ffffff', ink: '#2b2b2b', lines: [] });
  assert.deepEqual(placeInFrame(400, 300, { kind: 'instant' }), { width: 430, height: 363, x: 15, y: 15, band: 48, color: '#f8f6f0', ink: '#2b2b2b', lines: [] });
});

test('makes room for text at the bottom', () => {
  const lines = [{ text: 'Dawn', title: true }];
  assert.equal(placeInFrame(400, 300, { kind: 'black', width: 2.5, lines }).band, 48);
  assert.equal(placeInFrame(400, 300, { kind: 'black', width: 2.5, lines: [] }).band, 7);
});

test('an info bar needs details, and leaves the other edges of the photo alone', () => {
  const lines = [{ text: 'X100', title: true }];
  const bar = placeInFrame(400, 300, { kind: 'info-white', lines });
  assert.deepEqual([bar.x, bar.y, bar.width, bar.height, bar.band], [0, 0, 400, 336, 36]);
  assert.equal(placeInFrame(400, 300, { kind: 'info-white', lines: [] }).height, 300);
  assert.deepEqual(['white', 'instant', 'film', 'info-white', 'none'].map((kind) => frameWidth(kind)), [5, 5, 2.5, 0, 0]);
});

test('the thickness is a percentage, and old names still work', () => {
  assert.equal(placeInFrame(400, 300, { kind: 'white', width: 15 }).x, 45);
  assert.deepEqual(['thin', 'medium', 'wide', '8', undefined, 'x', -1].map((width) => frameWidth('black', width)), [2.5, 5, 7.5, 8, 5, 5, 5]);
  assert.equal(frameWidth('white', 0), 0);
  assert.deepEqual([undefined, 'medium', 0, 8].map((width) => frameWidth('info-white', width)), [0, 0, 0, 8]);
  assert.equal(frameWidth('none', 8), 0);
});

test('an info bar can have a border too, and keeps its band', () => {
  const lines = [{ text: 'X100', title: true }];
  const at = (width) => placeInFrame(400, 300, { kind: 'info-black', width, lines });
  assert.deepEqual([at(5).x, at(5).y, at(5).width, at(5).band], [15, 15, 430, 36]);
  assert.equal(at(15).band, 45);
});

test('a thicker instant frame stays heavier at the bottom', () => {
  const p = placeInFrame(400, 300, { kind: 'instant', width: 15 });
  assert.deepEqual([p.x, p.band], [45, 78]);
});

test('no photo grows by more than frameGrowth says, and by at most a third up to the usual thickness', () => {
  for (const kind of ['white', 'black', 'instant', 'info-white', 'info-black', 'museum', 'film']) {
    for (const width of [undefined, 0, 1, 2.5, 5, 7.5, 15]) {
      for (const lines of [[], [{ text: 'Dawn', title: true }]]) {
        const frame = { kind, width, lines };
        const { area, edge } = frameGrowth(frame);
        if (frameWidth(kind, width) <= frameWidth(kind)) assert.ok(area <= 4 / 3);
        for (const [w, h] of [[3464, 3464], [4032, 3024], [3024, 4032], [1010, 1000], [1000, 1010], [9000, 1000], [1, 1]]) {
          const p = placeInFrame(w, h, frame);
          assert.ok(p.width * p.height <= w * h * area * 1.001, `${kind} ${width}`);
          assert.ok(Math.max(p.width, p.height) <= Math.max(w, h) * edge + 1, `${kind} ${width}`);
        }
      }
    }
  }
});
