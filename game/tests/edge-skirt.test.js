import assert from 'node:assert/strict';
import test from 'node:test';
import {tileEdgeSkirt} from '../src/edge-skirt.js';

// REPORT.md section 36: a strip along the tile square where its ground and the base differ, spanning both signs.
const square = [0, 0, 100, 100];
const quads = arrays => arrays ? arrays.positions.length / 18 : 0;
const heights = arrays => { const y = []; for (let i = 1; i < arrays.positions.length; i += 3) y.push(arrays.positions[i]); return y; };

test('no strip where the tile ground meets the base', () => {
  assert.equal(tileEdgeSkirt(square, () => 3, () => 3.1), null);
});

test('a tile above the base gets a strip from below the base up to the tile on every edge', () => {
  const arrays = tileEdgeSkirt(square, () => 10, () => 4, {step: 10});
  assert.equal(quads(arrays), 40);
  const y = heights(arrays);
  assert.equal(Math.min(...y), 3);
  assert.equal(Math.max(...y), 10);
  // Each vertex names the points 25 m beyond and 10 m within its edge, for the base-mask clip.
  assert.equal(arrays.beyond.length, arrays.positions.length / 3 * 2);
  assert.deepEqual([...arrays.beyond.slice(0, 2)], [5, -25]);
  assert.deepEqual([...arrays.within.slice(0, 2)], [5, 10]);
});

test('a tile below the base gets a strip from below the tile up to the base', () => {
  const y = heights(tileEdgeSkirt(square, () => -21, () => -5, {step: 50}));
  assert.equal(Math.min(...y), -22);
  assert.equal(Math.max(...y), -5);
});

test('edges over water and outside the base are left open', () => {
  const wet = tileEdgeSkirt(square, () => 10, () => 4, {step: 10, wetAt: x => x < 50});
  assert.equal(quads(wet), 40 - 5 - 10 - 5);
  assert.equal(quads(tileEdgeSkirt(square, () => 10, (x, z) => z > 50 ? null : 4, {step: 10})), 10 + 5 + 5);
});

test('positions are relative to the tile origin', () => {
  const arrays = tileEdgeSkirt([1000, 0, 1500, 500], () => 2, () => 0, {step: 500, origin: [1000, 0]});
  assert.deepEqual([...arrays.positions.slice(0, 3)], [0, -1, 0]);
});

test('an HLOD parent closes only the edges of its leaves', () => {
  const arrays = tileEdgeSkirt([0, 0, 200, 200], () => 10, () => 4, {step: 10, grounds: [[0, 0, 100, 100]]});
  assert.equal(quads(arrays), 20);
});
