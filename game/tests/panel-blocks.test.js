// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import {appendOrdinaryBuilding} from '../src/building-fabric.js';
import {facadeName, palettes, paintFacade, wallOf} from '../src/fabric-materials.js';
import {panelBays} from '../src/panel-blocks.js';

const rectangle = [[0, 0], [58, 0], [58, 12], [0, 12]];
const families = Object.keys(panelBays);
function build(family, coords = rectangle, options = {}, floors = 5, holes = [], wall_color = '#c4c0b9') {
  const ring = data => data.map(p => new THREE.Vector2(...p));
  const footprint = new THREE.Shape(ring(coords));
  for (const hole of holes) footprint.holes.push(new THREE.Path(ring(hole)));
  const properties = {height_m: floors * 2.85, floors, fabric: {family, wall_color, roof: 'flat'}};
  const out = {positions: [], uvs: [], colors: []};
  const part = appendOrdinaryBuilding({id:'slab-1', properties}, footprint, 0, () => 0, out, [0,0], options);
  const walls = [];
  for (let i = 0; i < part.wallEnd; i++) walls.push(out.positions.slice(i * 3, i * 3 + 3));
  return {...out, part, walls};
}

test('the three named panel families use the same palettes as the scene builder', () => {
  const source = readFileSync(new URL('../../harness/city_classify.py', import.meta.url), 'utf8');
  assert.equal(families.length, 3);
  assert.equal(facadeName({family:'panel'}), 'Panel apartment block');
  for (const family of families) {
    const row = source.split('\n').find(line => line.includes('"' + family + '": ['));
    assert.deepEqual([...row.matchAll(/"(#[a-f0-9]{6})"/g)].map(m => m[1]), palettes[family]);
    assert.match(facadeName({family}), /Panel block/);
  }
});

test('projecting and recessed bays follow the outer normal in either winding', () => {
  for (const ring of [rectangle, [...rectangle].reverse()]) {
    const early = build('panel-balcony', ring);
    const loggia = build('panel-loggia', ring);
    const relief = build('panel-relief', ring);
    assert.ok(early.walls.some(([x,y,z]) => z > .8 && y > 2));
    assert.ok(early.walls.some(([x,y,z]) => z < -12.8 && y > 2));
    assert.ok(loggia.walls.some(([x,y,z]) => x > 2 && x < 56 && z < -1 && z > -2));
    for (const facade of [loggia, relief]) {
      assert.ok(facade.walls.every(([x,y,z]) => x >= 0 && x <= 58 && z >= -12 && z <= 0));
    }
  }
});

test('window cells stay independent and the same footprint rebuilds identically', () => {
  for (const family of families) {
    const result = build(family);
    assert.deepEqual(build(family), result);
    const {part, positions, uvs, colors} = result;
    assert.equal(part.wallEnd, part.groundEnd);
    assert.equal(part.end * 3, positions.length);
    assert.equal(colors.length, positions.length);
    assert.equal(uvs.length, part.end * 2);
    assert.ok([...positions,...colors,...uvs].every(Number.isFinite));
    for (let i = 0; i < part.wallEnd; i += 3) {
      const cells = [0,1,2].map(j => Math.floor(uvs[(i+j)*2]*3));
      assert.equal(new Set(cells).size, 1, 'no glazing crosses a night cell');
    }
    const mid = build(family, rectangle, {dropBelow:.5});
    const far = build(family, rectangle, {dropBelow:1, roofGrid:4});
    assert.ok(mid.part.end < part.end && far.part.end < mid.part.end);
    assert.equal(far.part.wallEnd, 24);
    assert.equal(far.part.family, 'panel');
    assert.equal(far.part.wallColor, '#c4c0b9');
    assert.equal(far.part.wallEnd, far.part.surfaceStart);
  }
});

test('balcony fronts never tint concrete and frames at near or medium detail', () => {
  for (const family of families) for (const dropBelow of [0, .5]) {
    const {part, uvs, colors} = build(family, rectangle, {dropBelow});
    let fronts = 0;
    for (let i = 0; i < part.wallEnd; i++) {
      if (Math.floor((uvs[i * 2] % 1) * 3) !== 1) continue;
      assert.deepEqual(colors.slice(i * 3, i * 3 + 3), [1, 1, 1]);
      fronts++;
    }
    assert.ok(fronts > 0);
  }
});

test('the plain far shell keeps the selected family colour even without a city override', () => {
  for (const family of families) {
    const {part} = build(family, rectangle, {dropBelow:1, roofGrid:4}, 5, [], null);
    assert.equal(part.family, 'panel');
    assert.equal(part.wallColor, wallOf(family, part.seed));
  }
});

test('medium detail preserves projecting balconies above ground-floor windows and entrance canopies', () => {
  const {walls, uvs, positions, part} = build('panel-balcony', rectangle, {dropBelow:.5});
  const balcony = walls.filter((_, i) => Math.floor((uvs[i * 2] % 1) * 3) === 1);
  assert.ok(balcony.length);
  assert.ok(balcony.every(([x,y,z]) => y > 2 && (z > .8 || z < -12.8)));
  assert.ok(positions.slice(part.wallEnd * 3).some((n, i) => i % 3 === 2 && (n > 1.2 || n < -13.2)));
});

test('a mapped stair projection is used once and never duplicated along the opposite wall', () => {
  const block = [[0,0],[12,0],[12,-1.2],[17,-1.2],[17,0],[47,0],[47,12],[0,12]];
  for (const ring of [block, [...block].reverse()]) {
    const {uvs, part} = build('panel-loggia', ring, {}, 9);
    const screenVertices = uvs.slice(0, 2 * part.wallEnd).filter((u,i) =>
      i % 2 === 0 && (u % 1)*384 > 257 && (u % 1)*384 < 330);
    assert.equal(screenVertices.length, 6);
  }
});

test('courtyards and single-storey buildings have no projecting balcony walls', () => {
  for (const family of families) {
    const courtyard = [[6,3],[6,9],[42,9],[42,3]];
    const {walls} = build(family, rectangle, {}, 5, [courtyard]);
    assert.ok(walls.every(([x,y,z]) => !(x > 6 && x < 42 && z > -9 && z < -3)));
    assert.ok(build(family, rectangle, {}, 1).walls.every(([x,y,z]) => z <= 0 && z >= -12));
  }
});

test('the night mask covers glass and leaves concrete screens, relief and frames dark', () => {
  for (const family of families) {
    const points = [[44,60],[175,30],[202,98],[281,65],[25,4],[349,55]];
    const mask = [];
    paintFacade(family, palettes[family][0], true)({
      createLinearGradient: () => ({addColorStop(){}}),
      fillRect(x,y,w,h) {
        points.forEach(([u,v],i) => {
          if (x<=u && u<x+w && y<=v && v<y+h) mask[i] = this.fillStyle;
        });
      },
    });
    assert.deepEqual(mask, ['#fff','#fff','#000','#000','#000','#fff']);
  }
});
