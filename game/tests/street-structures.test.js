import assert from 'node:assert/strict';
import test from 'node:test';
import {computeStreetSpace} from '../src/street-space.js';

// Street structures from the harness (docs/SIGNAL-SUPPORTS.md, docs/TROLLEYBUS-WIRES.md, docs/TRANSIT-SWEEP.md):
// signal supports with heads on them, wire spans and poles, a wire pair per direction, filled turn sectors.
const project = point => point;
const flat = () => 0;
const road = (id, coordinates, properties) => ({id, geometry: {type: 'LineString', coordinates},
  properties: {kind: 'road', surface: 'asphalt', width: 7, lanes: 2, ...properties}});
const point = (id, coordinates, properties) => ({id, geometry: {type: 'Point', coordinates}, properties});
const surface = (out, kind) => out.surfaces.find(s => s.kind === kind);
const count = (out, kind) => (out.furniture.find(f => f.kind === kind)?.matrices.length ?? 0) / 16;
const wireOffsets = out => {
  const pos = surface(out, 'wire')?.geometry.attributes.position.array ?? [];
  const z = new Set(); for (let i = 2; i < pos.length; i += 3) z.add(Math.round(pos[i] * 100) / 100);
  return [...z].sort((a, b) => a - b);
};

test('a wired way keeps its centre pair without directions, and gets a pair per direction with them', () => {
  const plain = computeStreetSpace([road('w', [[-20, 0], [20, 0]], {trolleyWire: true})], project, flat);
  assert.deepEqual(wireOffsets(plain), [-0.35, -0.29, 0.29, 0.35]);
  const both = computeStreetSpace([road('w', [[-20, 0], [20, 0]], {trolleyWire: true, trolleyWireDirections: ['forward', 'backward']})], project, flat);
  assert.equal(wireOffsets(both).length, 8);  // two pairs, one over each direction's lane
  const forward = wireOffsets(computeStreetSpace([road('w', [[-20, 0], [20, 0]], {trolleyWire: true, trolleyWireDirections: ['forward']})], project, flat));
  const backward = wireOffsets(computeStreetSpace([road('w', [[-20, 0], [20, 0]], {trolleyWire: true, trolleyWireDirections: ['backward']})], project, flat));
  assert.equal(forward.length, 4);
  assert.ok(Math.sign(forward[0]) === -Math.sign(backward[0]) && Math.abs(forward[0]) > 1, `${forward} ${backward}`);
});

test('a head on a support loses its own pole; the support draws one pole and its arm; parents keep poles at level 1', () => {
  const features = [
    point('s', [5, 5], {kind: 'signalSupport', supportId: '{A}', height_m: 6, colour: 'RAL 9004 matt', armEnd: [5, 0]}),
    point('h1', [5, 5], {kind: 'signal', purpose: 'Vehicle', supportId: '{A}', mount: 'shaft', stackIndex: 1, bearing: 90}),
    point('h2', [5, 1], {kind: 'signal', purpose: 'Vehicle', supportId: '{A}', mount: 'arm', bearing: 90}),
    point('h3', [9, 9], {kind: 'signal', purpose: 'Pedestrian', bearing: 0}),
  ];
  const out = computeStreetSpace(features, project, flat);
  assert.equal(count(out, 'poleBlack'), 2);  // the shaft and the arm
  assert.equal(count(out, 'pole'), 1);       // the head without a support keeps its own
  assert.equal(count(out, 'signalCase'), 3);
  const cases = out.furniture.find(f => f.kind === 'signalCase').matrices;
  const ys = [13, 29].map(i => cases[i]);    // y of the shaft head (stack 1) and the arm head
  assert.ok(Math.abs(ys[0] - (0.62 + 6 - 0.6 - 1)) < 1e-6 && Math.abs(ys[1] - (0.62 + 6 - 0.75)) < 1e-6, ys.join());
  const l1 = computeStreetSpace(features, project, flat, new Map(), {dropBelow: 0.5});
  assert.equal(count(l1, 'poleBlack'), 2);
  const l2 = computeStreetSpace(features, project, flat, new Map(), {dropBelow: 1});
  assert.equal(count(l2, 'poleBlack'), 0);
});

test('spans draw a cross wire between their anchors and poles where freestanding; parents drop the cross wire', () => {
  const features = [
    {id: 'span', geometry: {type: 'LineString', coordinates: [[0, -6], [0, 6]]}, properties: {kind: 'wireSpan', wireHeight_m: 5.6,
      anchors: [{side: 'left', type: 'freestanding pole', height_m: 8.5}, {side: 'right', type: 'facade rosette', height_m: 7}]}},
    point('pole', [0, -6], {kind: 'wirePole', height_m: 8.5}),
  ];
  const out = computeStreetSpace(features, project, flat);
  assert.equal(surface(out, 'wire').geometry.attributes.position.count, 12);  // two quads: anchor to middle to anchor
  assert.equal(count(out, 'pole'), 1);
  const l1 = computeStreetSpace(features, project, flat, new Map(), {dropBelow: 0.5});
  assert.equal(surface(l1, 'wire'), undefined);
  assert.equal(count(l1, 'pole'), 1);
});

test('a turn sector is paved as carriageway with a kerb only where its edge leaves the mapped roads', () => {
  const ring = [];
  for (let i = 0; i <= 8; i++) { const a = i / 8 * Math.PI / 2; ring.push([20 * Math.cos(a), 20 * Math.sin(a)]); }
  for (let i = 8; i >= 0; i--) { const a = i / 8 * Math.PI / 2; ring.push([12 * Math.cos(a), 12 * Math.sin(a)]); }
  ring.push(ring[0]);
  const sector = {id: 'turn-sector', geometry: {type: 'Polygon', coordinates: [ring]},
    properties: {kind: 'transitSweep', turnCentre: [0, 0], outerRadius_m: 20, innerRadius_m: 12}};
  const alone = computeStreetSpace([sector], project, flat);
  assert.equal(surface(alone, 'asphalt').geometry.attributes.position.count, 16 * 3);  // 18 points, 16 triangles
  assert.equal(alone.stats.transitSweep, 1);
  // A wide road over the outer arc: the kerb stays off it, along the inner arc only.
  const withRoad = computeStreetSpace([sector, {id: 'r', geometry: {type: 'LineString', coordinates: [[0, 40], [40, 0]]},
    properties: {kind: 'road', surface: 'asphalt', width: 30, lanes: 4}}], project, flat);
  const kerb = surface(withRoad, 'kerb')?.geometry.attributes.position.array ?? [];
  const radii = []; for (let i = 0; i < kerb.length; i += 3) radii.push(Math.hypot(kerb[i], kerb[i + 2]));
  assert.ok(radii.length > 0 && radii.every(r => r < 17), radii.slice(0, 6).join());
});
