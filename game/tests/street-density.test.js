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

test('jam density creeps at directed traffic speed with continuous slots through midnight',()=>{
  const speedRatio=new Uint8Array(48).fill(255);
  speedRatio[0]=17; // 3 km/h at midnight after a free-flow hour
  const bind=streetDensity({ways:[51],starts:[0,2],xs:[0,500],zs:[0,0],
    references:[0,0x80000000],header:{origin:[0,0]},links:2,free:[45,45],
    planes:{density:new Uint8Array(48).fill(225),speedRatio}},v=>v);
  const paths=trafficLanes([road(51,0,500)],v=>v,undefined,bind);
  const history={};
  const cars=seconds=>localTraffic(paths,{seconds,delay:0,area:0},250,0,800,Infinity,{history});
  const before=cars(86399.75),after=cars(86400.25);
  const jam=before.filter(c=>c.dx>0 && c.x>20 && c.x<480);
  assert.ok(jam.length>30);
  assert.ok(before.some(c=>c.dx<0 && c.speed>6));
  for(const car of jam){
    const next=after.find(c=>c.id===car.id);
    assert.ok(next && next.x>=car.x && next.x-car.x<.6);
    assert.ok(car.speed<1.1);
  }
});
