// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {createGroundPath} from '../src/flight-ground.js';

const stand={id:'S1',stop:[120,-80],heading_deg:90,elevation_m:2};
const exit={node:4}, hold={node:5};
const field={nodes:[[0,0]],elevation_m:2};
const arrival={direction:'arrival',stand,exit}, departure={direction:'departure',stand,hold};
const air=(direction)=>({start:100,end:200,sample(t,out) {
  Object.assign(out,{x:0,y:2,z:0,heading:Math.PI/2,pitch:0,bank:0,
    speed:direction==='arrival'?5:4.5});
  return out;
}});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' != '+b);

test('arrival follows a routed polyline and stops with stand heading',()=>{
  let args;
  const network={route(...a) {args=a; return {points:[[0,0],[80,0],[120,-80]],length:200};}};
  const path=createGroundPath(arrival,field,network,air('arrival'));
  assert.deepEqual(args,[exit,'S1']);
  assert.equal(path.start,200);
  const a={}, b={}, mid={};
  path.sample(path.start,a); path.sample(path.end,b);
  near(a.x,0); near(a.z,0); near(a.speed,5);
  near(b.x,120); near(b.z,-80); near(b.heading,Math.PI/2); near(b.speed,0);
  assert.equal(b.phase,'parked'); assert.equal(b.beacon,false);
  path.sample((path.start+path.end)/2,mid);
  assert.ok(mid.speed>0 && mid.beacon && mid.gear && mid.nav && !mid.strobe);
  for(let t=path.start;t<=path.end;t+=.1) {
    path.sample(t,mid);
    assert.ok([mid.x,mid.y,mid.z,mid.heading,mid.speed].every(Number.isFinite));
  }
});

test('departure reaches the hold at the air path time and speed',()=>{
  let args;
  const network={route(...a) {args=a; return {polyline:[[120,-80],[60,-80],[0,0]]};}};
  const path=createGroundPath(departure,field,network,air('departure'));
  assert.deepEqual(args,['S1',hold]); assert.equal(path.end,100);
  const a={}, b={};
  path.sample(path.start,a); path.sample(path.end,b);
  near(a.x,120); near(a.z,-80); near(a.speed,0); near(a.heading,Math.PI/2);
  near(b.x,0); near(b.z,0); near(b.speed,4.5); near(b.heading,Math.PI/2);
});

test('straight fallback is only used without a network',()=>{
  assert.ok(createGroundPath(arrival,field,null,air('arrival')));
  assert.equal(createGroundPath(arrival,field,{route:()=>null},air('arrival')),null);
  assert.equal(createGroundPath(arrival,field,{route:()=>({points:[[0,0],[NaN,1]]})},air('arrival')),null);
  assert.equal(createGroundPath({...arrival,stand:null},field,null,air('arrival')),null);
  assert.equal(createGroundPath({...departure,hold:null},field,null,air('departure')),null);
});

test('reversed route is oriented from the exit and sample reuses its output',()=>{
  const path=createGroundPath(arrival,field,{route:()=>({points:[[120,-80],[0,0]]})},air('arrival'));
  const out={};
  assert.equal(path.sample(path.start,out),out); near(out.x,0);
  assert.equal(path.sample(path.end+30,out),out); near(out.x,120);
});

test('the network can return packed scene coordinates',()=>{
  const network={route(){return {points:new Float32Array([0,0,80,0,120,-80])};}};
  const path=createGroundPath(arrival,field,network,air('arrival'));
  assert.ok(path.length>150);
  const p=path.sample(path.end,{});
  near(p.x,120);
  near(p.z,-80);
});
