import test from 'node:test';
import assert from 'node:assert/strict';
import {terminalWindows, terminalRouting} from '../src/traffic-stands.js';

const lane = () => ({privateTraffic:true, siblings:[], incoming:[], next:[]});
function link(a,b) { a.next.push({lane:b}); b.incoming.push(a); }

test('a stand is reserved only for timed layovers on a known route', () => {
  const approach = lane(), bay = lane(), exit = lane(), parallel = lane(), distant = lane();
  bay.siblings.push(parallel);
  approach.siblings.push(distant);
  const data = {
    patterns:[{shape:'a',matches:[[0],[300]]},{shape:'b',matches:[[200],[300]]}],
    shapes:{a:[[0,0,350]],b:[[0,0,350]]}
  };
  const paths = {pathFor:id=>({pathAt:m=>({lane:id==='b'?exit:m>=245?bay:approach})})};
  const turn = {from:['bus',0,0,0,0],to:['return',0,0,0,1],start:200,end:320};
  const windows = terminalWindows(data,[turn,{...turn,start:350,end:420}],paths);
  assert.deepEqual(windows.get(approach),[110,420]);
  assert.deepEqual(windows.get(bay),windows.get(parallel));
  assert.equal(windows.has(distant),false);
  assert.deepEqual(windows.get(exit),[230,450]);
  assert.equal(terminalWindows(data,[{...turn,end:240}],paths).size,0);
  assert.equal(terminalWindows(data,[turn],{pathFor:()=>null}).size,0);
  data.patterns[0].matches[1]=null;
  assert.equal(terminalWindows(data,[turn],paths).has(approach),false);
});

test('queue reaches the last diversion, respects access, camera jumps and rewinds', () => {
  const stand=lane(), feeder=lane(), junction=lane(), road=lane(), driveway=lane();
  driveway.accessOnly=true;
  link(feeder,stand); link(feeder,driveway); link(junction,feeder); link(junction,road);
  const lanes=new Set([junction,feeder,road,driveway,stand]);
  const {reserved,update}=terminalRouting(new Map([[stand,[10,20,50,80]]]));
  update(lanes,9);
  assert.equal(reserved.size,0);
  update(lanes,10);
  assert.deepEqual([...reserved],[stand,feeder]);
  update(lanes,20);
  assert.equal(reserved.size,0);
  update(lanes,60);
  assert.equal(reserved.size,2);
  update(new Set([junction,feeder]),61);
  assert.equal(reserved.size,0);
  update(lanes,62);
  assert.equal(reserved.size,2);
  update(lanes,81);
  assert.equal(reserved.size,0);
  update(lanes,18);
  assert.deepEqual([...reserved],[stand,feeder]);
  assert.ok([...lanes].every(l=>l.privateTraffic));
});
