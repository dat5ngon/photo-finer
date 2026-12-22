// Run: node --test site-tests/view.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { visibleArea } from '../site/lib/view.js';

test('centers on the point and stays inside the image', () => {
  assert.deepEqual(visibleArea(2000, 1500, 900, 600, 4000, 3000), { x: 1550, y: 1200, w: 900, h: 600 });
  assert.deepEqual(visibleArea(0, 0, 900, 600, 4000, 3000), { x: 0, y: 0, w: 900, h: 600 });
  assert.deepEqual(visibleArea(9999, 9999, 900, 600, 4000, 3000), { x: 3100, y: 2400, w: 900, h: 600 });
});

test('shows a small image whole and never returns fractions', () => {
  assert.deepEqual(visibleArea(10, 10, 900, 600, 300, 200), { x: 0, y: 0, w: 300, h: 200 });
  for (const v of Object.values(visibleArea(1000.4, 777.7, 900.9, 601.3, 4000, 3000))) assert.ok(Number.isInteger(v));
});
