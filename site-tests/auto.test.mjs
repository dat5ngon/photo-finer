// Run: node --test site-tests/auto.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { measureDetail, measureTone, suggest, withoutDetail } from '../site/lib/auto.js';

function picture(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([...color(x, y), 255], (y * width + x) * 4);
  }
  return { data, width, height };
}

/** Repeatable noise with the given standard deviation in 0..255 levels. */
function noiseSource(sigma) {
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return () => sigma * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
}

const GOOD = { low: 0.02, middle: 0.45, high: 0.97, chroma: 0.25, noise: 0.003, sharpness: 0.7 };

test('leaves a good photo alone', () => {
  assert.deepEqual(suggest(GOOD), { exposure: 0, contrast: 0, saturation: 0, sharpen: 0, denoise: 0 });
});

test('brightens a dark photo, but not one whose highlights are already full', () => {
  assert.ok(suggest({ ...GOOD, middle: 0.2, high: 0.55 }).exposure > 0.5);
  assert.equal(suggest({ ...GOOD, middle: 0.1, high: 0.99 }).exposure, 0);
});

test('adds contrast to a flat photo and color to a dull one', () => {
  assert.ok(suggest({ ...GOOD, low: 0.25, high: 0.75 }).contrast > 0.2);
  assert.ok(suggest({ ...GOOD, chroma: 0.08 }).saturation > 0.1);
});

test('keeps black and white photos black and white', () => {
  const { chroma } = measureTone(picture(32, 32, (x) => [x * 8, x * 8, x * 8]));
  assert.equal(chroma, 0);
  assert.equal(suggest({ ...GOOD, chroma }).saturation, 0);
});

test('measures noise and denoises instead of sharpening', () => {
  const noise = noiseSource(0.05 * 255);
  const detail = measureDetail([picture(192, 192, () => {
    const v = 128 + noise();
    return [v, v, v];
  })]);
  assert.ok(Math.abs(detail.noise - 0.05) < 0.01, `measured ${detail.noise}`);
  const params = suggest({ ...GOOD, ...detail, sharpness: 0.2 });
  assert.ok(params.denoise > 0.2);
  assert.equal(params.sharpen, 0);
});

test('sharpens soft edges only', () => {
  const edges = (softness) => measureDetail([picture(192, 192, (x) => {
    const v = 128 + 80 * Math.tanh(((x % 32) - 15.5) / softness) * ((x >> 5) % 2 ? 1 : -1);
    return [v, v, v];
  })]).sharpness;
  assert.equal(suggest({ ...GOOD, sharpness: edges(0.1) }).sharpen, 0);
  assert.ok(suggest({ ...GOOD, sharpness: edges(3) }).sharpen > 0.2);
});

test('handles tiny, blank and transparent pictures', () => {
  const tiny = picture(1, 1, () => [128, 128, 128]);
  const clear = { data: new Uint8ClampedArray(64), width: 4, height: 4 };
  for (const p of [tiny, clear]) {
    for (const v of Object.values(suggest({ ...measureTone(p), ...measureDetail([p]) }))) assert.ok(Number.isFinite(v));
  }
});

test('with AI on sets only light and color', () => {
  assert.deepEqual(withoutDetail({ exposure: 0.5, contrast: 0.1, saturation: 0.1, sharpen: 0.4, denoise: 0.3 }), { exposure: 0.5, contrast: 0.1, saturation: 0.1, sharpen: 0, denoise: 0 });
});
