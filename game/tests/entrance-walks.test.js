// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {computeTile} from '../src/geometry.js';
import {wrapV1} from '../src/tile-build.js';
const lonLat = ([x, y]) => [x / 111320, y / 111132];
const walks = [[1, 0, -5, 1.8, .25, 'road']];
function draw(entrance_walks, {family='brick', dropBelow=0, geography = [], doors = [[12,-6],[-12,-6]], reverse=false, height=25.6}={}) {
  const ring = [[0,0],[17,0],[58,0],[58,12],[0,12],[0,0]].map(lonLat);
  const field = family.startsWith('panel-') ? 'panel_entrances' : 'apartment_entrances';
  const fabric = {family,roof:'flat',[field]:doors,entrance_walks};
  const block = {id:'slab',type:'Feature',geometry:{type:'Polygon',coordinates:[reverse ? ring.reverse() : ring]},
    properties:{height_m:height,floors:8,fabric}};
  const tile = wrapV1({bbox:[-.001,-.001,.001,.001],buildings:{features:[block]},geography:{features:geography}});
  return computeTile(tile,{dropBelow,roofGrid:dropBelow>=1?4:0});
}
function footpath(points) {
  return {id:'walk',type:'Feature',geometry:{type:'LineString',coordinates:points.map(lonLat)},
    properties:{kind:'path',highway:'footway',width:2}};
}

test('a skewed driveway approach follows the supplied door across a survey cut and reversed wall', () => {
  for (const reverse of [false, true]) {
    for (const [family, depth, height] of [['brick', 1.32, 25.6], ['panel-relief', 1.24, 25.6], ['panel-relief', 2.06, 29.9]]) {
      const {street, order, items} = draw(walks, {family, reverse, height});
      assert.equal(street.surfaces.length, 1);
      const [surface] = street.surfaces;
      assert.equal(surface.kind, 'pavement');
      assert.ok(order.includes('street|main|pavement'));
      assert.deepEqual([...surface.features], [0]);
      assert.equal(items.length, draw(undefined, {family, reverse, height}).items.length);
      const {position, normal, uv} = surface.geometry.attributes;
      assert.equal(uv.array.length / 2, position.array.length / 3);
      assert.ok([...position.array, ...normal.array, ...uv.array].every(Number.isFinite));
      const p = position.array;
      assert.ok(Math.abs(p[0] - 17.9) < 1e-5 && Math.abs(p[3] - 16.1) < 1e-5);
      assert.ok(p[2] <= depth && p[2] > depth - .05);
      assert.ok(normal.array[1] > .9);
      // On flat terrain the street's display offset must never turn into
      // a wedge of concrete. Only the thin edge sits below the paving.
      for (let i = 1; i < p.length; i += 3) {
        assert.ok(p[i] > .539 && p[i] < .606);
        if (normal.array[i] > .9) assert.ok(Math.abs(p[i] - .605) < .0001);
      }
      const end = p.slice(-54);
      assert.ok(Math.abs(end[8] - 5.25) < .1 && Math.abs(end[14] - 4.75) < .1);
    }
  }
});

test('a shared lawn stays level across the frontage using the original ground material', () => {
  const rows = [[0, 0, -6, 2, 0, 'road'], [1, 0, -6, 2, 0, 'road']];
  for (const reverse of [false, true]) {
    const tile = draw(rows, {reverse});
    const ground = tile.items.filter(item => item.material === 'tile:landcover');
    assert.equal(ground.length, 1);
    const {position, uv} = ground[0].geometry.attributes;
    const p = position.array;
    let mid = 0;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] > 23 && p[i] < 35 && p[i+2] > 0 && p[i+2] < 6) {
        assert.ok(Math.abs(p[i+1] - .57) < .001);
        mid++;
      }
    }
    assert.ok(mid > 0);
    assert.ok([...uv.array].every(v => v >= 0 && v <= 1));
  }
});

test('a low window keeps its original entrance when the raised surface cannot fit', () => {
  const options = {family: 'panel-relief', height: 19.5};
  assert.deepEqual(draw(walks, options), draw(undefined, options));
});

test('a path approach shares the pavement batch without changing the mapped path or the far tile', () => {
  const rows = [[1, 0, -5, 1.6, 0, 'path']];
  const geography = [footpath([[0,-6], [58,-6]])];
  for (const dropBelow of [0, .5]) {
    const options = {geography, dropBelow};
    const {street} = draw(rows, options);
    const before = draw(undefined, options).street;
    assert.deepEqual(street.stats, before.stats);
    assert.equal(street.surfaces.length, 1);
    const [surface] = street.surfaces;
    assert.deepEqual([...surface.features], [2 ** 24, 0]);
    const p = surface.geometry.attributes.position.array;
    assert.deepEqual(p.slice(0, surface.ends[0] * 9), before.surfaces[0].geometry.attributes.position.array);
    for (let i = surface.ends[0] * 9 + 1; i < p.length; i += 3) {
      assert.ok(p[i] > .629 && p[i] < .696);
    }
  }
  const far = {geography, dropBelow: 1};
  assert.deepEqual(draw(rows, far), draw(undefined, far));
});

test('mapped endpoints, rejected layouts and invalid estimates never create stray paving', () => {
  const geography = [footpath([[17,-8], [17,0]])];
  assert.deepEqual(draw(walks, {geography}), draw(undefined, {geography}));
  assert.deepEqual(draw(walks, {doors: [[0,0],[-12,-6]]}).street.surfaces, []);
  const valid = walks[0];
  for (const rows of [null, {}, [null], [valid, valid], [[2,0,-5,2,0,'path']],
    [[0,0,5,2,0,'path']], [[0,0,-5,2,0,'river']], [[0,0,-5,2,.56,'road']], [[0,0,-5,3,0,'road']],
    [[0,0,-5,2,NaN,'path']], [[0,0,'-5',2,0,'path']], [[0,0,-13,2,0,'path']], [[0,0,-2,2,0,'path']]]) {
    assert.deepEqual(draw(rows).street.surfaces, []);
  }
});
