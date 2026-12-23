// Run: node --test site-tests/tile.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { downscale, inputSize, mirror, planSections, SECTION_ROW, sharpen, tileCount } from '../site/lib/tile.js';

const near = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

test('downscale keeps flat color, plane order and gradient position', () => {
  const size = 96;
  const plane = size * size;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    data[i] = 0.25;
    data[plane + i] = (i % size) / size;
    data[2 * plane + i] = Math.floor(i / size) / size;
  }
  for (const factor of [2, 4]) {
    const n = size / factor;
    const out = downscale(data, size, factor);
    assert.equal(out.length, 3 * n * n);
    const x = n / 2;
    const y = n / 4 + 3;
    const i = y * n + x;
    near(out[i], 0.25);
    near(out[n * n + i], (x * factor + (factor - 1) / 2) / size);
    near(out[2 * n * n + i], (y * factor + (factor - 1) / 2) / size);
  }
  assert.equal(downscale(data, size, 1), data);
});

test('sharpen leaves flat areas alone and steepens an edge', () => {
  const size = 8;
  const data = new Float32Array(3 * size * size).map((_, i) => (i % size < 4 ? 0.4 : 0.6));
  const out = sharpen(data, size, 0.5);
  const row = 3 * size;
  near(out[row + 1], 0.4);
  assert.ok(out[row + 3] < 0.4 && out[row + 4] > 0.6);
  near(data[row + 3], 0.4);
  assert.equal(sharpen(data, size, 0), data);
});

test('mirror reflects outside indexes and stays in range for tiny images', () => {
  assert.deepEqual([-2, -1, 0, 9, 10, 11].map((i) => mirror(i, 10)), [2, 1, 0, 9, 8, 7]);
  for (let i = -16; i < 20; i++) assert.ok(mirror(i, 3) >= 0 && mirror(i, 3) < 3);
  assert.equal(mirror(-5, 1), 0);
});

test('inputSize caps output pixels and tileCount rounds up', () => {
  assert.deepEqual(inputSize(4000, 3000, 1, 48e6), { width: 4000, height: 3000, resized: false });
  const capped = inputSize(4000, 3000, 4, 48e6);
  assert.ok(capped.resized && capped.width * capped.height * 16 <= 48e6);
  assert.equal(tileCount(257, 256, 256), 2);
});

test('planSections covers every row once, in whole tiles of limited size', () => {
  for (const [w, h, scale] of [[4032, 3024, 1], [1011, 758, 4], [2016, 1512, 2], [90, 50, 1], [16000, 700, 1]]) {
    const sections = planSections(w, h, scale);
    let y = 0;
    for (const s of sections) {
      assert.equal(s.y, y);
      assert.ok(s.y + s.height === h || s.height % SECTION_ROW === 0);
      assert.ok(s.height <= SECTION_ROW || w * s.height * scale * scale * 4 <= 8e6);
      y += s.height;
    }
    assert.equal(y, h);
  }
  for (const tile of [128, 256]) assert.equal(SECTION_ROW % tile, 0);
});
