import test from 'node:test';
import assert from 'node:assert/strict';
import {streetDensity,hourlyDensity} from '../src/street-density.js';
import {trafficLanes,localTraffic,trafficClock} from '../src/road-flow.js';

const density=new Uint8Array(24*3);
for(let h=0;h<24;h++) density.set([h===8?255:10,0,85],h*3);
const bind=streetDensity({ways:[51,51],starts:[0,2,4],xs:[0,500,500,500],zs:[0,0,0,0],
  references:[0,0x80000000,1],header:{origin:[0,0]},links:3,planes:{density}},v=>v);
const road=(id,x,y)=>({id:'osm-way-'+id+'-road-0',geometry:{type:'LineString',coordinates:[[x,0],[y,0]]},
  properties:{highway:'primary',kind:'road',lanes:2,width:7,motorDirections:[true,true]}});
test('same way, opposite traffic and clipped second segment are distinct',()=>{
  const paths=trafficLanes([road(51,0,500)],v=>v,undefined,bind);
  assert.deepEqual(paths.map(x=>x.density.hourly[8]).sort((a,b)=>a-b),[0,153]);
  const later=trafficLanes([road(51,600,900)],v=>v,undefined,bind);
  assert.equal(later.find(l=>l.density).density.hourly[8],17);
  assert.equal(later.filter(l=>!l.density).length,1);
  assert.ok(trafficLanes([road(1,0,500)],v=>v,undefined,bind).every(l=>!l.density));
});
test('hourly interpolation wraps and seed counts track the directed peak',()=>{
  const paths=trafficLanes([road(51,0,500)],v=>v,undefined,bind);
  const profile={weekly:Array.from({length:7},()=>Array(24).fill(.5))};
  const clock=trafficClock(profile,'2026-12-04');
  const cars=h=>localTraffic(paths,clock(h*3600),250,0,800,Infinity);
  assert.ok(cars(8).length>cars(2).length+20);
  assert.ok(cars(8).every(c=>c.dx>0));
  const hours=Array.from({length:24},(_,i)=>i);
  assert.equal(hourlyDensity(hours,23.5*3600),11.5);
  assert.equal(hourlyDensity(hours,-1800),11.5);
});
