// SPDX-License-Identifier: GPL-3.0-or-later
import {lookupAircraft} from './aircraft.js';
import {planFlightDay,checkFlightDay} from './flight-plan.js';
import {createFlightPath,flightSpeedStatus} from './flight-path.js';
import {createGroundPath} from './flight-ground.js';
import {flightNetwork} from './flight-frame.js';

const day=86400;
export const bucketSeconds=60;

// When parking is exhausted, follow an outbound taxi lane to the edge of
// the apron. Never invent a parking spot beside a live runway exit.
function overflow(m,field,network,air,options) {
  const arrival=m.direction==='arrival', t=arrival?air.end:air.start;
  const p=air.sample(t,{});
  let stand, taxiRoute;
  if(network?.poseAt) {
    const taxi=new Set(), excluded=new Set();
    for(const [a,b,kind] of network.edges) {
      const nodes=kind==='runway'?excluded:taxi;
      if(kind!=='lead_in') { nodes.add(a); nodes.add(b); }
    }
    const candidates=[...taxi].filter(n=>!excluded.has(n));
    const distance=n=>Math.hypot(field.nodes[n][0]-p.x,field.nodes[n][1]-p.z);
    candidates.sort((a,b)=>distance(b)-distance(a));
    const start=Number.isInteger(air.exitNode)?{node:air.exitNode}:{exit:m.exit};
    for(const node of candidates) {
      const route=arrival?network.route(start,{node}):network.route({node},{hold:m.hold});
      if(!route || route.backtrack || route.length<60) continue;
      const {heading}=network.poseAt(route,arrival?route.length:0);
      stand={id:'remote-'+node,stop:field.nodes[node],heading_deg:heading};
      taxiRoute=route;
      break;
    }
  } else {
    // Only the fictional fallback has no taxi graph. Keep its remote row
    // outside the strip and spread aircraft across distinct stops.
    const side=m.sourceIndex%2?1:-1;
    stand={id:'remote',stop:[p.x+side*480,p.z+(m.sourceIndex%10)*55],heading_deg:side*90};
  }
  const route=stand && createGroundPath({...m,stand,taxiRoute},field,network?.poseAt?network:null,air,0,options);
  if(!route) throw Error('No safe route to remote parking');
  m.overflow=taxiRoute?'Remote taxiway transfer':'Synthetic remote parking';
  return route;
}

function runwayBookings(rows) {
  const bookings=rows.map(m=>({...m.runwayOccupancy,id:m.runway.id}));
  return (start,end,id,m)=>{
    const duration=end-start;
    const arrival=m.direction==='arrival';
    for(;;) {
      const clash=bookings.find(b=>b.id===id && start<b.end+1-1e-8 && start+duration>b.start-1+1e-8);
      if(!clash) break;
      start=arrival?clash.end+1:clash.start-duration-1;
    }
    bookings.push({start,end:start+duration,id});
    return start;
  };
}

function journey(m,field,network,previous,reserveCrossing) {
  const arrival=m.direction==='arrival';
  const air=createFlightPath(m,field,network);
  const {airframe}=lookupAircraft(m.visualType??m.type,m.airline);
  const noseOffset=(.5-airframe.noseGear)*airframe.length;
  // Plan backwards from line-up. An aircraft ready up to a minute early
  // queues for the previous runway user. A clear runway needs only a stop.
  const prior=previous?.runwayOccupancy;
  if(prior && prior.end>=air.runwayStart) throw Error('Runway still occupied at clearance');
  const holdSeconds=arrival?0:Math.max(1,(prior?.end??-Infinity)-(air.start-60)+1);
  const options={holdSeconds,reserveCrossing};
  let ground=m.stand && createGroundPath(m,field,network,air,noseOffset,options);
  if(ground && !Number.isInteger(m.pair) && m.occupancy
      && (ground.start<m.occupancy.start||ground.end>m.occupancy.end)) {
    m.standReason='Taxi outside reserved time';
    ground=null;
  }
  if(!ground) {
    m.standReason??='No route';
    ground=overflow(m,field,network,air,options);
  }
  return {m,air,ground,start:arrival?air.start:ground.start,end:arrival?ground.end:air.end,arrival,
    sample(t,p) {
      const taxi=arrival?t>air.end:t<air.start;
      (taxi?this.ground:air).sample(t,p);
      return m;
    }};
}

function rotations(plan,field,network) {
  const reserve=runwayBookings(plan.movements);
  const legs=plan.movements.map((m,i,rows)=>journey(m,field,network,rows[i-1],reserve));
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
        leg.m.standReason=reason;
        leg.ground=overflow(leg.m,field,network,leg.air,{holdSeconds:1,reserveCrossing:reserve});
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

export function compileDay(schedule,field,options) {
  const network=field.route?field:null;
  const config={...options,network};
  const plan=planFlightDay(schedule,field,config);
  try { checkFlightDay(schedule,plan,config); }
  catch(error) { error.dropped=plan.dropped; throw error; }
  const trips=rotations(plan,field,network);
  plan.assumptions.push({kind:'speeds',status:flightSpeedStatus},
    {kind:'path',status:'Synthetic',routing:network?'network':'straight fallback'});
  return {plan,trips};
}

export function compileService(block,networkBlock,network=null,localDate,elevation=null) {
  const {schedule,options={}}=block;
  const field=network?.runways?network:{...flightNetwork(networkBlock,schedule.airport),...network};
  if(elevation) field.terrainHeight=elevation;
  const date=options.date??schedule.date??localDate;
  const descriptors=new Map();
  function build(date) {
    const {plan,trips}=compileDay(schedule,field,{...options,date});
    for(const m of plan.movements) {
      const t=m.visualType??m.type, key=t+'/'+m.airline;
      if(!descriptors.has(key)) descriptors.set(key,lookupAircraft(t,m.airline));
      m.aircraftDescriptor=descriptors.get(key);
    }
    return {plan,trips};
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
