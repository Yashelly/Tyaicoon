// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {appendOrdinaryBuilding} from '../src/building-fabric.js';
import {computeTile} from '../src/geometry.js';
import {wrapV1} from '../src/tile-build.js';

const block = [[10, 20], [50, 20], [50, 44], [10, 44]];
const units = [[1, 2, 1.4, .8, 0], [-3, 1, 1.6, 1, 30]];
function build(roof_fixtures, {outer = block, holes = [], family = 'panel-balcony', roof = 'flat',
  height_m = 15, roof_plan, ...detail} = {}) {
  const ring = points => points.map(p => new THREE.Vector2(...p));
  const shape = new THREE.Shape(ring(outer));
  shape.holes = holes.map(hole => new THREE.Path(ring(hole)));
  const properties = {height_m, roof_plan, fabric: {family, roof, roof_fixtures}};
  const out = {positions: [], uvs: [], colors: []};
  const part = appendOrdinaryBuilding({id: 'block', properties}, shape, 5, () => 5, out, [6, 4], detail);
  return {...out, part};
}

test('flat roof units share the roof surface batch and preserve the deck and height budget', () => {
  const plain = build();
  const {part, positions, colors, uvs} = build(units);
  assert.equal(plain.part.end - plain.part.surfaceStart, 6 + 54);
  assert.equal(part.end - part.surfaceStart, 6 + 2 * 30);
  assert.equal(part.roofDeckY, plain.part.roofDeckY);
  assert.equal(part.roofFinish, plain.part.roofFinish);
  const start = part.surfaceStart + 6;
  for (const [actual, baseline, stride] of [[positions, plain.positions, 3], [colors, plain.colors, 3], [uvs, plain.uvs, 2]]) {
    assert.deepEqual(actual.slice(0, start * stride), baseline.slice(0, start * stride));
    assert.equal(actual.length, part.end * stride);
    assert.ok(actual.every(Number.isFinite));
  }
  for (const [index, [east, north, width, depth, angle]] of units.entries()) {
    const first = (start + index * 30) * 3;
    const points = Array.from({length: 30}, (_, i) => new THREE.Vector3().fromArray(positions, first + i * 3));
    const [a, b, c] = points.slice(-6);
    const middle = a.clone().lerp(c, .5);
    assert.ok(Math.abs(middle.x - (30 + east)) < 1e-8);
    assert.ok(Math.abs(middle.z + (32 + north)) < 1e-8);
    assert.ok(Math.abs(a.distanceTo(b) - width) < 1e-8);
    assert.ok(Math.abs(b.distanceTo(c) - depth) < 1e-8);
    assert.ok(Math.abs(Math.atan2(a.z - b.z, b.x - a.x) - angle * Math.PI / 180) < 1e-8);
    assert.ok(new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3()).y > .99);
    assert.equal(Math.min(...points.map(p => p.y)), part.roofDeckY);
    assert.ok(a.y > part.roofDeckY && a.y <= 20);
    assert.ok(colors[first] < colors[first + 24 * 3]);
  }
});

test('distance filters each reviewed unit by width and never brings back generic plant', () => {
  for (const [options, count] of [[{dropBelow: 1.6}, 1], [{dropBelow: 2}, 0], [{roofGrid: 4}, 0]]) {
    const {part} = build(units, options);
    assert.equal(part.end - part.surfaceStart, 6 + 30 * count);
    assert.equal(part.roofDeckY, build(undefined, options).part.roofDeckY);
    assert.deepEqual(build([units[0], units[0]], options), build(undefined, options));
  }
});

test('parallel diagonal units can share bounding boxes without overlapping', () => {
  const rows = [[0, 0, 4, .4, 45], [0, 1, 4, .4, 45]];
  const {part} = build(rows, {outer: [...block].reverse()});
  assert.equal(part.end - part.surfaceStart, 6 + 2 * 30);
});

test('roof plans, pitched roofs, short, narrow and ineligible buildings keep their original fittings', () => {
  for (const options of [{roof_plan: {runs: [{rise_m: .45}]}}, {roof: 'gabled', family: 'brick'},
    {height_m: 7}, {outer: [[0, 0], [20, 0], [20, 5], [0, 5]]}, {family: 'service'}]) {
    assert.deepEqual(build([[0, 0, 1, 1, 0]], options), build(undefined, options));
  }
});

test('malformed, overlapping or overhanging groups fall back as a whole', () => {
  const plain = build();
  const grid = Array.from({length: 49}, (_, i) => [i % 7 - 3, Math.floor(i / 7) - 3, .4, .4, 0]);
  assert.equal(build(grid.slice(0, 48)).part.end - plain.part.surfaceStart, 6 + 48 * 30);
  for (const rows of [null, [], {}, grid, [units[0], null], [[0, 0, 1, 1]], [[0, 0, 1, 1, 0, 0]],
    [[0, '0', 1, 1, 0]], [[0, 0, 1, .39, 0]], [[0, 0, 1, 1, Infinity]], [[0, 0, 1, NaN, 0]],
    [[0, 0, 5.1, 1, 0]], [[0, 0, 1, 2, 0]], [units[0], [19, 0, 2, 2, 45]],
    [[0, 0, 4, .4, 45], [0, 0, 4, .4, -45]], [units[0], units[0]]]) {
    assert.deepEqual(build(rows), plain);
  }
});

test('a tile keeps the same material batches and upward normals on the caps for snow', () => {
  function tile(roof_fixtures) {
    const ring = [...block, block[0]].map(([x, y]) => [x / 111320, y / 111132]);
    const feature = {id: 'block', type: 'Feature', geometry: {type: 'Polygon', coordinates: [ring]},
      properties: {height_m: 15, floors: 5, fabric: {family: 'panel-balcony', roof: 'flat', roof_fixtures}}};
    return computeTile(wrapV1({bbox: [0, 0, .001, .001], buildings: {features: [feature]}}));
  }
  const plain = tile(), reviewed = tile(units);
  assert.deepEqual(reviewed.fabric, plain.fabric);
  assert.deepEqual(reviewed.items.map(i => i.material), plain.items.map(i => i.material));
  const roof = scene => scene.items.find(i => i.material === 'fabric:roof');
  assert.equal(roof(reviewed).ends[0] - roof(plain).ends[0], units.length * 10 - 18);
  const {position, normal} = roof(reviewed).geometry.attributes;
  let caps = 0;
  for (let i = 1; i < position.array.length; i += 3) {
    if (position.array[i] > 14.21 && normal.array[i] > .99) caps++;
  }
  assert.equal(caps, units.length * 6);
});

test('units cannot cross a recess or cover courtyard edges even when all corners lie on the roof', () => {
  const rows = [[0, 0, 4, 2, 0]];
  const notch = [...block.slice(0, 3), [31, 44], [31, 32.5], [30.5, 32.5], [30.5, 44], block[3]];
  const courtyard = [[30.5, 31.7], [30.5, 32.3], [31, 32.3], [31, 31.7]];
  const opening = [[26, 28], [26, 36], [34, 36], [34, 28]];
  for (const options of [{outer: notch}, {holes: [courtyard]}, {holes: [opening]}]) {
    const plain = build(undefined, options);
    assert.deepEqual(build(rows, options), plain);
    assert.equal(build([[10, 0, 5, 2, 45]], options).part.end, plain.part.end - 54 + 30);
  }
});
