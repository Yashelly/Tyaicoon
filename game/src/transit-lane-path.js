// Stage 1 of docs/MUNICIPAL.md: a scheduled vehicle drives a lane sequence through a junction instead of its
// offset timetable shape. The harness writes the junctions, their transit connectors and the way sequence of each
// shape (transit-junctions-<hash>.json, scene.json `transitJunctions`); this module turns them into one composite path
// per shape, built once at load:
//   today's shape path | 20 m blend | lanes and connectors | 20 m blend | today's shape path.
// The composite keeps the shape's metres as its parameter (the lane path's length is spread linearly over the window),
// so timetable positions, stop calls and the vehicle's clock are unchanged, and a vehicle never switches path while it
// drives. Anything that does not fit (a lane id missing or of another length, another shape geometry, a joint without
// a connector) falls back to today's path for that junction or shape, with the reason kept in `report`.
import {pointAlong,projectLanePosition} from './transit-service.js';
import {sampleLane} from './traffic-network.js';

export const LANE_PATH_VERSION=1;
const blendM=20, laneChangeM=30, laneChangeMinM=15, sampleM=.5, joinGapM=.15, connectorGapM=.3, lengthTolerance=.05;
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);

// FNV-1a (32 bit) over the shape's points as little-endian int32 triples: round(lon·1e7), round(lat·1e7),
// round(metre·10). The harness computes the same value from the shipped shape (no text formatting involved).
export function shapeHash(shape){
  let h=0x811c9dc5;
  const bytes=new Uint8Array(4),view=new DataView(bytes.buffer);
  for(const p of shape)for(const v of [Math.round(p[0]*1e7),Math.round(p[1]*1e7),Math.round(p[2]*10)]){
    view.setInt32(0,v,true);
    for(const b of bytes){h^=b;h=Math.imul(h,0x01000193)>>>0;}
  }
  return h.toString(16).padStart(8,'0');
}

// Read the junction file against this lane network. A junction is refused when any lane it references is missing or
// of another length (±5 cm); its connectors are then unknown to every shape.
export function compileLanePaths(file,net){
  const report={version:LANE_PATH_VERSION,network:file?.network??null,junctions:[],shapes:{}};
  const connectorsByPair=new Map(),accepted=new Set();
  if(!file || file.version!==1 || !Array.isArray(file.junctions)){
    report.refused='the file is missing or of another version';
    return {pathFor:()=>null,report};
  }
  // The file states the length of every lane it references (`lanes`: id -> lengthM, as the network it was written
  // with); a lane that is missing here or of another length refuses its junction.
  const laneCheck=id=>{
    const l=net.lanes.get(id),expected=file.lanes?.[id];
    if(!l)return 'lane '+id+' is not in the network';
    if(expected==null)return 'the file gives no length for lane '+id;
    const actual=l.lengthM??l.length;
    if(Math.abs(actual-expected)>lengthTolerance)return 'lane '+id+' is '+actual+' m long, the file has '+expected+' m';
    return null;
  };
  const byJunction=new Map();
  for(const c of file.connectors??[]){
    if(!byJunction.has(c.junction))byJunction.set(c.junction,[]);
    byJunction.get(c.junction).push(c);
  }
  for(const j of file.junctions){
    const ids=new Set([...(j.approaches??[]).map(a=>a.lane),...(byJunction.get(j.id)??[]).flatMap(c=>[c.from,c.to])]);
    let reason=null;
    for(const id of ids){reason=laneCheck(id);if(reason)break;}
    for(const c of byJunction.get(j.id)??[]){
      if(reason)break;
      if(c.status!=='blocked' && (!Array.isArray(c.points) || c.points.length<2))reason='connector '+c.id+' has no polyline';
    }
    report.junctions.push({id:j.id,nodes:j.nodes,accepted:!reason,reason});
    if(reason)continue;
    accepted.add(j.id);
    for(const c of byJunction.get(j.id)??[]){
      if(c.status==='blocked')continue;
      const points=c.points.map(p=>net.project(p));
      connectorsByPair.set(c.from+'>'+c.to,{...c,xz:points});
    }
  }
  const paths=new Map();
  function pathFor(id,shape,todayAt){
    if(paths.has(id))return paths.get(id);
    const sequence=file.sequences?.[id],expected=file.shapeHashes?.[id]??sequence?.shapeHash;
    let result=null,reason;
    if(!sequence)reason=null;
    else if(expected!==shapeHash(shape))reason='the shape geometry differs from the file (shapeHash)';
    else{
      try{result=buildLanePath(sequence,shape,net,connectorsByPair,todayAt);}
      catch(error){reason=error.message;}
    }
    if(sequence)report.shapes[id]=result?{path:'composite',from:result.mIn,to:result.mOut,metres:result.length,
      laneChanges:result.laneChanges,connectors:result.connectors,trims:result.trims,
      blendInM:+result.blendIn.toFixed(1),blendOutM:+result.blendOut.toFixed(1)}:{path:'today',reason};
    paths.set(id,result);
    return result;
  }
  return {pathFor,report};
}

function pieceList(sequence){
  const pieces=sequence.pieces??sequence.sequence??sequence;
  if(!Array.isArray(pieces) || !pieces.length)throw Error('the sequence is empty');
  const list=[];
  for(const p of pieces){
    if(p[0]==null)throw Error('the sequence leaves the lane graph inside its window');
    const piece={way:Number(p[0]),direction:p[1],from:p[2],to:p[3]},last=list.at(-1);
    // Consecutive pieces on the same way and direction (a way split by a node the route passes straight) are one.
    if(last && last.way===piece.way && last.direction===piece.direction)last.to=piece.to;
    else list.push(piece);
  }
  return list;
}

// Lanes of one way and direction near a point of the shape, grouped by segment (from/to nodes); the segment whose
// lanes lie closest wins and all its parallel lanes are returned.
function lanesAt(net,shape,meter,piece){
  const xy=pointAlong(shape,meter),[x,z]=net.project(xy);
  let best=null;
  for(const l of net.near(x,z,25)){
    if(l.way!==piece.way || l.direction!==piece.direction)continue;
    const fit=projectLanePosition(net,l,xy,[x,z]);
    if(!fit || fit.heading<.8)continue;
    const along=Math.max(0,-fit.m,fit.m-l.length);
    const score=Math.abs(fit.distance)+along*4;
    if(!best || score<best.score-1e-9)best={score,segment:l.from+'/'+l.to};
  }
  if(!best)throw Error('no lane of way '+piece.way+' '+piece.direction+' at metre '+meter.toFixed(1));
  return [...net.lanes.values()].filter(l=>l.way===piece.way && l.direction===piece.direction &&
    l.from+'/'+l.to===best.segment);
}

// Nearest metre of a lane's centre line (its offset applied) to a projected point, whatever the point's heading.
function onLane(lane,x,z){
  let best=null;
  for(const p of lane.parts){
    const ox=p.x-p.dz*lane.offsetM,oz=p.z+p.dx*lane.offsetM;
    const d=Math.max(0,Math.min(p.length,(x-ox)*p.dx+(z-oz)*p.dz));
    const distance=Math.hypot(ox+d*p.dx-x,oz+d*p.dz-z);
    if(!best || distance<best.distance)best={m:p.at+d,distance};
  }
  return best;
}
// A direct join: the next lane starts where this one ends and runs on in the same heading (within 10°). Any turn
// needs a connector from the file; a vehicle never turns on a lane joint.
function directJoin(a,b){
  const p=sampleLane(a,a.length),q=sampleLane(b,0);
  return Math.hypot(p.x-q.x,p.z-q.z)<=joinGapM && p.dx*q.dx+p.dz*q.dz>=Math.cos(10*Math.PI/180);
}

// Lane graph search along the way sequence. A step is a direct join (the next lane starts where this one ends), a
// harness connector, or one lane change to a parallel lane of the same segment. Costs prefer bus lanes, then the
// kerb lane, then fewer lane changes.
function chooseChain(net,pieces,starts,ends,connectorsByPair,startGap=()=>0,endGap=()=>0){
  const endIds=new Set(ends.map(l=>l.id)),last=pieces.length-1;
  const pieceOf=(l,k)=>{
    if(l.way===pieces[k].way && l.direction===pieces[k].direction)return k;
    if(k<last && l.way===pieces[k+1].way && l.direction===pieces[k+1].direction)return k+1;
    return -1;
  };
  const laneCost=l=>(l.transit?0:1)+.2*(Math.max(...[l,...(l.siblings??[])].map(s=>s.offsetM??0))-(l.offsetM??0));
  const open=[],seen=new Map();
  // Each metre between today's path and a lane at the window's ends costs 2, so the blends join today's path at its
  // own lane where the route allows (a lane is 3.2 m: more than a lane change inside the window costs).
  for(const l of starts)open.push({cost:laneCost(l)+2*startGap(l),lane:l,k:0,prev:null,step:'start',changed:false});
  const outgoing=new Map();
  for(const c of connectorsByPair.values()){
    if(!outgoing.has(c.from))outgoing.set(c.from,[]);
    outgoing.get(c.from).push(c);
  }
  while(open.length){
    open.sort((a,b)=>a.cost-b.cost);
    const node=open.shift(),key=node.lane.id+'#'+node.k+'#'+node.changed+'#'+Boolean(node.final);
    if(seen.has(key))continue;
    seen.set(key,node);
    if(node.k===last && endIds.has(node.lane.id) && !node.final){
      open.push({...node,cost:node.cost+2*endGap(node.lane),final:true});
    }
    if(node.final){
      const chain=[];
      for(let n=node;n;n=n.prev)chain.unshift(n);
      return chain;
    }
    const push=(lane,step,extra,connector=null,changed=false)=>{
      const k=pieceOf(lane,node.k);
      if(k<0)return;
      open.push({cost:node.cost+extra+laneCost(lane),lane,k,prev:node,step,connector,changed});
    };
    for(const c of outgoing.get(node.lane.id)??[]){
      const to=net.lanes.get(c.to);
      if(to)push(to,'connector',0,c);
    }
    for(const m of node.lane.next??[]){
      if(connectorsByPair.has(node.lane.id+'>'+m.lane.id))continue;
      if(directJoin(node.lane,m.lane))push(m.lane,'join',0);
    }
    if(!node.changed)for(const s of node.lane.siblings??[])if(s.from===node.lane.from && s.to===node.lane.to)
      push(s,'change',5,null,true);
  }
  return null;
}

// The composite lane path of one shape window, sampled every half metre in the network's projected metres.
export function buildLanePath(sequence,shape,net,connectorsByPair,todayAt=null){
  const pieces=pieceList(sequence),mIn=pieces[0].from,mOut=pieces.at(-1).to;
  if(!(mOut-mIn>15))throw Error('the window is shorter than its two blends');
  const starts=lanesAt(net,shape,mIn+1,pieces[0]),ends=lanesAt(net,shape,mOut-1,pieces.at(-1));
  const gapAt=m=>{
    if(!todayAt)return ()=>0;
    const [x,z]=net.project(todayAt(m));
    return lane=>onLane(lane,x,z).distance;
  };
  const chain=chooseChain(net,pieces,starts,ends,connectorsByPair,gapAt(mIn));
  if(!chain)throw Error('no lane chain with connectors follows the way sequence');
  const startXY=pointAlong(shape,mIn),endXY=pointAlong(shape,mOut);
  const xs=[],zs=[],laneIds=[],kinds=[],connectorIds=[];
  const add=(x,z,laneId,kind,connectorId=null)=>{
    const n=xs.length;
    if(n && Math.hypot(x-xs[n-1],z-zs[n-1])<.05)return;
    xs.push(x);zs.push(z);laneIds.push(laneId);kinds.push(kind);connectorIds.push(connectorId);
  };
  let laneChanges=0,connectors=0,trims=0;
  // Group the chain into lane runs: a run is one segment (a lane, or a lane and its changed sibling).
  const runs=[];
  for(const node of chain){
    if(node.step==='change'){runs.at(-1).changeTo=node.lane;laneChanges++;continue;}
    runs.push({lane:node.lane,enter:node.step,connector:node.connector??null,changeTo:null});
    if(node.connector)connectors++;
  }
  const project=(lane,xy)=>onLane(lane,...net.project(xy)).m;
  for(let r=0;r<runs.length;r++){
    const run=runs[r],next=runs[r+1],lane=run.lane;
    if(run.connector){
      const c=run.connector;
      const half=c.xz.length/2;
      c.xz.forEach(([x,z],i)=>{if(i>=(run.skip??0))add(x,z,i<half?c.from:c.to,'connector',c.id);});
    }
    let from=r===0?project(lane,startXY):0;
    if(run.connector){
      const fit=onLane(lane,...run.connector.xz.at(-1));
      if(fit.distance>connectorGapM)throw Error('connector '+run.connector.id+' does not end on lane '+lane.id);
      from=fit.m;
    }
    let to=lane.length;
    if(!next)to=project(run.changeTo??lane,endXY);
    else if(next.connector){
      const fit=onLane(run.changeTo??lane,...next.connector.xz[0]);
      if(fit.distance>connectorGapM)throw Error('connector '+next.connector.id+' does not start on lane '+(run.changeTo??lane).id);
      to=fit.m;
    }
    // Centimetre overlaps are rounding of the written metres: the connectors meet.
    if(to<from && from-to<=.05)to=from;
    if(to<from){
      // A short lane between two connectors (a joint of a few metres) whose next connector starts before the last one
      // ends on it: leave the first connector where the next one starts, if the two meet within 0.3 m there, and drive
      // no lane in between.
      const start=(next?.connector?.xz??[])[0];
      if(!next && run.connector){
        // The window ends on this lane before its connector has reached the lane's centre line for good: the path
        // ends on the connector, at its last point before the window's end.
        while(xs.length>2){
          const fit=onLane(lane,xs.at(-1),zs.at(-1));
          if(fit.distance>.5 || fit.m<=to)break;
          xs.pop();zs.pop();laneIds.pop();kinds.pop();connectorIds.pop();
        }
        trims++;continue;
      }
      if(!start)throw Error('lane '+lane.id+' is driven backwards');
      if(!run.connector){
        // The window starts on this lane after the next connector has already left it: the path starts on that
        // connector, at its first point past the window's start.
        const head=next.connector.xz.findIndex(([x,z])=>{const fit=onLane(lane,x,z);return fit.distance>.5 || fit.m>=from;});
        if(head<0)throw Error('lane '+lane.id+' is driven backwards: the window starts past its connector');
        next.skip=head;trims++;continue;
      }
      // First choice: keep this connector whole and enter the next one where it passes the same lane metre.
      const head=next.connector.xz.findIndex(([x,z])=>{const fit=onLane(lane,x,z);return fit.distance>.5 || fit.m>=from;});
      if(head>0 && Math.hypot(next.connector.xz[head][0]-xs.at(-1),next.connector.xz[head][1]-zs.at(-1))<=connectorGapM){
        next.skip=head;trims++;continue;
      }
      while(xs.length>1){
        const fit=onLane(lane,xs.at(-1),zs.at(-1));
        if(fit.distance>.5 || fit.m<=to)break;
        xs.pop();zs.pop();laneIds.pop();kinds.pop();connectorIds.pop();
      }
      if(Math.hypot(xs.at(-1)-start[0],zs.at(-1)-start[1])>connectorGapM)
        throw Error('lane '+lane.id+' is driven backwards: its connectors overlap by '+(from-to).toFixed(2)+' m');
      trims++;
      continue;
    }
    // A lane change runs over the first stretch with room: after the entry blend, before the exit.
    let c0=Infinity,c1=Infinity;
    if(run.changeTo){
      const earliest=from+(r===0?blendM+2:2),latest=to-(next?2:blendM+2);
      const length=Math.min(laneChangeM,latest-earliest);
      if(length<laneChangeMinM)throw Error('no room for a lane change on lane '+lane.id);
      c0=earliest;c1=earliest+length;
    }
    const a=lane.offsetM??0,b=(run.changeTo?.offsetM)??a;
    for(let m=from;m<=to+1e-9;m=Math.min(to,m+sampleM)){
      const f=smooth((m-c0)/(c1-c0||1)),offset=a+(b-a)*f;
      const p=sampleLane(lane,m,offset);
      add(p.x,p.z,(run.changeTo&&f>=.5)?run.changeTo.id:lane.id,run.changeTo&&m>c0&&m<c1?'change':'lane');
      if(m>=to)break;
    }
  }
  // Vertices closer than 0.3 m to the one before (a direct joint whose lanes meet within 0.15 m, a lane sample
  // beside a connector's first point) would turn the heading by tens of degrees over a few centimetres: drop them.
  for(let i=1;i<xs.length-1;){
    if(Math.hypot(xs[i]-xs[i-1],zs[i]-zs[i-1])<.3){xs.splice(i,1);zs.splice(i,1);laneIds.splice(i,1);kinds.splice(i,1);connectorIds.splice(i,1);}
    else i++;
  }
  if(xs.length<4)throw Error('the lane path is too short');
  const n=xs.length,s=new Float64Array(n),x=Float64Array.from(xs),z=Float64Array.from(zs),yaw=new Float64Array(n);
  for(let i=1;i<n;i++)s[i]=s[i-1]+Math.hypot(x[i]-x[i-1],z[i]-z[i-1]);
  // Vertex headings: the mean of the two neighbouring segments, so the heading turns smoothly along a curve.
  for(let i=0;i<n;i++){
    const a=Math.max(0,i-1),b=Math.min(n-1,i+1);
    yaw[i]=Math.atan2(-(z[b]-z[a]),x[b]-x[a]);
  }
  const lanes=laneIds.map(id=>net.lanes.get(id));
  // Blends stay on the straight lane part before the first connector and after the last: 20 m, or shorter where the
  // window gives less room (at least 5 m), so a vehicle never swerves onto its lane inside a junction.
  // The straight part runs until the first connector, or until the lane itself turns by more than a degree.
  const k=s[n-1]/(mOut-mIn),straight=Math.PI/180;
  const turnsAt=(from,step)=>{
    for(let i=from;i>=0 && i<n;i+=step){
      if(kinds[i]==='connector')return i;
      if(Math.abs(Math.atan2(Math.sin(yaw[i]-yaw[from]),Math.cos(yaw[i]-yaw[from])))>straight)return i;
    }
    return step>0?n-1:0;
  };
  const room=(metres)=>Math.max(5,Math.min(blendM,metres-2));
  const blendIn=room(s[turnsAt(1,1)]/k),blendOut=room((s[n-1]-s[turnsAt(n-2,-1)])/k);
  return {mIn,mOut,blendIn,blendOut,length:s[n-1],s,x,z,yaw,lanes,kinds,connectorIds,laneChanges,connectors,trims,net};
}

function locate(path,meter){
  const k=path.length/(path.mOut-path.mIn),t=Math.max(0,Math.min(path.length,(meter-path.mIn)*k));
  let lo=0,hi=path.s.length-1;
  while(lo+1<hi){const mid=(lo+hi)>>1;if(path.s[mid]<=t)lo=mid;else hi=mid;}
  const f=(t-path.s[lo])/((path.s[hi]-path.s[lo])||1);
  const d=path.yaw[hi]-path.yaw[lo];
  return {i:f<.5?lo:hi,x:path.x[lo]+f*(path.x[hi]-path.x[lo]),z:path.z[lo]+f*(path.z[hi]-path.z[lo]),
    yaw:path.yaw[lo]+Math.atan2(Math.sin(d),Math.cos(d))*f};
}

// Wrap today's road path and alignment of one pattern with a shape's lane path. Outside the window both are today's;
// inside, the position comes from the lane path, mixed with today's over the 20 m blends at both ends.
export function composeRoad(base,alignment,path){
  if(!path)return {road:base,alignment};
  const {mIn,mOut,net}=path;
  const weight=m=>m<=mIn||m>=mOut?0:Math.min(smooth((m-mIn)/path.blendIn),smooth((mOut-m)/path.blendOut));
  function lanePoint(m){
    const p=locate(path,m),[lon,lat]=net.unproject(p.x,p.z);
    return {lon,lat,yaw:p.yaw,lane:path.lanes[p.i]};
  }
  function mixed(m){
    const w=weight(m),l=lanePoint(m);
    if(w>=1)return [l.lon,l.lat];
    const b=base.xyAt(m);
    return [b[0]+w*(l.lon-b[0]),b[1]+w*(l.lat-b[1])];
  }
  function xyAt(m){
    if(m<=mIn||m>=mOut)return base.xyAt(m);
    const w=weight(m);
    if(w>=1){const l=lanePoint(m);return [l.lon,l.lat,l.yaw];}
    const p=mixed(m),a=mixed(m-.25),b=mixed(m+.25),mx=111320*Math.cos(p[1]*Math.PI/180);
    return [p[0],p[1],Math.atan2((b[1]-a[1])*111132,(b[0]-a[0])*mx)];
  }
  const road={offsetAt:base.offsetAt,xyAt,lanePath:path};
  const composite=alignment?(meter,fallback)=>{
    const today=alignment(meter,fallback);
    if(meter<=mIn||meter>=mOut||weight(meter)<.5)return today;
    const l=lanePoint(meter);
    return {...today,lane:l.lane??today?.lane,yaw:l.yaw};
  }:alignment;
  return {road,alignment:composite};
}

// What a metre of a composite path is, for the stage-1 checks: today's path outside the window, a blend at either
// end, a lane, a lane change or a connector inside; with the lane ids at that point.
export function lanePathAt(path,meter){
  if(!path || meter<=path.mIn || meter>=path.mOut)return {kind:'today'};
  const p=locate(path,meter);
  if(meter<path.mIn+path.blendIn)return {kind:'blend',end:'entry',lane:path.lanes[p.i]?.id,yaw:p.yaw};
  if(meter>path.mOut-path.blendOut)return {kind:'blend',end:'exit',lane:path.lanes[p.i]?.id,yaw:p.yaw};
  return {kind:path.kinds[p.i],lane:path.lanes[p.i]?.id,connector:path.connectorIds[p.i],index:p.i,yaw:p.yaw};
}
export const LANE_PATH_BLEND_M=blendM;
