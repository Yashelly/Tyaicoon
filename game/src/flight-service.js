// SPDX-License-Identifier: GPL-3.0-or-later
import {lookupAircraft} from './aircraft.js';
import {planFlightDay,checkFlightDay} from './flight-plan.js';
import {createFlightPath,flightSpeedStatus} from './flight-path.js';
import {createGroundPath} from './flight-ground.js';

const day=86400;
export const bucketSeconds=60;

// A turn owns one body throughout. A route failure ends the visible journey at
// the runway boundary, never a jump across an airport or a guessed graph edge.
function journey(m,field,network) {
  if(network?.holdFor && m.stand && m.direction==='departure') {
    m.hold=network.holdFor(m.runway.id,m.end.designator,m.stand.id)??m.hold;
  }
  const air=createFlightPath(m,field);
  const {airframe}=lookupAircraft(m.type,m.airline);
  const noseOffset=(.5-airframe.noseGear)*airframe.length;
  let ground=createGroundPath(m,field,network,air,noseOffset);
  if(ground && !Number.isInteger(m.pair) && m.occupancy
      && (ground.start<m.occupancy.start||ground.end>m.occupancy.end)) {
    m.standReason='Taxi outside reserved time';
    ground=null;
  }
  if(m.stand&&!ground&&!m.standReason) m.standReason='No route';
  const arrival=m.direction==='arrival';
  const start=arrival?air.start:ground?.start??air.start;
  const end=arrival?ground?.end??air.end:air.end;
  return {m,air,ground,start,end,arrival,
    sample(t,p) {
      const taxi=ground && (arrival?t>air.end:t<air.start);
      (taxi?ground:air).sample(t,p);
      return m;
    }};
}

function rotations(plan,field,network) {
  const legs=plan.movements.map(m=>journey(m,field,network));
  const result=[];
  for(let i=0;i<legs.length;i++) {
    const a=legs[i], m=a.m, b=m.pair===null?null:legs[m.pair];
    if(b && a.ground && b.ground) {
      if(!a.arrival) continue;
      if(a.end>b.start) throw Error('Taxi routes exceed turnaround time');
      const change=(a.end+b.start)/2;
      result.push({start:a.start,end:b.end,sample(t,p) {
        return t<change?a.sample(t,p):b.sample(t,p);
      }});
    } else {
      if(a.ground && !b && m.occupancy) {
        if(a.arrival) a.end=Math.max(a.end,m.occupancy.end);
        else a.start=Math.min(a.start,m.occupancy.start);
      }
      result.push(a);
    }
  }
  return result;
}

// Minute bounds let the viewer reject distant and off-screen legs before evaluating
// the exact pose. Sample both boundaries and allow 5 s of travel at 150 m/s.
function index(rotations,offset,buckets) {
  const pose={};
  for(const trip of rotations) {
    const first=Math.max(0,trip.start+offset),last=Math.min(day,trip.end+offset);
    if(!(last>first)) continue;
    const target={trip,offset,pose:{},handle:null,lights:{},distance:Infinity};
    for(let i=Math.floor(first/bucketSeconds);i<Math.ceil(last/bucketSeconds);i++) {
      const start=Math.max(first,i*bucketSeconds),end=Math.min(last,(i+1)*bucketSeconds);
      let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
      for(let t=start;;t=Math.min(t+5,end)) {
        trip.sample(t-offset,pose);
        minX=Math.min(minX,pose.x); maxX=Math.max(maxX,pose.x);
        minY=Math.min(minY,pose.y); maxY=Math.max(maxY,pose.y);
        minZ=Math.min(minZ,pose.z); maxZ=Math.max(maxZ,pose.z);
        if(t===end) break;
      }
      const radius=Math.hypot(maxX-minX,maxY-minY,maxZ-minZ)/2+420;
      buckets[i].push({target,start,end,x:(minX+maxX)/2,y:(minY+maxY)/2,z:(minZ+maxZ)/2,radius});
    }
  }
}

export function compileService(block,networkBlock,network=null,localDate) {
  const {schedule,options={}}=block;
  if(networkBlock?.version!==1) throw Error('Expected airfield_network version 1');
  const field=networkBlock.airfields.find(f=>f.id===schedule.airport);
  if(!field) throw Error('Schedule airport missing from airfield network');
  const date=options.date??schedule.date??localDate;
  function build(date) {
    const config={...options,date};
    const plan=planFlightDay(schedule,field,config);
    checkFlightDay(schedule,plan,config);
    plan.assumptions.push({kind:'speeds',status:flightSpeedStatus},
      {kind:'path',status:'Synthetic',routing:network?'network':'straight fallback'});
    return {plan,trips:rotations(plan,field,network)};
  }
  const current=build(date);
  const buckets=Array.from({length:day/bucketSeconds},()=>[]);
  index(current.trips,0,buckets);
  // A dated example loops as one day. Weekly tables use the adjacent weekdays.
  for(const offset of [-day,day]) {
    const adjacent=schedule.date?current:build(new Date(Date.parse(date+'T00:00Z')-offset*1000).toISOString().slice(0,10));
    index(adjacent.trips,offset,buckets);
  }
  return {...current,buckets,field};
}
