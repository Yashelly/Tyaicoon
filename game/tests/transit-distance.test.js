// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector3} from 'three';
import {transitDistance} from '../src/transit-street.js';

test('a remote trip skips deck lookup but the rounding margin still gets the exact cutoff', () => {
  const eye = new Vector3(80, 14, -25), position = new Vector3();
  const state = {xy: [0, 0], alignedLane: {deck: 'road'}, boardingLane: {deck: 'platform'}};
  let probes = 0;
  function elevation(xy, x, z, lane) {
    probes++;
    assert.equal(xy, state.xy);
    assert.equal(lane, state.boardingLane ?? state.alignedLane);
    return eye.y;
  }
  const at = (dx, dz, limit = 100) => transitDistance(position, eye, eye.x + dx, eye.z + dz, state, elevation, limit);
  assert.equal(at(-80, -80), null);
  assert.equal(probes, 0);
  assert.equal(at(100.0005, 0), null);
  assert.equal(probes, 1);
  assert.equal(at(60, -80), 100);
  assert.deepEqual(position.toArray(), [140, 14, -105]);
  delete state.boardingLane;
  assert.equal(at(105, 0), null);
  assert.equal(at(105, 0, 110), 105);
  assert.equal(probes, 3);
});

test('a nearer horizontal position on another level cannot take a closer trip’s model slot', () => {
  const eye = new Vector3(0, 20, 0), position = new Vector3();
  const distance = (x, y) => transitDistance(position, eye, x, 0, {xy: [0, 0]}, () => y, 100);
  assert.equal(distance(80, -60), null);
  assert.equal(distance(30, -20), 50);
  assert.equal(distance(45, 20), 45);
  assert.equal(distance(0, 20), 0);
});

test('both visibility radii match the previous 3D test across headings, heights and boundary points', () => {
  const eye = new Vector3(-7200.17, 450.72, 1964.33), position = new Vector3();
  for (const radius of [1000, 1600, 3000]) for (const factor of [1, 1.1]) {
    const limit = radius * factor;
    for (const offset of [-50, -1e-8, 0, 1e-8, .0009, .0011, 10]) {
      for (const dy of [-425, 0, 15]) for (let i = 0; i < 16; ++i) {
        const x = eye.x + Math.cos(i * Math.PI / 8) * (limit + offset);
        const z = eye.z + Math.sin(i * Math.PI / 8) * (limit + offset);
        const y = eye.y + dy;
        const before = new Vector3(x, y, z).distanceTo(eye);
        const actual = transitDistance(position, eye, x, z, {xy: [0, 0]}, () => y, limit);
        assert.equal(actual, before > limit ? null : before);
      }
    }
  }
});
