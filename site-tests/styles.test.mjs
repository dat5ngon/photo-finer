// Run: node --test site-tests/styles.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanStyles, findStyle, MAX_NAME, putStyle, sameParams } from '../site/lib/styles.js';

const DEFAULTS = { exposure: 0, contrast: 0 };

test('adds a style, and replaces one with the same name in its place', () => {
  let styles = putStyle([], ' Warm ', { exposure: 1, contrast: 0 });
  styles = putStyle(styles, 'Flat', { exposure: 0, contrast: -0.2 });
  styles = putStyle(styles, 'warm', { exposure: 0.5, contrast: 0 });
  assert.deepEqual(styles.map((s) => s.name), ['warm', 'Flat']);
  assert.equal(findStyle(styles, 'WARM').params.exposure, 0.5);
});

test('drops damaged entries and fills in missing sliders', () => {
  assert.deepEqual(cleanStyles('x', DEFAULTS), []);
  assert.deepEqual(cleanStyles([null, { name: 5 }, { name: ' ' }, { name: 'a', params: { exposure: 1, contrast: 'x', other: 2 } }, { name: 'A' }], DEFAULTS), [
    { name: 'a', params: { exposure: 1, contrast: 0 } },
  ]);
  assert.equal(cleanStyles([{ name: 'n'.repeat(99), params: {} }], DEFAULTS)[0].name.length, MAX_NAME);
});

test('compares slider values', () => {
  assert.ok(sameParams(DEFAULTS, { exposure: 0, contrast: 0 }));
  assert.ok(!sameParams(DEFAULTS, { exposure: 0, contrast: 0.01 }));
});
