import test from 'node:test';
import assert from 'node:assert/strict';
import {PROFILES,trafficMode} from '../src/device-profile.js';
import {createTrafficFrames} from '../src/traffic-frames.js';
import {buildNetwork,displayNetwork,packDisplayNetwork,sampleLane} from '../src/traffic-network.js';

const date='2026-12-04';
const scene={clock:{date},liveTransit:{date},transitJunctions:{version:2}};
const mode=(name,search='',data=scene,survey=false)=>trafficMode(PROFILES[name],data,new URLSearchParams(search),survey);

test('normal game uses lane cars on both profiles and keeps the opt-out and comparisons',()=>{
  assert.equal(mode('low').driverLimits.carBubbleRadiusM,360);
  assert.equal(mode('low').driverLimits.mobileLanes,true);
  assert.equal(mode('high').driverLimits.carBubbleRadiusM,600);
  for(const name of ['low','high']){
    assert.ok(mode(name).localLanes && mode(name).laneTraffic);
    for(const search of ['trafficPreview=0','laneTraffic=0','transitFollow=0','carBubble=0'])
      assert.equal(mode(name,search).laneTraffic,false);
    assert.ok(mode(name,'laneTraffic=1').laneTraffic && !mode(name,'laneTraffic=1').localLanes);
    assert.equal(mode(name,'',scene,true).laneTraffic,false);
    assert.equal(mode(name,'',{...scene,clock:{date:'2026-07-12'}}).laneTraffic,false);
    assert.equal(mode(name,'',{...scene,transitJunctions:null}).laneTraffic,false);
  }
  assert.equal(mode('minimal').laneTraffic,false);
});

test('phone view and worker use the same lane order and metre geometry',()=>{
  const raw={version:1,bbox:[25,54,26,55],controls:[],crossings:[],turnRestrictions:[],movements:[],
    lanes:[0,1,2].map(i=>({id:'lane'+i,from:i,to:i+1,way:1,offsetM:1.7,deck:'bridge',
      coordinates:[[25,54],[25+i*.001,54]]}))};
  const profile={weekly:Array.from({length:7},()=>Array(24).fill(.75))};
  const compact=buildNetwork(raw,profile,date,{},true),full=buildNetwork(raw,profile,date);
  const payload=packDisplayNetwork(full);
  const moved=structuredClone(payload,{transfer:[payload.segments.buffer]});
  assert.equal(payload.segments.byteLength,0);
  const display=displayNetwork(moved,{mobileLanes:true});
  assert.deepEqual([...display.lanes.keys()],[...full.lanes.keys()]);
  assert.deepEqual(display.project([25.1,54.1]),full.project([25.1,54.1]));
  for(const [id,lane] of display.lanes){
    const original=full.lanes.get(id);
    assert.ok(!Object.hasOwn(lane,'parts'));
    for(const k of ['from','to','length','offsetM','deck','parts'])assert.deepEqual(lane[k],original[k]);
    for(const m of [0,lane.length*.5,lane.length])
      assert.deepEqual(sampleLane(lane,m),sampleLane(original,m));
    assert.equal(lane.next,undefined);
  }
  assert.deepEqual([...compact.lanes.keys()],[...full.lanes.keys()]);
  for(const [id,lane] of compact.lanes){
    for(const k of ['parts','offsetM','length','deck'])assert.deepEqual(lane[k],full.lanes.get(id)[k]);
    assert.equal(lane.next,undefined);
  }
});

test('the mobile display never borrows a green light from a future tick',()=>{
  const frames=createTrafficFrames({lanes:new Map()});
  const put=(time,colour)=>frames.receive({time,generation:1,names:[],cars:new Float64Array(),transit:new Float64Array(),
    street:{heads:{h:colour},people:[{id:'p',xy:[time,54]}]}});
  put(3,'red');put(3.5,'green');
  assert.equal(frames.street(3.4).heads.h,'red');
  assert.equal(frames.street(3.4).people[0].xy[0],3);
  assert.equal(frames.street(3.5).heads.h,'green');
  frames.seek(6);
  assert.equal(frames.street(6),null);
});
