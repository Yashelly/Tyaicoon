// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector2} from 'three';
import {panelEntrances} from '../src/panel-entrances.js';

// Inspect the actual fittings in doorway coordinates (x, height, depth).
function porch(family, {levels = 5, sill = .48, storey = 2.894, detailed = true,
                        height = .695, elevation = () => 0, mapped = false} = {}) {
  const wall = [[-8, 0], [8, 0], [8, 12], [-8, 12]].map(p => new Vector2(...p));
  const sides = wall.map((p, i) => wall[(i + 1) % wall.length].clone().sub(p));
  const doors = [[new Vector2(-1.65, 0), new Vector2(1.65, 0), new Vector2(0, -1), 0, 7]];
  const faces = [], draws = [], vertices = [];
  const end = {height, peak: height + Math.max(elevation(-1, 0), elevation(1, 0)), slope: 0, run: 6};
  panelEntrances(doors, {
    family, levels, seed: 1, detailed, elevation, sign: 1, sill, storey, top: sill + levels * storey,
    outline: wall, sides, ordinary: !family.startsWith('panel-'),
    walkEndAt: mapped ? () => end : undefined,
    estimatedWalkAt(index) {
      assert.equal(index, 7);
      assert.equal(mapped, false, 'a real footway has priority');
      return {...end, draw: (depth, half) => draws.push([depth, half])};
    },
    vertex(p, y) {
      vertices.push({x: p.x, y, z: -p.y});
      if (vertices.length === 6) {
        const [a, b, c] = vertices;
        faces.push({a, b, c, width: b.x - a.x});
        vertices.length = 0;
      }
    },
  });
  const door = faces.find(f => Math.abs(f.width - 1.57) < 1e-6);
  const hood = faces.find(f => f.width > 3 && f.c.y > f.a.y);
  return {faces, draws, door, hood};
}

test('a fitted porch stays below the first slab and keeps a two-metre opening', () => {
  for (const [family, sill, storey, thickness] of [
    ['panel-loggia', .27, 2.894, .21], ['panel-loggia', .12, 2.894, .09],
    ['panel-balcony', .282, 2.894, .16], ['panel-renovated', .48, 2.684, .09],
    ['panel', .48, 2.694, .09],
  ]) {
    for (const detailed of [true, false]) {
      const {faces, draws, door, hood} = porch(family, {sill, storey, detailed});
      assert.equal(draws.length, 1, family);
      assert.equal(door.a.y, .695);
      assert.ok(Math.abs(hood.c.y - hood.a.y - thickness) < 1e-6);
      const ceiling = sill + storey - (family === 'panel' ? .12 : 0);
      assert.ok(hood.c.y <= ceiling - .029);
      const step = faces.find(f => f.width > 2 && f.a.y === f.c.y && f.a.y < 1);
      const threshold = step?.a.y ?? door.a.y;
      assert.ok(hood.a.y - threshold >= 2.12);
      assert.ok(door.c.y - threshold >= 2);
      assert.equal(draws[0][1], step ? step.width / 2 : 0);
      if (!detailed) assert.deepEqual(draws, [[0, 0]]);
    }
  }
});

test('insufficient clearance and mapped paths both veto a replacement approach', () => {
  for (const detailed of [true, false]) {
    for (const [family, options] of [
      ['panel-loggia', {sill: -.088, height: .605}],
      ['rendered', {sill: .787, storey: 1.948, height: .605}],
      ['panel-renovated', {sill: .48, storey: 2.684, mapped: true}],
    ]) {
      const {draws, door} = porch(family, {...options, detailed});
      assert.deepEqual(draws, []);
      assert.equal(door.a.y, 0);
    }
  }
});

test('crossfall can remove the landing without displacing the door or adding a wedge', () => {
  const gentle = porch('panel-loggia', {storey: 3.3, elevation: x => .04 * x});
  const steep = porch('panel-loggia', {storey: 3.3, elevation: x => .12 * x});
  assert.deepEqual(gentle.draws, [[1.32, 1.22]]);
  assert.deepEqual(steep.draws, [[0, 0]]);
  assert.deepEqual(steep.door, gentle.door);
  const step = gentle.faces.find(f => f.width > 2 && f.a.y < 1 && f.a.z === 1.32 && f.c.z === 0);
  assert.equal(step.a.y, step.c.y);
  assert.ok(step.a.y > .695 + .04 * 1.22);
});

test('raised stair treads stay level and close to the ground across the full landing width', () => {
  const {faces, draws} = porch('panel-relief', {levels: 9, storey: 3.6, height: .605});
  assert.deepEqual(draws, [[2.06, 1.22]]);
  const treads = faces.filter(f => f.width > 2 && f.a.y === f.c.y && f.a.y < 1);
  assert.deepEqual(treads.map(f => Math.round((f.a.y - .605) * 100)), [36, 24, 12]);
  const front = faces.filter(f => f.width > 2 && f.a.z === 2.06 && f.c.z === 2.06);
  assert.ok(Math.min(...front.map(f => f.a.y)) < 0);
  const uprights = faces.filter(f => Math.abs(f.width - .03) < 1e-6 && f.a.z > 1.24);
  assert.equal(uprights.length, 4);
  for (const {a, c} of uprights) {
    const tread = treads.find(f => f.a.z > a.z && f.c.z < a.z);
    assert.equal(a.y, tread.a.y);
    assert.ok(c.y < treads[0].a.y + .9);
  }
});
