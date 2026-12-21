// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {arrivalCamera,chase,terminalView} from '../src/journey-camera.js';
import {offsetFrom} from '../src/camera-math.js';

const model={project:([x,y])=>[x*1000,-y*1000],elevation:()=>7};
const end={x:50,z:-1100,y:7,ground:7,heading:.01};
const field={stands:[{stop:[25,10],heading_deg:90},{stop:[80,20],heading_deg:270,bridge:true}]};
const path={duration:11,timeline:{rollout:7.7,climb:6},sample:()=>end};
const view=terminalView(field,end,model,{eye:[.35,.2],lookAt:[.2,.2],height:20});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6);

test('reviewed terminal, gate and runway fallbacks all use scene coordinates',()=>{
  assert.deepEqual(view.target,{x:200,z:-200});
  near(view.heading,-Math.PI/2);
  assert.deepEqual(terminalView(field,end,model,{eye:[30,20],lookAt:[30,20]}).target,{x:80,z:20});
  assert.equal(terminalView({},end,model).target,end);
});

test('welcome starts after touchdown and ends at the ordinary map pose without a camera cut',()=>{
  for(const aspect of [.46,1.77]) {
    const frame=sec=>arrivalCamera(path,sec,view,model,aspect);
    const start=frame(path.timeline.rollout);
    assert.equal(start.welcome,0);
    assert.equal(start.glide,0);
    assert.deepEqual(start.position,chase(path,path.timeline.rollout,end,false,aspect).position);
    const welcome=frame(path.duration+1.5);
    assert.equal(welcome.welcome,1);
    near(welcome.position.y,27);
    near(welcome.heading,view.heading);
    const stop=frame(start.finish);
    assert.equal(stop.welcome,0);
    const {target,distance,azimuth,polar}=stop.map;
    const offset=offsetFrom(distance,azimuth,polar);
    for(const axis of ['x','y','z']) near(stop.position[axis],target[axis]+offset[axis]);
    near(stop.heading,-azimuth);
    near(stop.tilt,polar-Math.PI/2);
    const reduced=arrivalCamera(path,Infinity,view,model,aspect,true);
    assert.deepEqual(reduced.position,stop.position);
    assert.equal(reduced.welcome,1);
  }
});

test('camera follows the short arc across north',()=>{
  const turn={...path,sample:t=>({...end,heading:t<0?2*Math.PI-.01:.03})};
  near(chase(turn,0,end,false,1).heading,-.31);
});
