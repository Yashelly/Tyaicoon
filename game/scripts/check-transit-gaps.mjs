// SPDX-License-Identifier: GPL-3.0-or-later
import {fileURLToPath} from 'node:url';
// Gaps that scheduled vehicles in the lane simulation keep: to the scheduled vehicle ahead and to the car ahead,
// same lane and direction (front to rear), over a window, sampled every 2 s. GAME_SRC=<another game/src> compares a tree. usage: node game/scripts/check-transit-gaps.mjs <scene dir> <from> <to>
import {readFileSync} from 'node:fs';
const src=process.env.GAME_SRC??fileURLToPath(new URL('../src', import.meta.url));
const [dir,fromArg,toArg]=process.argv.slice(2);
const {createTrafficState}=await import(src+'/traffic-sim.js');
const {privateBody}=await import(src+'/traffic-collisions.js');
const scene=JSON.parse(readFileSync(dir+'/scene.json','utf8'));
const sim=createTrafficState(JSON.parse(readFileSync(dir+'/'+scene.trafficNetwork.file,'utf8')),scene.roadTraffic,scene.clock.date);
sim.attachService(JSON.parse(readFileSync(dir+'/'+scene.liveTransit.file,'utf8')),scene.liveTransit.models,scene.transitSetbacks?{lanes:JSON.parse(readFileSync(dir+'/'+scene.transitSetbacks.file,'utf8')).lanes}:null);
const d=sim.drivers,from=+fromArg,to=+toArg;
function followGap(pose,other){
  if(pose.dx*other.dx+pose.dz*other.dz<.9)return Infinity;
  const x=other.x-pose.x,z=other.z-pose.z,along=x*pose.dx+z*pose.dz;
  if(along<=0 || Math.abs(z*pose.dx-x*pose.dz)>=(pose.width+other.width)/2-.3)return Infinity;
  return along-(pose.length+other.length)/2;
}
d.seekTo(from);const bus=[],car=[],overlapBus=[],overlapCar=[];
const {bodyOverlap}=await import(src+'/traffic-collisions.js');
for(let t=from+.5;t<=to;t+=.5){
  d.stepToward(t,Infinity);
  if((t-from)%2)continue;
  const states=[...d.transitStates()].filter(([,s])=>s.footprints.length);
  const packed=d.pack(()=>0),cars=[];
  for(let k=0;k<packed.carsLength;k+=11)cars.push({x:packed.cars[k+1],z:packed.cars[k+2],dx:packed.cars[k+3],dz:packed.cars[k+4],length:packed.cars[k+9],width:packed.cars[k+10]});
  for(const [id,s] of states){
    const front=s.footprints.find(f=>f.part===0)??s.footprints[0];
    let gb=Infinity,gc=Infinity;
    for(const [other,o] of states)if(other!==id)for(const f of o.footprints)gb=Math.min(gb,followGap(front,f));
    for(const c of cars){if(c.x===undefined)continue;gc=Math.min(gc,followGap(front,{x:c.x,z:c.z,dx:c.dx,dz:c.dz,length:c.length,width:c.width}));}
    if(gb<6)bus.push(gb);if(gc<6)car.push(gc);
  }
}
const q=a=>{a.sort((x,y)=>x-y);return {n:a.length,min:+a[0]?.toFixed(2),p10:+a[Math.floor(a.length*.1)]?.toFixed(2),median:+a[a.length>>1]?.toFixed(2),under1m:a.filter(x=>x<1).length};};
console.log(JSON.stringify({busBehindBus:q(bus),busBehindCar:q(car)}));
