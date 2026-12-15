import {pointAlong,serviceIndex} from './transit-service.js';
import {laneFootprintInterval,transitFootprints,transitRig} from './transit-footprints.js';
import {shippedTransitSetback,staticTransitSetback} from './transit-stop-clearance.js';

const snapRadius=12;
// Pure memos of leaders(time) and of the paths ahead of a trip: a step asks for its own time and the next two
// seconds, so a short window suffices (120 time samples held about 16 MB; REPORT.md section 13).
const cacheSeconds=24;
const pathCacheTrips=256;
const tripSampleLimit=512;

const cellSize=24;
const spatialIndexes=new WeakMap();

function* cellKeys(x0,z0,x1,z1){
  for(let x=Math.floor(x0/cellSize);x<=Math.floor(x1/cellSize);x++)
    for(let z=Math.floor(z0/cellSize);z<=Math.floor(z1/cellSize);z++)yield x+':'+z;
}

function laneIndex(net){
  if(spatialIndexes.has(net))return spatialIndexes.get(net);
  const halfWidth=Math.max(1.3,...(net.profile?.models??[]).map(model=>model.width/2||0));
  const cells=new Map();
  for(const lane of net.lanes.values())for(const part of lane.parts){
    const x=part.x-part.dz*lane.offsetM,z=part.z+part.dx*lane.offsetM;
    const endX=x+part.dx*part.length,endZ=z+part.dz*part.length;
    const x0=Math.min(x,endX)-halfWidth,x1=Math.max(x,endX)+halfWidth;
    const z0=Math.min(z,endZ)-halfWidth,z1=Math.max(z,endZ)+halfWidth;
    const item={lane,part,x0,x1,z0,z1,grade:Boolean(lane.deck||lane.layer||lane.bridge||lane.tunnel)};
    for(const key of cellKeys(x0,z0,x1,z1)){
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(item);
    }
  }
  const value={cells,halfWidth};
  spatialIndexes.set(net,value);
  return value;
}

const layerOf=lane=>Number(lane?.layer??(lane?.bridge?1:lane?.tunnel?-1:0));

function sameLevel(anchor,lane){
  if(lane===anchor)return true;
  if(!anchor)return !lane.tunnel;
  if(Boolean(anchor.tunnel)!==Boolean(lane.tunnel) ||
    (layerOf(anchor)!==layerOf(lane) && (!anchor.deck || anchor.deck!==lane.deck)))return false;
  return anchor.deck===lane.deck || anchor.next?.some(m=>m.lane===lane) || anchor.incoming?.includes(lane);
}

// A vehicle can straddle the boundary between the approach and the deck.
// A grade-separated crossing has no lane movement joining the two levels.
function connectedLevels(anchor,body){
  if(!anchor)return;
  const levels=[];
  function atMouth(part,distance,neighbours){
    const x=part.x+distance*part.dx-part.dz*anchor.offsetM;
    const z=part.z+distance*part.dz+part.dx*anchor.offsetM;
    if(Math.hypot(body.x-x,body.z-z)>body.length+body.width+2)return;
    for(const lane of neighbours){
      const layer=layerOf(lane);
      if(layer===layerOf(anchor) || levels.some(g=>g.layer===layer && g.deck===lane.deck))continue;
      levels.push({layer,deck:lane.deck});
    }
  }
  const first=anchor.parts[0],last=anchor.parts.at(-1);
  if(first)atMouth(first,0,anchor.incoming??[]);
  if(last)atMouth(last,last.length,(anchor.next??[]).map(move=>move.lane));
  return levels.length?levels:undefined;
}

function reachesNetwork(shape,boxes) {
  return shape.some(([lon,lat],i)=>{
    const [prevLon,prevLat]=shape[i-1]??shape[i];
    return boxes.some(([w,s,e,n])=>Math.min(lon,prevLon)<=e && Math.max(lon,prevLon)>=w &&
      Math.min(lat,prevLat)<=n && Math.max(lat,prevLat)>=s);
  });
}

// All rectangles in one call belong to the same vehicle and use the network metre frame.
export function laneOccupancy(net,bodies,{anchor,xy,braking=false,pose}={}){
  if(!bodies.length)return [];
  const {cells,halfWidth}=laneIndex(net),front=bodies[0],busId=front.id,intersections=new Map();
  let nearby=false,nearbyGrade=false;
  for(const body of bodies){
    const ex=(Math.abs(body.dx)*body.length+Math.abs(body.dz)*body.width)/2;
    const ez=(Math.abs(body.dz)*body.length+Math.abs(body.dx)*body.width)/2;
    const x0=body.x-ex,x1=body.x+ex,z0=body.z-ez,z1=body.z+ez,seen=new Set();
    for(const key of cellKeys(x0-8,z0-8,x1+8,z1+8))for(const item of cells.get(key)??[]){
      if(seen.has(item))continue;
      seen.add(item);nearby=true;nearbyGrade||=item.grade;
      const {lane,part}=item;
      if(x0>item.x1 || item.x0>x1 || z0>item.z1 || item.z0>z1)continue;
      const interval=laneFootprintInterval(part,lane.offsetM,halfWidth,body);
      if(!interval || interval[1]<=interval[0])continue;
      const first=part.at+interval[0],last=part.at+interval[1],old=intersections.get(lane);
      intersections.set(lane,old?[Math.min(first,old[0]),Math.max(last,old[1])]:[first,last]);
    }
  }
  if(!nearby)return [];
  if(!xy)xy=[...net.unproject(front.x,front.z),Math.atan2(-front.dz,front.dx)];
  if(!anchor && nearbyGrade)anchor=net.snap(xy,xy[2],snapRadius)?.lane;
  const layer=layerOf(anchor);
  const footprints=bodies.map(rect=>({...rect,layer,deck:anchor?.deck,levels:connectedLevels(anchor,rect)}));
  const rows=[];
  for(const [lane,[rear,nose]] of intersections){
    if(!sameLevel(anchor,lane) && !footprints.some(body=>body.levels?.some(g=>
      g.layer===layerOf(lane) && g.deck===lane.deck)))continue;
    const m=(rear+nose)/2,length=nose-rear;
    const tangent=lane.parts.find(part=>part.at+part.length>=m)??lane.parts.at(-1);
    const along=front.dx*tangent.dx+front.dz*tangent.dz;
    rows.push({id:busId+'/'+lane.id,busId,lane,m,length,xy,width:front.width,
      speed:Math.max(0,front.speed*along),braking,footprints,pose});
  }
  if(!rows.length)rows.push({id:busId,busId,lane:null,m:0,length:0,xy,width:front.width,
    speed:front.speed,braking,footprints,pose});
  return rows;
}

// Allow for the lateral platform offsets when screening shape segments for coverage.
const coverageBoxes=net=>(net.raw.coverage?.map(area=>area.bbox)??[net.raw.bbox])
  .map(([w,s,e,n])=>[w-.002,s-.001,e+.002,n+.001]);

// The part of a timetable scheduledLeaders reads: the trips whose shape reaches the lane network, those shapes, the
// patterns and the date. The main thread sends only this to the traffic worker instead of the whole timetable
// (half the trips and shapes run outside the lane network; REPORT.md section 13). scheduledLeaders selects the
// same trips from either.
export function networkService(service,net){
  const boxes=coverageBoxes(net),shapes={};
  for(const [id,shape] of Object.entries(service.shapes))if(reachesNetwork(shape,boxes))shapes[id]=shape;
  const trips=service.trips.filter(trip=>Object.hasOwn(shapes,String(service.patterns[trip[4]].shape)));
  return {version:service.version,date:service.date,patterns:service.patterns,shapes,trips};
}

export function scheduledLeaders(service,models,api) {
  const {net}=api;
  const {cells}=laneIndex(net);
  const boxes=coverageBoxes(net);
  const shapes=new Set(Object.entries(service.shapes)
    .filter(([,shape])=>reachesNetwork(shape,boxes)).map(([id])=>id));
  const trips=service.trips.filter(trip=>shapes.has(String(service.patterns[trip[4]].shape)));
  const index=serviceIndex({...service,trips},api,models);
  const cache=new Map(), samplesByTrip=new Map();
  function poseOf(state){
    if(!state?.xy)return null;
    const {xy,meter,offset,speed,braking,indicator,rig}=state;
    return {xy,meter,offset,speed,braking,indicator,...(rig?{rig}:{})};
  }
  function sampleTrip(trip,time){
    const id=trip[0];
    let samples=samplesByTrip.get(id);
    if(!samples){
      // Samples are pure per (trip, time); keep them for the trips seen most recently, not every trip of the day.
      if(samplesByTrip.size>=tripSampleLimit)samplesByTrip.delete(samplesByTrip.keys().next().value);
      samples=new Map();samplesByTrip.set(id,samples);
    }
    if(samples.has(time))return samples.get(time);
    const state=index.state(trip,time),spec=index.body(trip);
    let rows=[];
    let pose=poseOf(state);
    if(state?.xy && spec){
      const [x,z]=net.project(state.xy),reach=spec.length/2+(spec.width??2.55)+8;
      for(const key of cellKeys(x-reach,z-reach,x+reach,z+reach)){
        if(!cells.has(key))continue;
        if(spec.joint){
          state.rig=transitRig(state,spec);
          pose={...pose,rig:state.rig};
        }
        rows=laneOccupancy(net,transitFootprints(state,spec,net.project),{
          anchor:state.boardingLane??state.mergeLanes?.[0]??state.alignedLane,xy:state.xy,braking:state.braking,pose});
        break;
      }
    }
    if(samples.size>=12)samples.delete(samples.keys().next().value);
    const sample={rows,pose,state:rows.length?state:null};
    samples.set(time,sample);
    return sample;
  }
  function leaders(time) {
    if(cache.has(time))return cache.get(time).rows;
    const byId=new Map(),rows=[];
    for(const trip of index.active(time)){
      const sample=sampleTrip(trip,time).rows;
      if(sample.length){byId.set(trip[0],sample);rows.push(...sample);}
    }
    if(cache.size>=cacheSeconds)cache.delete(cache.keys().next().value);
    cache.set(time,{rows,byId});
    return rows;
  }
  // Reserve geometry by distance so a driver approaching a junction sees the
  // intended turn even when the bus has stopped just before the crossing.
  const pathCache=new Map();
  // `includeDwell` (seedOutsideIntent, traffic-drivers.js seed): also the path of a vehicle dwelling at a stop.
  // `stride` (yieldOutsideSweep): finer samples near the vehicle, where its rear swing begins.
  leaders.pathAhead=(id,time,horizon,includeDwell=false,stride=3)=>{
    const trip=index.byId.get(id);
    if(!trip)return [];
    const {state}=sampleTrip(trip,time);
    if(!state?.shape || state.stopped && state.departure-time>4 && !includeDwell)return [];
    const spec=index.body(trip), view=stride===3?horizon:horizon+'/'+stride;
    let cache=pathCache.get(id);
    if(!cache){
      if(pathCache.size>=pathCacheTrips)pathCache.delete(pathCache.keys().next().value);
      pathCache.set(id,cache={parts:new Map(),views:new Map()});
    }
    if(cache.meter!==state.meter){cache.meter=state.meter;cache.views.clear();}
    if(cache.views.has(view))return cache.views.get(view);
    const paths=[],end=Math.min(state.shape.at(-1)[2],state.meter+horizon);
    for(let at=stride*(1+Math.floor(state.meter/stride));at<=end;at+=stride){
      let parts=cache.parts.get(at);
      if(!parts){
        const offset=state.roadOffset?.(at)??state.offset;
        const xy=state.xyAt?.(at)??pointAlong(state.shape,at,offset);
        const align=index.plan(trip).alignment?.(at,offset);
        if(!state.xyAt && align?.yaw!=null)xy[2]=align.yaw;
        const lane=align?.lane??net.snap?.(xy,xy[2],snapRadius)?.lane;
        const ahead={...state,xy,meter:at,offset,rig:undefined};
        parts=transitFootprints(ahead,spec,net.project).map((body,part)=>({
          ...body,id,part,layer:layerOf(lane),deck:lane?.deck,lane:lane?.id,levels:connectedLevels(lane,body),
        }));
        cache.parts.set(at,parts);
        if(cache.parts.size>64)cache.parts.delete(cache.parts.keys().next().value);
      }
      for(const body of parts)paths.push({...body,aheadM:at-state.meter});
    }
    cache.views.set(view,paths);
    return paths;
  };
  // A scheduled leg may already include a simulated red or queue wait.
  // Time actually lost on the street can pay off that stationary interval.
  // Passenger stops retain their full dwell, and the next movement is still
  // subject to the live light and the body-clearance gate.
  const waitEnds=new Map();
  leaders.waitEnd=(id,progress,latest)=>{
    const trip=index.byId.get(id);
    const state=trip && sampleTrip(trip,progress).state;
    if(!state || state.stopped || state.speed>.01)return progress;
    const last=waitEnds.get(id);
    if(last && last.start<=progress && progress<last.end)return Math.min(last.end,latest);
    const same=t=>{
      const pose=index.state(trip,t);
      return pose && !pose.stopped && pose.stop===state.stop && Math.abs(pose.meter-state.meter)<.001;
    };
    let lo=progress,hi=progress+1;
    if(!same(hi))return progress;
    while(hi<latest && same(hi)){lo=hi;hi=progress+(hi-progress)*2;}
    hi=Math.min(hi,latest);
    for(let i=0;i<12 && hi-lo>.004;i++){
      const mid=(hi+lo)/2;
      if(same(mid))lo=mid;else hi=mid;
    }
    waitEnds.set(id,{start:progress,end:lo});
    return lo;
  };
  leaders.forTrip=(id,time)=>{
    if(cache.has(time))return cache.get(time).byId.get(id)??[];
    const trip=index.byId.get(id);
    return trip ? sampleTrip(trip,time).rows : [];
  };
  // Trips of this timetable part that run at `time`, inside the lane network or not (traffic-transit-motion.js).
  leaders.activeIds=time=>index.active(time).map(trip=>trip[0]);
  leaders.poseForTrip=(id,time)=>{
    const trip=index.byId.get(id);
    return trip ? sampleTrip(trip,time).pose : null;
  };
  // Shipped with the scene when it matches this network, timetable and calculation (traffic-sim.js); otherwise
  // computed at the first request.
  leaders.holdSetback=api.setbacks ? shippedTransitSetback(api.setbacks) : staticTransitSetback(net,index,trips);
  return leaders;
}
