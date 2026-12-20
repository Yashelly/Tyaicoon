// SPDX-License-Identifier: GPL-3.0-or-later
import {lookupAircraft} from './aircraft.js';
import {planFlightDay,checkFlightDay} from './flight-plan.js';
import {createFlightPath,flightSpeedStatus} from './flight-path.js';
import {createGroundPath,exitTangent} from './flight-ground.js';

const day=86400;
export const bucketSeconds=60;

// A short, explicitly synthetic hold replaces an unavailable parking leg.
// Keep the boundary pose and speed continuous even when there is no stand.
function overflow(m,air,reason) {
  m.standReason=reason;
  m.overflow='Synthetic holding position';
  const arrival=m.direction==='arrival', t0=arrival?air.end:air.start;
  const p=air.sample(t0,{});
  // A synthetic quarter turn clears the runway when no stand is
  // reachable. The aircraft slows to rest, then waits for 30 seconds.
  const radius=Math.max(50,p.speed*p.speed/2);
  const length=radius*Math.PI/2, brake=arrival?2*length/p.speed:0;
  const side=m.exit?.id?.endsWith('L')?-1:1;
  return {start:arrival?t0:t0-30,end:arrival?t0+brake+30:t0,sample(t,out) {
    const u=brake?Math.max(0,Math.min(1,(t-t0)/brake)):0;
    const heading=p.heading+side*Math.PI*.5*u*(2-u);
    out.x=p.x+side*radius*(Math.cos(p.heading)-Math.cos(heading));
    out.z=p.z+side*radius*(Math.sin(p.heading)-Math.sin(heading));
    out.y=p.y; out.heading=heading; out.ground=p.ground; out.grade=p.grade;
    out.pitch=p.pitch; out.bank=p.bank; out.gear=1;
    out.speed=p.speed*(1-u);
    out.phase=out.speed>0?'taxi':'hold';
    out.landing=false; out.strobe=false; out.beacon=true; out.nav=true;
    return out;
  }};
}

function journey(m,field,network) {
  const arrival=m.direction==='arrival';
  let routeError;
  if(network && m.stand) {
    try {
      if(!arrival && network.holdFor)
        m.hold=network.holdFor(m.runway.id,m.end.designator,m.stand.id)??m.hold;
      m.taxiRoute=arrival?network.route(m.exit,m.stand.id):network.route(m.stand.id,m.hold);
      if(!m.taxiRoute) routeError=network.reason||'No route';
      // Graph lead-offs begin at the tangent point on the runway centre line.
      if(arrival && network.poseAt)
        m.exitTangent=exitTangent(m.taxiRoute,field.nodes[m.exit.node]);
    } catch(error) { routeError=error.message; }
  }
  const air=createFlightPath(m,field);
  const {airframe}=lookupAircraft(m.visualType??m.type,m.airline);
  const noseOffset=(.5-airframe.noseGear)*airframe.length;
  let ground=null;
  if(!routeError && m.stand) {
    try { ground=createGroundPath(m,field,network,air,noseOffset); }
    catch(error) { routeError=error.message; }
  }
  delete m.taxiRoute;
  if(ground && !Number.isInteger(m.pair) && m.occupancy
      && (ground.start<m.occupancy.start||ground.end>m.occupancy.end)) {
    routeError='Taxi outside reserved time';
    ground=null;
  }
  ground??=overflow(m,air,routeError||m.standReason||'No route');
  return {m,air,ground,start:arrival?air.start:ground.start,end:arrival?ground.end:air.end,arrival,
    sample(t,p) {
      const taxi=arrival?t>air.end:t<air.start;
      (taxi?this.ground:air).sample(t,p);
      return m;
    }};
}

function rotations(plan,field,network) {
  const legs=plan.movements.map(m=>{
    try { return journey(m,field,network); }
    catch(error) {
      const issue={kind:'path unavailable',sourceIndex:m.sourceIndex,reason:error.message};
      plan.issues.push(issue);
      plan.dropped.push(issue);
      return null;
    }
  });
  const result=[];
  for(let i=0;i<legs.length;i++) {
    const a=legs[i];
    if(!a) continue;
    const m=a.m,b=legs[m.pair];
    if(b) {
      if(!a.arrival) continue;
      if(!a.m.overflow && !b.m.overflow && a.end<=b.start) {
        const change=(a.end+b.start)/2;
        result.push({start:a.start,end:b.end,sample(t,p) {
          return t<change?a.sample(t,p):b.sample(t,p);
        }});
        continue;
      }
    }
    if(m.pair!==null) {
      const reason=b?'Taxi routes exceed turnaround or are unavailable':'Incomplete turnaround';
      for(const leg of b?[a,b]:[a]) {
        leg.m.pair=null;
        leg.ground=overflow(leg.m,leg.air,reason);
        if(leg.arrival) leg.end=leg.ground.end;
        else leg.start=leg.ground.start;
      }
    }
    if(m.overflow) plan.issues.push({kind:m.overflow,sourceIndex:m.sourceIndex,reason:m.standReason});
    else if(m.occupancy) {
      if(a.arrival) a.end=Math.max(a.end,m.occupancy.end);
      else a.start=Math.min(a.start,m.occupancy.start);
    }
    result.push(a);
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
  const descriptors=new Map();
  function build(date) {
    const config={...options,date,network};
    const plan=planFlightDay(schedule,field,config);
    checkFlightDay(schedule,plan,{...config,allowDropped:true});
    for(const m of plan.movements) {
      const t=m.visualType??m.type, key=t+'/'+m.airline;
      if(!descriptors.has(key)) descriptors.set(key,lookupAircraft(t,m.airline));
    }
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
  return {...current,buckets,field,descriptors:[...descriptors.values()]};
}
