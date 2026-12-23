// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {Scene,Vector3} from 'three';
import {transitModels} from '../src/transit-street.js';
import {trackVehiclePosition} from '../src/object-inspection.js';
import {beamArtwork} from '../src/fleet-artwork.js';

const bus={body:'transit',length:18,width:2.55,height:3.15,joint:true,paint:'#c42732'};
const trip=id=>[id,id,'bus','Terminal '+id];
function canvasStub(t) {
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'document');
  t.after(()=>{
    if (descriptor) Object.defineProperty(globalThis,'document',descriptor);
    else delete globalThis.document;
  });
  globalThis.document={createElement(){
    const ctx={
      createLinearGradient:()=>({addColorStop(){}}),
      createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){},
      fillRect(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},fill(){},
      fillText(text){this.text=text;}
    };
    return {getContext:()=>ctx};
  }};
}

test('returning to a bus reuses its sign and keeps simultaneous vehicles independent', t=>{
  canvasStub(t);
  const scene=new Scene(), pool=transitModels(scene,2,id=>id);
  const first=pool.acquire(trip('1'),bus), second=pool.acquire(trip('2'),bus);
  const sign=a=>a.root.getObjectByName('sign').material;
  const text=a=>sign(a).map.image.getContext('2d').text;
  assert.notEqual(sign(first).map,sign(second).map);
  const version=sign(first).map.version;
  first.pose(.3,10);
  second.pose(-.2,20);
  first.lighting(true,true);
  second.lighting(false,false);
  assert.equal(first.root.getObjectByName('joint').rotation.y,.3);
  assert.equal(second.root.getObjectByName('joint').rotation.y,-.2);
  assert.notEqual(first.root.getObjectByName('tail').material.emissiveIntensity,
    second.root.getObjectByName('tail').material.emissiveIntensity);

  pool.retain(new Set());
  pool.trim();
  assert.equal(scene.children.length,0);
  assert.equal(pool.acquire(trip('2'),bus),second);
  assert.equal(pool.acquire(trip('1'),bus),first);
  assert.equal(sign(first).map.version,version);
  assert.deepEqual(pool.stats(),{built:2,reused:2,idle:0});

  const followFirst=trackVehiclePosition(first.root), point=new Vector3();
  assert.equal(followFirst(point),point);
  pool.retain(new Set(['2']));
  const next=pool.acquire(trip('3'),bus);
  assert.equal(next,first);
  assert.equal(followFirst(point),null);
  assert.equal(trackVehiclePosition(next.root)(point),point);
  assert.equal(text(next),'3  Terminal 3');
  assert.equal(text(second),'2  Terminal 2');
  assert.equal(sign(next).map,sign(next).emissiveMap);
  assert.equal(sign(next).map.version,version+1);
  assert.equal(next.root.userData.inspectMoving().read(),'3');
  assert.equal(next.root.name,'Scheduled 3');
  assert.equal(scene.children.length,2);
});

test('shader warm-up fills spare slots once and the first real trip takes the prepared model', t=>{
  canvasStub(t);
  const scene=new Scene(), pool=transitModels(scene,1,id=>id);
  const root=pool.prepare(bus);
  assert.ok(root);
  assert.equal(scene.children.length,0);
  assert.equal(pool.prepare(bus),null);
  assert.equal(pool.prepare({...bus,joint:false}),null);
  const first=pool.acquire(trip('7'),bus);
  assert.equal(first.root,root);
  assert.equal(root.getObjectByName('sign').material.map.image.getContext('2d').text,'7  Terminal 7');
  assert.equal(pool.prepare(bus),null);
  assert.deepEqual(pool.stats(),{built:1,reused:1,idle:0});
  const late=transitModels(scene,2,id=>id);
  late.acquire(trip('9'),bus);
  assert.equal(late.prepare(bus),null);
  assert.equal(late.prepare({...bus,joint:false})?.parent,null);
});

test('a different body cannot borrow a bus and the oldest spare is disposed once', t=>{
  canvasStub(t);
  const scene=new Scene(), pool=transitModels(scene,2,id=>id);
  const oldest=pool.acquire(trip('1'),bus), other=pool.acquire(trip('2'),bus);
  const disposed=t.mock.method(oldest,'dispose');
  pool.retain(new Set());
  const incoming=pool.acquire(trip('3'),{...bus,joint:false,length:12});
  assert.notEqual(incoming,oldest);
  assert.notEqual(incoming,other);
  pool.trim();
  pool.trim();
  assert.equal(disposed.mock.callCount(),1);
  assert.deepEqual(pool.stats(),{built:3,reused:0,idle:1});
  assert.equal(pool.acquire(trip('2'),bus),other);
  assert.deepEqual(scene.children,[incoming.root,other.root]);
});

test('headlights share immutable artwork with independent texture disposal', t=>{
  canvasStub(t);
  const a=beamArtwork(), b=beamArtwork();
  assert.notEqual(a,b);
  assert.equal(a.source,b.source);
  let releases=0;
  b.addEventListener('dispose',()=>releases++);
  a.dispose();
  assert.equal(releases,0);
  b.dispose();
  assert.equal(releases,1);
});
