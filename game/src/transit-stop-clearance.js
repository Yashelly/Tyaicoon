import {stopInset} from './traffic-network.js';
import {laneFootprintInterval,transitStaticFootprints} from './transit-footprints.js';

const cellSize=32;
const stride=2;
// Sampled poses are pure functions of (variant, metre) and are shared by the lanes of one junction. One bounded
// cache for all variants: a 256-entry cache per variant held about 60 MB on the city network
// (docs/evidence/ux-mobile/REPORT.md section 13).
const poseCacheSize=8192;
const poseKeyStride=2**21;  // sampled metres are whole, even and below this along any shape
const junctionCell=60;
const stopSearch=24;
const spatialMargin=20;
const crossingAlignment=Math.cos(Math.PI/9);
const layerOf=lane=>Number(lane?.layer??(lane?.bridge?1:lane?.tunnel?-1:0));

function* cells(x0,z0,x1,z1){
  for(let x=Math.floor(x0/cellSize);x<=Math.floor(x1/cellSize);x++)
    for(let z=Math.floor(z0/cellSize);z<=Math.floor(z1/cellSize);z++)yield x+':'+z;
}

function routeSegments(net,variants){
  const grid=new Map();
  const bboxes=(net.raw.coverage?.map(region=>region.bbox)??[net.raw.bbox])
    .map(([w,s,e,n])=>[w-.001,s-.001,e+.001,n+.001]);
  for(const [shape,versions] of variants){
    for(let i=1;i<shape.length;i++){
      const a=shape[i-1],b=shape[i];
      if(!bboxes.some(([w,s,e,n])=>Math.min(a[0],b[0])<=e && Math.max(a[0],b[0])>=w &&
        Math.min(a[1],b[1])<=n && Math.max(a[1],b[1])>=s))continue;
      const [x,z]=net.project(a),[X,Z]=net.project(b);
      const segment={x,z,X,Z,from:a[2],to:b[2],versions};
      for(const key of cells(Math.min(x,X),Math.min(z,Z),Math.max(x,X),Math.max(z,Z))){
        if(!grid.has(key))grid.set(key,[]);
        grid.get(key).push(segment);
      }
    }
  }
  return grid;
}

function within(segment,{x0,z0,x1,z1}){
  let lo=0,hi=1;
  for(const [start,end,min,max] of [[segment.x,segment.X,x0,x1],[segment.z,segment.Z,z0,z1]]){
    const d=end-start;
    if(Math.abs(d)<1e-8){
      if(start<min || start>max)return null;
      continue;
    }
    const a=(min-start)/d,b=(max-start)/d;
    lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
  }
  if(lo>hi)return null;
  const length=segment.to-segment.from;
  return [segment.from+length*lo,segment.from+length*hi];
}

function controlled(lane){
  return lane.signal || lane.crossings?.length || lane.controls?.some(control=>
    ['signal','stop','yield'].includes(control.kind));
}
function sharesLevel(lane,anchor){
  return layerOf(lane)===layerOf(anchor) || Boolean(lane.deck && lane.deck===anchor?.deck) ||
    lane.next?.some(movement=>movement.lane===anchor) || lane.incoming?.includes(anchor);
}

// Version of the setback calculation below. Scenes ship the setbacks as derived data computed with it
// (game/scripts/derive-transit-setbacks.mjs, harness/transit_setbacks.py); a file of another version, or of another
// network or timetable, is ignored and the setbacks are computed here instead.
export const SETBACK_VERSION=1;
// Setbacks read from a scene's derived file ({lanes: [[lane id, metres], ...]}, zero for every other lane that can
// ask). No geometry is sampled at all.
export function shippedTransitSetback(file){
  const metres=new Map(file.lanes);
  return lane=>metres.get(lane.id)??0;
}
// Every lane that can ask for a setback (drivers ask at a junction inset), for the derived file.
export const setbackLanes=net=>[...net.lanes.values()].filter(lane=>lane.junctionInset!=null);
export function staticTransitSetback(net,index,trips){
  const result=new WeakMap(),variants=new Map(),registrations=new Set();
  const profile=net.profile?.models??[];
  const halfWidth=Math.max(1.3,...profile.map(model=>model.width/2||0));
  const maxCarLength=Math.max(5.5,...profile.map(model=>model.length??0));
  const shortLength=Math.max(16,maxCarLength+6);
  for(const trip of trips){
    const pattern=index.data.patterns[trip[4]],shape=index.data.shapes[pattern.shape],spec=index.body(trip);
    if(!shape || !spec)continue;
    const key=[trip[4],spec.length,spec.width,Boolean(spec.joint)].join('/');
    if(registrations.has(key))continue;
    registrations.add(key);
    if(!variants.has(shape))variants.set(shape,[]);
    variants.get(shape).push({trip,spec,key:registrations.size*poseKeyStride});
  }
  let grid;
  const poses=new Map();
  function geometry(variant,meter){
    const cacheKey=meter>=0 && meter<poseKeyStride ? variant.key+meter : null;
    const cached=cacheKey!=null && poses.get(cacheKey);
    if(cached)return cached;
    const {road,alignment}=index.roadFor(variant.trip),xy=road.xyAt(meter);
    const anchor=alignment?.(meter,road.offsetAt(meter))?.lane;
    const entering=alignment?.(meter-variant.spec.length,road.offsetAt(meter-variant.spec.length))?.lane;
    const footprint=transitStaticFootprints({
      trip:variant.trip,meter,xy,xyAt:road.xyAt,speed:0,
    },variant.spec,net.project);
    const pose={anchor,entering,footprint};
    if(cacheKey==null)return pose;
    if(poses.size>=poseCacheSize)poses.delete(poses.keys().next().value);
    poses.set(cacheKey,pose);
    return pose;
  }
  function compute(lane){
    let setback=0;
    const direct=controlled(lane);
    const pockets=lane.next?.map(move=>move.lane)
      .filter(link=>link.length<=shortLength && controlled(link))??[];
    if(direct || pockets.length){
      grid??=routeSegments(net,variants);
      const junctions=new Set([lane.to,...pockets.map(pocket=>pocket.to)]);
      const forbidden=[];
      for(const part of lane.parts){
        if(part.at+part.length<lane.length-stopSearch)continue;
        const x=part.x-part.dz*lane.offsetM,z=part.z+part.dx*lane.offsetM;
        const X=x+part.dx*part.length,Z=z+part.dz*part.length;
        const area={x0:Math.min(x,X)-spatialMargin,z0:Math.min(z,Z)-spatialMargin,
          x1:Math.max(x,X)+spatialMargin,z1:Math.max(z,Z)+spatialMargin};
        const seen=new Set(),sampled=new Map();
        for(const key of cells(area.x0,area.z0,area.x1,area.z1))for(const segment of grid.get(key)??[]){
          if(seen.has(segment))continue;
          seen.add(segment);
          const range=within(segment,area);
          if(!range)continue;
          for(const variant of segment.versions){
            let done=sampled.get(variant);
            if(!done){done=new Set();sampled.set(variant,done);}
            const first=stride*Math.floor(range[0]/stride),last=stride*Math.ceil(range[1]/stride);
            for(let metre=first;metre<=last;metre+=stride){
              if(done.has(metre))continue;
              done.add(metre);
              const {anchor,entering,footprint}=geometry(variant,metre);
              if(!sharesLevel(lane,anchor) || anchor && !junctions.has(anchor.from) && !junctions.has(anchor.to))continue;
              // Upstream of a short pocket the reserve protects the crossing
              // movement. Transit arriving in the upstream queue already
              // waits behind its own lane's leading vehicle.
              if(!direct && (anchor===lane || entering===lane))continue;
              for(const body of footprint){
                // Parallel transit occupies its own queue. A bend can sweep across a waiting lane.
                if(Math.abs(body.dx*part.dx+body.dz*part.dz)>crossingAlignment)continue;
                const interval=laneFootprintInterval(part,lane.offsetM,halfWidth,body);
                if(!interval || part.at+interval[1]<lane.length-stopSearch)continue;
                forbidden.push([part.at+interval[0]-.65,part.at+interval[1]+maxCarLength+.65]);
              }
            }
          }
        }
      }
      // Move only through the forbidden intervals connected to the proposed
      // line. An earlier sweep does not force a setback when a full safe
      // vehicle length fits beyond it.
      forbidden.sort((a,b)=>b[1]-a[1]);
      // Start from the position of the front bumper at the actual line.
      // A safe pocket beyond that line is inaccessible during a red.
      let front=lane.length-stopInset(lane,0);
      for(const [from,to] of forbidden)if(from<front && front<=to)front=from;
      setback=lane.length-Math.max(0,front);
    }
    return setback;
  }
  // A setback is a pure function of the lane. At the first request it is computed for every lane that can ask
  // (drivers ask at a junction inset), in spatial order so that the lanes of one junction reuse the sampled poses
  // (about half the pose samples of request order); then the poses and the segment grid are released, and the
  // steady state samples no geometry (REPORT.md section 13).
  let prepared=false;
  function prepare(){
    prepared=true;
    const order=[];
    let i=0;
    for(const lane of net.lanes?.values()??[]){
      if(lane.junctionInset==null)continue;
      const p=lane.parts.at(-1);
      order.push({lane,cx:Math.floor((p.x+p.dx*p.length)/junctionCell),cz:Math.floor((p.z+p.dz*p.length)/junctionCell),i:i++});
    }
    order.sort((a,b)=>a.cx-b.cx || a.cz-b.cz || a.i-b.i);
    for(const {lane} of order)result.set(lane,compute(lane));
    poses.clear();grid=null;
  }
  return function holdSetback(lane){
    if(!prepared)prepare();
    if(result.has(lane))return result.get(lane);
    const setback=compute(lane);
    result.set(lane,setback);
    return setback;
  };
}
