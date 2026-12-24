// Run: node --test site-tests/sync.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeSettings, readSettings, toFile } from '../site/lib/sync.js';

const DEFAULTS = { exposure: 0 };
const style = (name, exposure, changedAt) => ({ name, params: { exposure }, ...(changedAt && { changedAt }) });
const settings = (styles = [], deleted = [], author = { value: '', at: 0 }) => ({ styles, deleted, author });
const brief = ({ styles }) => styles.map((s) => `${s.name}=${s.params.exposure}`);

test('joins styles of two devices, and the newest change of a name wins whatever its case', () => {
  const merged = mergeSettings(settings([style('Warm', 1, 10), style('Mine', 2, 5)]), settings([style('warm', 3, 20), style('Theirs', 4, 1)]));
  assert.deepEqual(brief(merged), ['warm=3', 'Mine=2', 'Theirs=4']);
  assert.deepEqual(brief(mergeSettings(settings([style('Warm', 1, 30)]), settings([style('warm', 3, 20)]))), ['Warm=1']);
});

test('deletions reach the other device, and saving again after one brings the style back', () => {
  const gone = [{ name: 'warm', at: 20 }];
  const merged = mergeSettings(settings([style('Warm', 1, 10)]), settings([], gone));
  assert.deepEqual(merged.styles, []);
  assert.deepEqual(merged.deleted, gone);
  const back = mergeSettings(settings([style('Warm', 1, 30)]), settings([], gone));
  assert.deepEqual(brief(back), ['Warm=1']);
  assert.deepEqual(back.deleted, []);
});

test('two devices with undated styles end up the same', () => {
  const a = settings([style('Warm', 1)]);
  const b = settings([style('Warm', 2)]);
  const file = mergeSettings(a, readSettings(null, DEFAULTS));
  const onB = mergeSettings(b, file);
  assert.deepEqual(brief(onB), brief(file));
  assert.deepEqual(brief(mergeSettings(file, onB)), brief(file));
});

test('the newest author name wins, and an undated one is not lost to an empty file', () => {
  const author = (value, at) => settings([], [], { value, at });
  assert.equal(mergeSettings(author('Dana', 0), author('', 0)).author.value, 'Dana');
  assert.equal(mergeSettings(author('Dana', 5), author('Kim', 9)).author.value, 'Kim');
  assert.equal(mergeSettings(author('', 12), author('Kim', 9)).author.value, '');
});

test('reads back what it writes, drops damaged data and refuses newer files', () => {
  const full = settings([style('Warm', 1, 10)], [{ name: 'x', at: 3 }], { value: 'Dana', at: 4 });
  assert.deepEqual(readSettings(JSON.parse(JSON.stringify(toFile(full))), DEFAULTS), full);
  assert.deepEqual(readSettings({ styles: 'x', deleted: [null, { name: 1 }], author: 7 }, DEFAULTS), settings());
  assert.throws(() => readSettings({ version: 2 }, DEFAULTS), /newer version/);
});
