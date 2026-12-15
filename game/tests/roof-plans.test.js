import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {paintFrontage} from '../src/roof-plans.js';

test('a material boundary bisects two roof triangles without blended faces or lost area', () => {
  const g = new THREE.PlaneGeometry(10,8).rotateX(-Math.PI/2).toNonIndexed();
  const zone = {color:'#515667',outline:[[0,-5],[6,-5],[6,5],[0,5]]};
  paintFrontage(g,'#bbbbbb',{color:'#b85137',zones:[zone]},{},p=>p);
  const {position,color} = g.attributes;
  const areas = new Map();
  for(let i=0; i<position.count; i+=3) {
    const [a,b,c] = [i,i+1,i+2].map(j=>new THREE.Vector3().fromBufferAttribute(position,j));
    const area = (b.sub(a)).cross(c.sub(a)).length()/2;
    if(area < 1e-8) continue;
    const red = color.getX(i);
    assert.equal(color.getX(i+1),red);
    assert.equal(color.getX(i+2),red);
    areas.set(red,(areas.get(red)??0)+area);
  }
  assert.equal(areas.size,2);
  for (const area of areas.values()) assert.ok(Math.abs(area-40)<1e-6);
});
