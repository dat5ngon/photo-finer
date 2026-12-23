import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readLayers } from '../site/lib/gpu-model.js';

const model = (name) => new Uint8Array(readFileSync(new URL(`../site/models/v2/${name}.onnx`, import.meta.url)));

test('reads every layer of the published models', () => {
  for (const [name, f16] of [['finer.webgpu', true], ['finer.wasm', false]]) {
    const read = readLayers(model(name));
    assert.equal(read.f16, f16);
    assert.equal(read.layers.length, 34);
    assert.equal(read.layers[0].weight.length, 64 * 3 * 9);
    assert.equal(read.layers[33].weight.length, 48 * 64 * 9);
    assert.equal(read.layers[33].slope, null);
  }
});

test('refuses a damaged model file', () => {
  assert.throws(() => readLayers(model('finer.wasm').subarray(0, 1_000_000)));
  assert.throws(() => readLayers(new Uint8Array(100)));
});
