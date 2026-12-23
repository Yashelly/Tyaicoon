// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {Box3, Scene} from 'three';
import {encodeBaked} from '../src/hlod-bake.js';
import {createBackdrop} from '../scripts/lib/traffic-backdrop.mjs';

const root = 'https://example.test/tiles/';
const frame = {center:[4,8], project:([x,y]) => [x,-y], unproject:(x,z) => [x,-z]};
const parent = {file:'parent.bin', inputs:'sample'};
const manifest = {
  tile_size_m:1, terrain:{datum_m:100}, hlod:{generator:'test', parents:{'L2:1,2':parent}},
  hydrography:{version:1, features:[{
    properties:{role:'surface',level:{origin:[0,0],elevation:102,east:0,north:0}},
    geometry:{type:'Polygon',coordinates:[[[-1,1],[5,1],[5,-5],[-1,-5],[-1,1]]]},
  }]},
};

// A synthetic four-metre district at a nonzero city offset, with one
// building and a water polygon that extends beyond all four edges.
const bbox = [0,-4,4,0];
const terrain = {bbox, columns:2, rows:2, elevations:[105,105,105,105]};
const geometry = {attributes:{position:{array:new Float32Array([0,5,0, 0,7,0, 1,5,0]), itemSize:3}}};
const bytes = encodeBaked({
  result:{frame:{offset:[4,8]}, counts:{buildings:1}, items:[{material:'fabric:wall',geometry}]},
  slim:{bbox,terrainMosaic:[{column:4,row:8,terrain}]},
}, {generator:'test',key:'sample',geometry:false});

test('traffic backdrop keeps camera and road heights in world coordinates and clips water to loaded districts', async t => {
  t.mock.method(globalThis,'fetch',async url => {
    assert.equal(url.href,root + parent.file);
    return new Response(gzipSync(bytes));
  });
  const scene = new Scene();
  const backdrop = await createBackdrop(scene,manifest,root,frame,[0,0]);
  assert.equal(backdrop.count,1);
  assert.equal(backdrop.buildings,1);
  assert.equal(backdrop.elevation(.5,.5),5);
  assert.equal(backdrop.elevation(5,.5),0);
  const [tile,water] = scene.children[0].children;
  assert.deepEqual(tile.position.toArray(),[0,0,0]);
  const bounds = new Box3().setFromObject(water);
  assert.deepEqual(bounds.min.toArray().map(Math.abs),[0,2,0]);
  assert.deepEqual(bounds.max.toArray(),[4,2,4]);
  backdrop.dispose();
  assert.equal(scene.children.length,0);
});

test('traffic backdrop rejects incompatible baked data before displaying a partial district', async t => {
  t.mock.method(globalThis,'fetch',async () => new Response(bytes));
  const scene = new Scene();
  const bad = {...manifest, hlod:{...manifest.hlod,generator:'changed'}};
  await assert.rejects(createBackdrop(scene,bad,root,frame,[0,0]),/Baked parent generator/);
  assert.equal(scene.children.length,0);
});
