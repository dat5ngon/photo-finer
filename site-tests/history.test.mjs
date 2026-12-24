import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditHistory } from '../site/lib/history.js';

const [one, two] = [{}, {}];
const snap = (settings, ...photos) => ({ settings, photos: new Map(photos) });

test('goes back and forward, and a new change drops what was undone', () => {
  const history = new EditHistory();
  assert.equal(history.undo(), null);
  history.reset(snap('a', [one, '']));
  history.note(snap('b', [one, '']));
  history.note(snap('b', [one, 'crop']));
  assert.equal(history.undo().photos.get(one), '');
  assert.equal(history.undo().settings, 'a');
  assert.equal(history.canUndo, false);
  assert.equal(history.redo().settings, 'b');
  history.note(snap('c', [one, '']));
  assert.equal(history.canRedo, false);
  assert.equal(history.undo().settings, 'b');
});

test('the same state and added photos are no steps', () => {
  const history = new EditHistory();
  history.reset(snap('a', [one, '']));
  history.note(snap('a', [one, '']));
  history.note(snap('a', [one, ''], [two, '']));
  assert.equal(history.canUndo, false);
  history.note(snap('a', [one, ''], [two, 'crop']));
  assert.equal(history.undo().photos.get(two), '', 'the added photo goes back too');
});
