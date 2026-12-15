import test from 'node:test';
import assert from 'node:assert/strict';
import {setbackMismatch} from '../src/traffic-sim.js';
import {SETBACK_VERSION} from '../src/transit-stop-clearance.js';

const scene={trafficNetwork:{sha256:'n'},liveTransit:{sha256:'t'}};
const ref={version:1,algorithm:SETBACK_VERSION,inputs:{trafficNetwork:'n',liveTransit:'t'},file:'transit-setbacks-x.json'};
const file={version:1,algorithm:SETBACK_VERSION,inputs:{trafficNetwork:'n',liveTransit:'t'},lanes:[]};

test('shipped setbacks are used only for the network, timetable and calculation they were computed for',()=>{
  assert.equal(setbackMismatch(scene,ref,file),null);
  assert.match(setbackMismatch(scene,{...ref,inputs:{...ref.inputs,trafficNetwork:'old'}},null),/scene reference .* lane network/);
  assert.match(setbackMismatch(scene,{...ref,inputs:{...ref.inputs,liveTransit:'old'}},null),/scene reference .* timetable/);
  assert.match(setbackMismatch(scene,ref,{...file,inputs:{...file.inputs,trafficNetwork:'old'}}),/file .* lane network/);
  assert.match(setbackMismatch(scene,ref,{...file,inputs:{...file.inputs,liveTransit:'old'}}),/file .* timetable/);
  assert.match(setbackMismatch(scene,{...ref,algorithm:SETBACK_VERSION+1},null),/calculation version/);
  assert.match(setbackMismatch(scene,ref,{...file,lanes:undefined}),/another version/);
});
