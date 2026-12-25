import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

globalThis.navigator ??= { userAgent: '' }; // Node 20 has none
const { filesFor, totalBytes } = await import('../site/lib/offline.js');

const site = new URL('../site/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('models/manifest.json', site), 'utf8'));
const DEVICES = {
  iphone: { gpu: true, f16: true, ios: true },
  'iphone without f16': { gpu: true, f16: false, ios: true },
  'iphone without GPU': { gpu: false, f16: false, ios: true },
  desktop: { gpu: true, f16: true, ios: false },
  'desktop without f16': { gpu: true, f16: false, ios: false },
  'desktop without GPU': { gpu: false, f16: false, ios: false },
};

test('every offline file exists with the size it is checked against, and is listed once', () => {
  for (const version of manifest.versions) {
    for (const [name, device] of Object.entries(DEVICES)) {
      const files = filesFor(version, device);
      assert.equal(new Set(files.map((f) => f.path)).size, files.length, name);
      for (const { path, bytes } of files) assert.equal(statSync(new URL(path, site)).size, bytes, path);
    }
  }
});

test('iPhones get their GPU models, and the CPU runtime and models to fall back to', () => {
  const paths = filesFor(manifest.versions[0], DEVICES.iphone).map((f) => f.path);
  for (const part of ['main', 'finer', 'light']) {
    const files = part === 'main' ? manifest.versions[0].files : manifest.versions[0].variants[part];
    assert.ok(paths.includes(`models/${files.webgpu.path}`) && paths.includes(`models/${files.wasm.path}`), part);
  }
  assert.ok(!paths.some((p) => p.includes('asyncify')), 'Safari runs out of memory on that build');
});

test('the AI worker uses the same runtime folder', () => {
  const dir = filesFor(manifest.versions[0], DEVICES.desktop).at(-1).path.replace(/[^/]+$/, '');
  assert.ok(readFileSync(new URL('workers/ai.worker.js', site), 'utf8').includes(dir));
});

test('the download is as large as the README says', () => {
  const mb = (name) => Math.round(totalBytes(filesFor(manifest.versions[0], DEVICES[name])) / 1e6);
  assert.equal(mb('iphone'), 37);
  assert.deepEqual(['desktop', 'desktop without f16', 'desktop without GPU'].map(mb), [36, 43, 30]);
});
