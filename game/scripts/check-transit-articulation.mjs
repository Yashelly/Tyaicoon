// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('transit-articulation');
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {createTrafficState} from '../src/traffic-sim.js';
import {pointAlong,serviceIndex} from '../src/transit-service.js';
import {transitFootprints,transitRig} from '../src/transit-footprints.js';
import {parseArgs} from './lib/browser.mjs';

const options=parseArgs(process.argv.slice(2),{
  scene:host.scene,
  output:'output/playwright/traffic-scenarios/transit-articulation.json',
});
required(options, 'scene');

const read=async file=>JSON.parse(await readFile(file,'utf8'));
const scene=await read(options.scene);
const local=file=>join(dirname(options.scene),file);
const [network,data]=await Promise.all([
  read(local(scene.trafficNetwork.file)),read(local(scene.liveTransit.file)),
]);
const traffic=createTrafficState(network,scene.roadTraffic,scene.clock.date);
const index=serviceIndex(data,traffic,scene.liveTransit.models),project=traffic.net.project;
const fixtures = options.fixtures ? await read(options.fixtures) : host.fixtures;
if (!fixtures?.length) throw Error('Supply --fixtures with a list of {id, stop, straightJoin?}');
const radiansPerDegree=Math.PI/180;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const round=v=>Math.round(v*1000)/1000;

function summarize(pairs){
  const values=pairs.map(v=>v/radiansPerDegree).sort((a,b)=>a-b);
  return {p95:round(values[Math.floor((values.length-1)*.95)]),maximum:round(values.at(-1))};
}

function measureAxle(previous,current,previousYaw,currentYaw){
  const [x,z]=project(previous),[X,Z]=project(current);
  const midYaw=previousYaw+wrap(currentYaw-previousYaw)/2;
  return {distance:Math.hypot(X-x,Z-z),slip:Math.abs(wrap(Math.atan2(z-Z,X-x)-midYaw))};
}

function sample(view,rig){
  view.joint.push(Math.abs(rig.bend));
  view.limited+=Number(Boolean(rig.limited));
  if(view.previous){
    const p=view.previous;
    const front=measureAxle(p.poweredAxle,rig.poweredAxle,p.xy[2],rig.xy[2]);
    const trailer=measureAxle(p.tailAxle,rig.tailAxle,p.tailAxle[2],rig.tailAxle[2]);
    if(front.distance>.03 && trailer.distance>.03){
      view.front.push(front.slip);
      view.trailer.push(trailer.slip);
    }else if(p.meter===rig.meter && front.distance<1e-7 && trailer.distance<1e-7)view.stationary++;
  }
  view.previous=rig;
}

function series(){return {joint:[],front:[],trailer:[],limited:0,stationary:0,previous:null};}
function metrics(view){
  assert.ok(view.front.length>25,'Expected moving samples in the selected bridge area');
  return {movingSamples:view.front.length,unchangedStationarySamples:view.stationary,atJointLimit:view.limited,
    poweredAxleSlipDegrees:summarize(view.front),trailerAxleSlipDegrees:summarize(view.trailer),
    jointAngleDegrees:summarize(view.joint)};
}

const routes=fixtures.map(({id,stop,straightJoin})=>{
  const trip=index.byId.get(id);
  assert.ok(trip,'Expected dated trip '+id);
  const spec=index.body(trip),plan=index.plan(trip),pattern=data.patterns[trip[4]];
  const stopIndex=pattern.stops.findIndex(code=>data.stops[code][0]===stop);
  assert.ok(spec.joint && stopIndex>=0,'Expected articulated bridge case '+id);
  const [,lon,lat]=data.stops[pattern.stops[stopIndex]],[cx,cz]=project([lon,lat]);
  const arrival=plan.times[stopIndex*2];
  assert.ok(Number.isFinite(arrival),'Expected a finite nominal arrival for '+id);
  const before=series(),after=series(),snapshots=[];
  for(let tenth=Math.floor((arrival-260)*10);tenth<=(arrival+180)*10;tenth++){
    const time=tenth/10,state=index.state(trip,time);
    if(!state?.xy)continue;
    const [x,z]=project(state.xy);
    if(Math.hypot(x-cx,z-cz)>135){before.previous=after.previous=null;continue;}
    const reference=pointAlong(state.shape,state.meter,state.offset);
    reference[2]=plan.alignment?.(state.meter,state.offset)?.yaw??reference[2];
    const legacy={...state,xy:reference,xyAt:undefined};
    const original=transitRig(legacy,spec);
    const updated=transitRig(state,spec);
    sample(before,original);
    sample(after,updated);
    if(tenth%10===0)snapshots.push({time,meter:round(state.meter),model:updated.xy,poweredAxle:updated.poweredAxle,
      trailerAxle:updated.tailAxle,jointAngle:round(updated.bend/radiansPerDegree),
      legacy:{model:original.xy,poweredAxle:original.poweredAxle,trailerAxle:original.tailAxle,
        jointAngle:round(original.bend/radiansPerDegree)},
      footprints:transitFootprints({...state,rig:updated},spec,project).map(({x,z,dx,dz,length,width})=>({x,z,dx,dz,length,width}))});
  }
  const straightLink=straightJoin && (() => {
    const [from,to]=straightJoin, samples=[];
    for(let meter=from;meter<=to;meter+=.5){
      const xyAt=plan.road.xyAt,rig=transitRig({meter,xyAt,xy:xyAt(meter)},spec);
      samples.push({meter,yawDegrees:round(rig.xy[2]/radiansPerDegree),lane:plan.alignment?.(meter,0).lane?.id});
    }
    return {rangeMetres:straightJoin,samples};
  })();
  return {id,route:trip[1],stop,vehicle:spec.id,nominalArrival:arrival,gateRadiusMetres:135,straightLink,
    legacy:metrics(before),current:metrics(after),snapshots};
});

const result={sourceDate:data.date,scene:options.scene,roadNetwork:scene.trafficNetwork.file,timetable:scene.liveTransit.file,
  basis:'Nominal route geometry at 0.1-second intervals within each bridge gate. The legacy reference uses the prior midpoint and rear-heading formula on the same station and corridor inputs.',
  routes};
await mkdir(dirname(options.output),{recursive:true});
await writeFile(options.output,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({output:options.output,routes:routes.map(({snapshots,...metrics})=>metrics)},null,2));
