// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {flightPayload,flightWorld} from '../src/flight-frame.js';
import {sceneFrame} from '../src/tiles.js';

test('city metres are centred exactly once, including curved edges, stops and thresholds',()=>{
  const origin=[2,46],frame=sceneFrame({origin,bbox:[2.1,46.1,2.2,46.2]});
  const field={nodes:[[30,20],[50,70]],edges:[[0,1,'taxiway','A',60,0,[38,33,45,52],'arc']],
    stands:[{stop:[50,70]}],runways:[{ends:[{end:[10,0],threshold:[30,20]}]}]};
  const input={version:1,origin,airfields:[field]},original=structuredClone(input);
  const [out]=flightWorld(input,frame).airfields;
  const expected=(x,z)=>frame.project(frame.city.unproject(x,z));
  const check=(p,q)=>assert.ok(Math.hypot(p[0]-q[0],p[1]-q[1])<1e-6);
  check(out.nodes[0],expected(30,20));
  check(out.stands[0].stop,expected(50,70));
  check(out.edges[0][6].slice(2),expected(45,52));
  check(out.runways[0].ends[0].threshold,expected(30,20));
  check(out.runways[0].ends[0].end,expected(10,0));
  assert.deepEqual(input,original);
  assert.throws(()=>flightWorld({...input,origin:[3,46]},frame),/origin/);
});

test('schedule references stay beside the manifest and fail locally', async()=>{
  const base='https://example.org/generated/harbor/scene.json';
  const file='flight-day-1234567890abcdef.json';
  const result=await flightPayload({version:1,file},base,url=>{
    assert.equal(url.href,base.replace('scene.json',file));
    return {ok:true,json:()=>({schedule:{version:1}})};
  });
  assert.equal(result.schedule.version,1);
  await assert.rejects(flightPayload({version:1,file:'../'+file},base),/reference/);
  await assert.rejects(flightPayload({version:1,file},base,()=>({ok:false,status:404})),/unavailable/);
});
