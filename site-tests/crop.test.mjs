import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitShape, moveCrop, NO_EDIT, planEdit, resizeCrop, shapeRatio, SHAPES, tidyCrop, turnEdit } from '../site/lib/crop.js';

/** The photo pixel under a result pixel, from the matrix the shader uses. */
function pixelAt(plan, width, height, x, y) {
  const u = (x + 0.5) / plan.width;
  const v = (y + 0.5) / plan.height;
  const [a, b, , c, d, , e, f] = plan.map;
  return [(a * u + c * v + e) * width - 0.5, (b * u + d * v + f) * height - 0.5].map((n) => Number(n.toFixed(6)) + 0);
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('an untouched photo maps to itself', () => {
  const plan = planEdit(40, 30, null);
  assert.deepEqual([plan.width, plan.height], [40, 30]);
  assert.deepEqual(pixelAt(plan, 40, 30, 7, 11), [7, 11]);
});

test('quarter turns go clockwise and copy whole pixels', () => {
  const corners = { 1: [0, 29], 2: [39, 29], 3: [39, 0] }; // the photo pixel that lands top left
  for (const [turn, corner] of Object.entries(corners)) {
    const plan = planEdit(40, 30, { ...NO_EDIT, turn: Number(turn) });
    assert.deepEqual([plan.width, plan.height], turn % 2 ? [30, 40] : [40, 30]);
    assert.deepEqual(pixelAt(plan, 40, 30, 0, 0), corner, `turn ${turn}`);
  }
});

test('a crop starts and ends on whole pixels, turned or not', () => {
  const crop = { x: 0.251, y: 0.101, w: 0.5, h: 0.4 };
  const plan = planEdit(40, 30, { ...NO_EDIT, crop });
  assert.deepEqual([plan.width, plan.height], [20, 12]);
  assert.deepEqual(pixelAt(plan, 40, 30, 0, 0), [10, 3]);
  const turned = planEdit(40, 30, turnEdit({ ...NO_EDIT, crop }, 1));
  assert.deepEqual([turned.width, turned.height], [12, 20]);
  assert.deepEqual(pixelAt(turned, 40, 30, turned.width - 1, 0), [10, 3], 'the same part of the photo');
});

test('straightening never shows an empty corner and never adds pixels', () => {
  for (const [w, h] of [[4000, 3000], [3000, 4000], [2000, 2000]]) {
    for (const turn of [0, 1, 2, 3]) {
      for (const angle of [-15, -3.2, 0.1, 15]) {
        const plan = planEdit(w, h, { ...NO_EDIT, turn, angle });
        assert.ok(plan.width * plan.height < w * h);
        for (const [x, y] of [[0, 0], [plan.width - 1, 0], [0, plan.height - 1], [plan.width - 1, plan.height - 1]]) {
          const [px, py] = pixelAt(plan, w, h, x, y);
          assert.ok(px >= -1 && py >= -1 && px <= w && py <= h, `${w}x${h} turn ${turn} angle ${angle}: ${px}, ${py}`);
        }
      }
    }
  }
});

test('a positive angle turns the photo clockwise', () => {
  const plan = planEdit(1000, 1000, { ...NO_EDIT, angle: 10 });
  const [, y] = pixelAt(plan, 1000, 1000, plan.width - 1, Math.floor(plan.height / 2));
  assert.ok(y < 499, 'the right side shows what was higher up');
});

test('turning there and back gives the same crop', () => {
  const edit = { ...NO_EDIT, crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };
  const back = turnEdit(turnEdit(edit, 1), -1);
  assert.equal(back.turn, 0);
  for (const key of ['x', 'y', 'w', 'h']) near(back.crop[key], edit.crop[key]);
  let round = edit;
  for (let i = 0; i < 4; i++) round = turnEdit(round, 1);
  for (const key of ['x', 'y', 'w', 'h']) near(round.crop[key], edit.crop[key]);
});

test('shapes keep their ratio in pixels', () => {
  for (const shape of Object.keys(SHAPES).filter((s) => s !== 'free')) {
    for (const wide of [true, false]) {
      for (const turn of [0, 1]) {
        const edit = { ...NO_EDIT, shape, wide, turn };
        const plan = planEdit(6000, 4000, { ...edit, crop: fitShape(shapeRatio(edit, 6000, 4000), null) });
        const long = SHAPES[shape] ?? 1.5;
        assert.ok(Math.abs(plan.width / plan.height - (wide ? long : 1 / long)) < 0.001, `${shape} ${wide} ${turn}`);
      }
    }
  }
  assert.equal(shapeRatio(NO_EDIT, 6000, 4000), 0);
});

test('dragging stays inside the photo and keeps the ratio', () => {
  const start = { x: 0.2, y: 0.3, w: 0.4, h: 0.4 };
  for (const handle of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    for (const ratio of [0, 0.5, 1, 1.7]) {
      const from = ratio ? fitShape(ratio, start) : start;
      for (const [dx, dy] of [[2, 2], [-2, -2], [0.05, -0.1], [-0.1, 0.02]]) {
        const c = resizeCrop(from, handle, dx, dy, ratio);
        assert.ok(c.x > -1e-9 && c.y > -1e-9 && c.x + c.w < 1 + 1e-9 && c.y + c.h < 1 + 1e-9, `${handle} ${ratio} ${JSON.stringify(c)}`);
        assert.ok(c.w > 0.04 && c.h > 0.02);
        if (ratio) near(c.w / c.h, ratio);
      }
    }
  }
  const east = resizeCrop(start, 'e', 0.1, 0.3, 0);
  assert.deepEqual([east.x, east.y, east.h], [0.2, 0.3, 0.4]);
  near(east.w, 0.5);
  assert.deepEqual(moveCrop(start, 5, -5), { x: 0.6, y: 0, w: 0.4, h: 0.4 });
});

test('a crop of everything is no crop', () => {
  assert.equal(tidyCrop({ x: 0, y: 0, w: 1, h: 1 }), null);
  assert.ok(tidyCrop({ x: 0, y: 0, w: 0.9, h: 1 }));
  assert.equal(tidyCrop(null), null);
});
