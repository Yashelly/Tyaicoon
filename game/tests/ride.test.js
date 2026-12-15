import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera} from 'three';
import {nearbyTransit} from '../src/hud/ride.js';

const camera = new PerspectiveCamera(45, 1, .1, 1000);
camera.position.set(0, 1.6, 100);
camera.lookAt(0, 1.6, 0);
camera.updateMatrixWorld();
const body = {id:'trip', x:0, y:0, z:0, dx:1, dz:0, length:12};
const pick = (bodies,x,y,padding=11) => nearbyTransit(bodies,camera,{x:x/200,y:y/200},400,400,padding);

test('transit touch padding uses CSS pixels and skips tiny or invisible vehicles', () => {
  assert.equal(pick([body],0,15)?.id,'trip');
  assert.equal(pick([body],0,15,5),null);
  assert.equal(pick([body],0,19),null);
  assert.equal(pick([{...body,z:150}],0,0),null);
  assert.equal(pick([{...body,length:.5}],0,0),null);
});
test('nearest projected body wins and both sections share a trip', () => {
  const other = {...body,id:'next',y:3};
  assert.equal(pick([body,other],0,12)?.id,'next');
  assert.equal(pick([other,body],0,1)?.id,'trip');
  assert.equal(pick([body,{...body,x:12}],65,0)?.id,'trip');
  assert.equal(pick([body],65,0),null);
});
