// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {computeTile} from '../src/geometry.js';
import {wrapV1} from '../src/tile-build.js';
const lonLat = ([x, y]) => [x / 111320, y / 111132];
const walks = [[1, 0, -5, 1.8, .25, 'road']];
function draw(entrance_walks, {family='brick', dropBelow=0, geography = [], cover = [], vegetation = [], doors = [[12,-6],[-12,-6]], reverse=false, height=25.6}={}) {
  const ring = [[0,0],[17,0],[58,0],[58,12],[0,12],[0,0]].map(lonLat);
  const field = family.startsWith('panel-') ? 'panel_entrances' : 'apartment_entrances';
  const fabric = {family,roof:'flat',[field]:doors,entrance_walks};
  const block = {id:'slab',type:'Feature',geometry:{type:'Polygon',coordinates:[reverse ? ring.reverse() : ring]},
    properties:{height_m:height,floors:8,fabric}};
  const tile = wrapV1({bbox:[-.001,-.001,.001,.001],buildings:{features:[block]},
    geography:{features:geography},land_cover:{features:cover},vegetation:{features:vegetation}});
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
      assert.ok(Math.abs(p[0] - 17.815) < 1e-5 && Math.abs(p[3] - 16.185) < 1e-5);
      assert.ok(p[2] <= depth && p[2] > depth - .05);
      assert.ok(normal.array[1] > .9);
      // On flat terrain the street's display offset must never turn into
      // a wedge of concrete. The borders use the outer 85 mm on each side.
      const ends = new Set();
      let raised = false;
      for (let i = 1; i < p.length; i += 3) {
        const x = p[i-1] - 17, z = p[i+1];
        assert.ok(Math.abs(x) < .9001 && p[i] > .539 && p[i] < .638);
        if (p[i] > .606) {
          raised = true;
          assert.ok(Math.abs(x) > .8149);
        }
        if (normal.array[i] > .9 && Math.abs(z - (5.06 + .25*x/.9)) < .001) {
          assert.ok(Math.abs(p[i] - .605) < .0001);
          if (Math.abs(x) > .899) ends.add(Math.sign(x));
        }
      }
      assert.ok(raised);
      assert.equal(ends.size, 2);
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

const paired = [[0, 0, -6, 2, 0, 'road'], [1, 0, -6, 2, 0, 'road']];
function parcel(cover, west, east, near, far) {
  const ring = [[west,-near],[east,-near],[east,-far],[west,-far],[west,-near]];
  return {type:'Feature', properties:{cover}, geometry:{type:'Polygon',coordinates:[ring.map(lonLat)]}};
}

test('a short straight frontage has a narrow apron between the steps, clear of mapped paths', () => {
  function apron(tile) {
    const surface = tile.street.surfaces.find(s => s.kind === 'pavement');
    const p = surface.geometry.attributes.position.array;
    const normal = surface.geometry.attributes.normal.array;
    const found = [];
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] > 20 && p[i] < 38 && p[i+2] >= 0 && p[i+2] < .65 && p[i+1] < .64 && normal[i+1] > .95) {
        found.push([p[i+2],p[i+1]]);
      }
    }
    return found;
  }
  for (const reverse of [false,true]) {
    const tile = draw(paired,{reverse});
    assert.equal(tile.street.surfaces.length,1);
    const strip = apron(tile);
    assert.ok(strip.some(([d,y]) => d === 0 && Math.abs(y - .625) < .001));
    assert.ok(strip.some(([d,y]) => Math.abs(d - .62) < .001 && Math.abs(y - .604) < .001));
  }
  assert.deepEqual(apron(draw(paired,{geography:[footpath([[29,-5],[29,0]])]})),[]);
  assert.deepEqual(apron(draw(paired,{cover:[parcel('parking',22,28,0,2)]})),[]);
  const tree = {id:'tree',geometry:{type:'Point',coordinates:lonLat([26.25,-.17])},
    properties:{kind:'tree',height_m:5,crown_diameter_m:2,trunk_diameter_m:.14,form:'broadleaf'}};
  assert.deepEqual(apron(draw(paired,{vegetation:[tree]})),[]);
  assert.deepEqual(apron(draw(paired,{dropBelow:.5})),[]);
});

test('only mapped lawn edges move their parcel UVs, without moving the terrain or parking', () => {
  const ground = cover => draw(paired,{cover}).items.find(item => item.material === 'tile:landcover').geometry.attributes;
  const lawn = parcel('lawn',18.5,39.5,.7,5.4);
  const empty = ground([]), green = ground([lawn]);
  assert.deepEqual(green.position.array,empty.position.array);
  assert.notDeepEqual(green.uv.array,empty.uv.array);
  assert.deepEqual(ground([parcel('parking',18,40,0,6.1)]).uv.array,empty.uv.array);
  assert.deepEqual(ground([lawn,parcel('paving',18,40,0,6.1)]).uv.array,empty.uv.array);
  for (let i=0; i<green.uv.array.length; i+=2) {
    const dx = (green.uv.array[i]-empty.uv.array[i])*222.64;
    const dz = (green.uv.array[i+1]-empty.uv.array[i+1])*222.264;
    assert.ok(Math.hypot(dx,dz) < 2.9);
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
      assert.ok(p[i] > .629 && p[i] < (dropBelow ? .696 : .728));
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
