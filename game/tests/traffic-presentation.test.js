import assert from 'node:assert/strict';
import test from 'node:test';
import {selectTrafficForRender,trafficPointVisible} from '../src/traffic-presentation.js';

test('visible foreground candidates are selected before the render budget',()=>{
  const candidates=[
    ...Array.from({length:64},(_,i)=>({id:'outside-'+i,distanceSquared:i,visible:false})),
    {id:'visible-near',distanceSquared:180**2,visible:true},
    {id:'visible-far',distanceSquared:240**2,visible:true},
  ];
  assert.deepEqual(selectTrafficForRender(candidates,new Set(),64),['visible-near','visible-far']);
});

test('previously visible vehicles near the cutoff survive small rank shifts',()=>{
  const candidates=Array.from({length:66},(_,i)=>({id:'car-'+i,distanceSquared:i*i,visible:true}));
  const previous=new Set(Array.from({length:64},(_,i)=>'car-'+i));
  candidates[64].distanceSquared=38.5**2;
  const selected=selectTrafficForRender(candidates,previous,64,25);
  assert.ok(selected.includes('car-63'));
  assert.ok(!selected.includes('car-64'));
  candidates[64].distanceSquared=20**2;
  const displaced=selectTrafficForRender(candidates,previous,64,25);
  assert.ok(displaced.includes('car-64'));
  assert.ok(!displaced.includes('car-63'));
});

test('offscreen cars never consume the render budget',()=>{
  const cars=Array.from({length:80},(_,i)=>({id:String(i),distanceSquared:i*i,visible:i>=40}));
  assert.equal(selectTrafficForRender(cars,new Set(),32).length,32);
  assert.deepEqual(selectTrafficForRender(cars,new Set(),32).slice(0,2),['40','41']);
});

test('2D traffic keeps a small screen edge margin while rejecting distant candidates',()=>{
  assert.equal(trafficPointVisible(-8,400,1280,800),true);
  assert.equal(trafficPointVisible(-20,400,1280,800),false);
  assert.equal(trafficPointVisible(640,820,1280,800),false);
});
