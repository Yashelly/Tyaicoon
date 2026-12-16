// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {PNG} from 'pngjs';
import {overlapPairs} from '../scripts/lib/vehicle-geometry.mjs';
import {roofSamples} from '../scripts/lib/roof-samples.mjs';

const box = (x,y=0) => [x,x+4].flatMap(a => [y,y+2].flatMap(b => [[a,b,0],[a,b,2]]));

test('body overlap uses the rendered depth and separates decks and articulated sections',()=>{
  const bus = {id:'bus',sections:[box(0),box(3.9)]};
  for (const section of [box(8),box(2,4),box(7.8)]) {
    assert.deepEqual(overlapPairs([bus,{id:'car',sections:[section]}]),[]);
  }
  assert.deepEqual(overlapPairs([bus,{id:'car',sections:[box(6.9)]}]),[{a:'bus',b:'car',depth:1}]);
});

test('sample roof pixels at display scale and reject points outside the frame',()=>{
  const img = new PNG({width:4,height:2});
  img.data.fill(255);
  img.data.fill(0,8,11);
  const bytes = PNG.sync.write(img);
  const point = {x:1,y:0,material:'metal',layer:'roof'};
  const data = roofSamples(bytes,[point,{...point,x:0}],2);
  assert.equal(data.share,.5);
  assert.equal(data.blackLayers['metal:roof'],1);
  assert.throws(()=>roofSamples(bytes,[{...point,x:2}],2),/outside/);
});
