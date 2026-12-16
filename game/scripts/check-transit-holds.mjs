// SPDX-License-Identifier: GPL-3.0-or-later
import {fileURLToPath} from 'node:url';
// Scheduled vehicles the lane simulation holds: why (the limit of the step) and what is in the way, chained.
// GAME_SRC=<another game/src> compares a tree. usage: node game/scripts/check-transit-holds.mjs <scene dir> <from> <to> [minHeldSeconds=60]
import {readFileSync} from 'node:fs';
const src=process.env.GAME_SRC??fileURLToPath(new URL('../src', import.meta.url));
const {createTrafficState}=await import(src+'/traffic-sim.js');
const {explainTransit}=await import(src+'/traffic-transit-motion.js');
const [dir,fromArg,toArg,minArg='60']=process.argv.slice(2);
const scene=JSON.parse(readFileSync(dir+'/scene.json','utf8'));
const sim=createTrafficState(JSON.parse(readFileSync(dir+'/'+scene.trafficNetwork.file,'utf8')),scene.roadTraffic,scene.clock.date);
const setbacks=scene.transitSetbacks?{lanes:JSON.parse(readFileSync(dir+'/'+scene.transitSetbacks.file,'utf8')).lanes}:null;
sim.attachService(JSON.parse(readFileSync(dir+'/'+scene.liveTransit.file,'utf8')),scene.liveTransit.models,setbacks);
const d=sim.drivers,from=+fromArg,to=+toArg,why=new Map(),since=new Map();
d.seekTo(from);
for(let t=from+.5;t<=to;t+=.5){
  if(t>to-1)explainTransit(why);
  d.stepToward(t,Infinity);
  for(const [id,s] of d.transitStates()){if(s.override?.holding && s.footprints.length)since.set(id,since.get(id)??t);else since.delete(id);}
}
explainTransit(null);
const states=d.transitStates();
const held=[...since].filter(([,t])=>to-t>=+minArg).map(([id,t])=>({id,held:to-t}));
const where=id=>{const f=states.get(id)?.footprints[0];if(!f)return null;const [lon,lat]=sim.net.unproject(f.x,f.z);return [+lon.toFixed(5),+lat.toFixed(5)];};
const limit=e=>!e?'no explanation':e.entryBlocked?'entry claimed':[['physical',e.physical],['signal',e.signal],['priority',e.priority],['acceleration',e.acceleration],['creep',e.creep]].filter(([,v])=>v<1).map(([k,v])=>k+' '+v.toFixed(2)).join(', ')||'fraction 1 (curve?)';
console.log('held >= '+minArg+' s at '+to+':',held.length);
for(const h of held.sort((a,b)=>b.held-a.held)){
  const e=why.get(h.id);
  console.log(h.id.padEnd(30),'held',h.held,'s',JSON.stringify(where(h.id)),'|',limit(e),'| in the way:',JSON.stringify((e?.blockers??[]).slice(0,4).map(b=>({...b,heldToo:since.has(b.id)?to-since.get(b.id):undefined}))));
}
