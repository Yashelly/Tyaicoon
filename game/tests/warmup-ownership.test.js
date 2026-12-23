// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {BoxGeometry,InstancedMesh,MeshBasicMaterial,PerspectiveCamera,Scene} from 'three';
import {installWarmup,registerWarmup,warmupSettled} from '../src/warmup.js';

test('warm-up releases temporary geometry but leaves the real fleet for its owner', async t=>{
  // Keep the periodic WebGL error checker asleep in this renderer stub.
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[],released=[];
  const renderer={debug:{},compileAsync(objects){objects.traverse(o=>calls.push(o.name));return Promise.resolve();}};
  const make=name=>{
    const mesh=new InstancedMesh(new BoxGeometry(),new MeshBasicMaterial(),1);
    mesh.name=name;
    mesh.addEventListener('dispose',()=>released.push(name));
    mesh.geometry.addEventListener('dispose',()=>released.push(name+' geometry'));
    return mesh;
  };
  const fleet=make('fleet');
  registerWarmup('example',()=>make('temporary'));
  registerWarmup('traffic',()=>fleet,{temporary:false});
  installWarmup({renderer,scene:new Scene(),camera:new PerspectiveCamera()});
  for(let i=0;i<2;i++){
    t.mock.timers.tick(16);
    await new Promise(resolve=>setImmediate(resolve));
  }
  await warmupSettled();
  assert.deepEqual(calls,['temporary','fleet']);
  assert.deepEqual(released,['temporary geometry','temporary']);
  fleet.dispose();
  fleet.geometry.dispose();
  assert.deepEqual(released.slice(2),['fleet','fleet geometry']);
});
