// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import {appendOrdinaryBuilding} from '../src/building-fabric.js';
import {facadeName, paintFacade, palettes} from '../src/fabric-materials.js';
import {apartmentFinish, apartmentWall} from '../src/contemporary.js';

function block(options = {}, reverse = false, floors = 6) {
  const ring = [[0, 0], [30, 0], [30, 16], [0, 16]].map(p => new THREE.Vector2(...p));
  const shape = new THREE.Shape(reverse ? ring.reverse() : ring);
  shape.holes.push(new THREE.Path([[6, 4], [6, 11], [22, 11], [22, 4]].map(p => new THREE.Vector2(...p))));
  const out = {positions: [], uvs: [], colors: []};
  const properties = {height_m: 3.2 * floors, floors, fabric: {family: 'contemporary', roof: 'flat', wall_color: '#654944'}};
  const part = appendOrdinaryBuilding({id: 'apartments', properties}, shape, 0, () => 0, out, [0, 0], options);
  return {...out, part};
}

test('the contemporary facade stays opt-in and shares the builder palette', () => {
  const source = readFileSync(new URL('../../harness/city_classify.py', import.meta.url), 'utf8');
  const line = /"contemporary": \[([^\]]*)\]/.exec(source);
  assert.deepEqual([...line[1].matchAll(/"(#[0-9a-f]{6})"/g)].map(m => m[1]), palettes.contemporary);
  assert.equal(facadeName({family: 'contemporary'}), 'Contemporary apartment block');
  assert.equal(facadeName({family: 'rendered'}), 'Rendered apartment block');
  assert.ok(apartmentFinish('#654944').masonry);
  assert.ok(!apartmentFinish('#423d39').masonry);
  assert.notEqual(apartmentFinish('#eceef0').accent, apartmentFinish('#e9e4da').accent);
});

test('both footprint windings project decks outward, with a single wall range and a clear courtyard', () => {
  for (const reverse of [false, true]) {
    const {part, positions, uvs, colors} = block({}, reverse);
    assert.equal(part.groundEnd, part.wallEnd);
    assert.equal(positions.length, part.end * 3);
    assert.equal(colors.length, positions.length);
    assert.equal(uvs.length, part.end * 2);
    assert.ok([...positions, ...colors, ...uvs].every(Number.isFinite));
    const sides = new Set();
    for (let i = part.wallEnd; i < part.surfaceStart; i++) {
      const [x, y, z] = positions.slice(i * 3, i * 3 + 3);
      if (y < 3 || y > 18) continue;
      assert.ok(!(x > 6 && x < 22 && z < -4 && z > -11));
      if (x < -1) sides.add('west');
      if (x > 31) sides.add('east');
      if (z > 1) sides.add('south');
      if (z < -17) sides.add('north');
    }
    assert.equal(sides.size, 4);
  }
  assert.deepEqual(block(), block(), 'identical blinds and rails on reload');
});

test('each stack has a door and no apartment bay samples across a material seam', () => {
  for (const [length, exterior, levels, count] of [[30, true, 6, 2], [30, false, 6, 0], [6, true, 6, 0], [30, true, 1, 0]]) {
    const layout = {stacks: []}, us = [];
    const bays = Math.round(length / 3.35);
    apartmentWall(new THREE.Vector2(), new THREE.Vector2(length, 0), length, exterior, bays,
      0, levels * 3, levels, null, (p, y, u) => us.push(u), layout);
    assert.equal(layout.stacks.length, count);
    assert.equal(us.length, bays * 6);
    for (let i = 0; i < bays; i++) {
      const cells = us.slice(i * 6, i * 6 + 6).map(u => Math.floor(u * 3));
      assert.equal(new Set(cells).size, 1);
      const deck = layout.stacks.some(stack => Math.abs(stack.a.x - i * length / bays) < 1e-6);
      assert.equal(cells[0] % 3 === 2, deck);
    }
  }
});

test('parent meshes shed the fittings in stages and keep the original silhouette at distance', () => {
  const near = block(), middle = block({dropBelow: .4}), far = block({dropBelow: 1.6, roofGrid: 6});
  assert.ok(near.part.end > middle.part.end && middle.part.end > far.part.end);
  assert.equal(far.part.wallEnd, 8 * 6);
  assert.equal(far.part.surfaceStart, far.part.wallEnd);
  assert.ok(block({}, false, 1).part.end < middle.part.end);
});

test('night masks keep balcony doors bright and frames and reveals opaque', () => {
  const mask = new Map();
  const points = [[0, 0], [61, 43], [71, 43], [192, 34], [259, 22], [309, 52], [304, 52]];
  paintFacade('contemporary', '#654944', true)({
    createLinearGradient: () => ({addColorStop() {}}),
    fillRect(x, y, w, h) {
      for (const [u, v] of points) if (x <= u && u < x + w && y <= v && v < y + h) mask.set(u, this.fillStyle);
    },
  });
  assert.deepEqual([...mask.values()], ['#000', '#fff', '#000', '#fff', '#000', '#fff', '#000']);
});

test('projecting slab tops keep snow on the upper surface for either winding', () => {
  for (const reverse of [true, false]) {
    const {part, positions, colors} = block({}, reverse);
    const slab = new THREE.Color('#deddd5'), soffit = new THREE.Color('#676565');
    const cnt = [0, 0];
    for (let i = part.wallEnd; i < part.surfaceStart; i += 3) {
      const color = new THREE.Color().fromArray(colors, i * 3);
      if (!color.equals(slab) && !color.equals(soffit)) continue;
      const [a, b, c] = [i, i + 1, i + 2].map(n => new THREE.Vector3().fromArray(positions, n * 3));
      const normal = b.sub(a).cross(c.sub(a)).normalize();
      if (Math.abs(normal.y) < .99) continue;
      const top = color.equals(slab);
      assert.equal(Math.sign(normal.y), top ? 1 : -1);
      cnt[top ? 0 : 1]++;
    }
    assert.ok(cnt[0] > 0 && cnt[0] === cnt[1]);
  }
});

test('an opposite return or a mapped entrance keeps the projecting bay clear', () => {
  function stacks(gap, door) {
    const outline = [[0, 0], [30, 0], [30, 8], [-8, 8], [-8, -gap - 8], [30, -gap - 8], [30, -gap], [0, -gap]].map(p => new THREE.Vector2(...p));
    const sides = outline.map((p, i) => outline[(i + 1) % outline.length].clone().sub(p));
    const layout = {outline, sides, stacks: [], clockwise: false,
      entrances: {overlapsDoor: (edge, length, start, end) => start < door && end > door}};
    apartmentWall(outline[0], outline[1], 30, true, 9, 0, 18, 6, null, () => {}, layout, 0);
    return layout.stacks.length;
  }
  assert.equal(stacks(6), 2);
  assert.equal(stacks(6, .16), 1);
  assert.equal(stacks(2), 0);
});
