import {bodyOverlap,collisionIndex,interpolateBody,scheduledBodies} from './traffic-collisions.js';
import {clamp,sampleLane,stopInset} from './traffic-network.js';
import {laneOccupancy} from './traffic-transit-occupancy.js';
import {ADMISSION_CLAIM_S,ADMISSION_HORIZON_M,admissionAllowance,pathSamples} from './transit-admission.js';

const step=.5;
const busKey=row=>row.busId??row.id;

function group(rows){
  const groups=new Map();
  for(const row of rows){
    const id=busKey(row);
    let list=groups.get(id);
    if(!list)groups.set(id,list=[]);
    list.push(row);
  }
  return groups;
}

// A scheduled vehicle stops the standstill gap of cars (traffic-drivers.js) behind the body ahead of it in its own
// lane and direction, car or bus, instead of the 8 cm collision margin: two or three trolleybuses stood nose to tail
// with no gap (REPORT.md section 20). Measured from the body's front to the other's rear; a vehicle that is
// already closer may stand but not close in further.
export const transitStandstill=1.6;
export function followGap(pose,other){
  if(pose.dx*other.dx+pose.dz*other.dz<.9)return Infinity;
  const x=other.x-pose.x,z=other.z-pose.z,along=x*pose.dx+z*pose.dz;
  if(along<=0 || Math.abs(z*pose.dx-x*pose.dz)>=(pose.width+other.width)/2-.3)return Infinity;
  return along-(pose.length+other.length)/2;
}
// `partner` (knotRecovery): the one body whose padding and following gap this step ignores; real overlap with it
// stays forbidden. `fails`: a Set that receives the ids of the obstacles at the first failing fraction.
export function sweptBusClearance(previous,next,privateBodies,busBodies,clearance,partner=null,fails=null){
  let limit=1;
  for(const body of next){
    const start=previous.find(p=>p.part===body.part)??body;
    const distance=Math.hypot(body.x-start.x,body.z-start.z);
    const turn=Math.hypot(body.dx-start.dx,body.dz-start.dz)*body.length/2;
    const range=distance+turn+transitStandstill;
    const obstacles=[...privateBodies.nearby(start,range),...busBodies.nearby(start,range)];
    if(!obstacles.length)continue;
    const pad=p=>partner!=null && p.id===partner?0:clearance;
    const penetration=obstacles.map(p=>bodyOverlap(start,p,pad(p)));
    const gaps=obstacles.map(p=>followGap(start,p));
    const clear=(pose,p,i)=>{
      const depth=bodyOverlap(pose,p,pad(p));
      if(depth===0){
        if(partner!=null && p.id===partner)return true;
        const gap=followGap(pose,p);
        return gap>=transitStandstill || gap>=gaps[i]-.001;
      }
      if(!previous.length || !penetration[i] || depth>penetration[i]+.001)return false;
      return bodyOverlap(pose,p,0)<=bodyOverlap(start,p,0)+1e-7;
    };
    const safe=f=>{
      const pose=interpolateBody(start,body,f);
      return obstacles.every((p,i)=>clear(pose,p,i));
    };
    if(!previous.length && !safe(1))return 0;
    const count=Math.max(1,Math.ceil(range/.65));
    let lower=0;
    for(let i=1;i<=count;i++){
      const fraction=Math.min(limit,i/count);
      if(!safe(fraction)){
        if(fails){const pose=interpolateBody(start,body,fraction);obstacles.forEach((p,i)=>{if(!clear(pose,p,i))fails.add(p.id);});}
        let lo=lower,hi=fraction;
        for(let j=0;j<8;j++){
          const mid=(lo+hi)/2;
          if(safe(mid))lo=mid;else hi=mid;
        }
        limit=lo;
        break;
      }
      lower=fraction;
      if(fraction>=limit)break;
    }
  }
  return limit;
}

// A vehicle held upstream at red can approach its line. It should not
// reserve a whole crossing against traffic that currently has green.
function claimDistance(net,state,time,horizon){
  const front=state.footprints[0];
  if(!front)return 0;
  if(!net.unproject || !net.snap)return horizon;
  const lanePose=net.snap(net.unproject(front.x,front.z),Math.atan2(-front.dz,front.dx),9);
  if(!lanePose?.lane.signal)return horizon;
  const {lane,m}=lanePose;
  const room=lane.length-stopInset(lane,front.length)-m;
  if(room<-.03 || room>=horizon)return horizon;
  for(let ahead=0;ahead<=6;ahead+=2){
    const aspect=net.lamp(lane,time+ahead);
    if(aspect==null || aspect==='green')return horizon;
  }
  return Math.max(0,room);
}

function actualGreenFraction(net,previous,next,time) {
  const prior=previous.footprints[0],proposed=next[0];
  if(!prior || !proposed || !net.unproject || !net.snap)return 1;
  const xy=net.unproject(prior.x,prior.z),yaw=Math.atan2(-prior.dz,prior.dx);
  const approach=net.snap(xy,yaw,9);
  if(!approach?.lane.signal)return 1;
  const aspect=net.lamp(approach.lane,time);
  if(aspect==null || aspect==='green')return 1;
  const stop=approach.lane.length-stopInset(approach.lane,prior.length);
  const distance=(proposed.x-prior.x)*prior.dx+(proposed.z-prior.z)*prior.dz;
  if(distance<=0 || approach.m>stop+.03)return 1;
  const speed=previous.override?.speed??prior.speed;
  if(aspect==='amber' && speed>0 && speed**2/8>stop-approach.m)return 1;
  return clamp((stop-approach.m)/distance,0,1);
}

const emptyClaims=collisionIndex();

// Diagnostics only (REPORT.md section 20): when a Map is given, every trip in the lane network records which limit
// held its step (physical clearance, signal, crossing priority, entry claim) and the bodies in its way. Off in the
// game; the explanation does not change the step.
let explained=null;
export function explainTransit(map){explained=map;}
function blockers(previous,next,privateBodies,busBodies){
  const found=[];
  for(const body of next)for(const index of [privateBodies,busBodies])for(const other of index.nearby(body,2))
    if(other.id!==body.id && bodyOverlap(body,other,.08)>0)found.push({id:other.id,part:other.part??null,forecast:Boolean(other.forecast),
      depth:+bodyOverlap(body,other,.08).toFixed(3),gap:+(-bodyOverlap(body,other,0)).toFixed(3),
      now:+Math.max(0,...previous.map(p=>bodyOverlap(p,other,0))).toFixed(3)});
  return found;
}

// Two turning vehicles can reach a side-on standstill even though every
// individual step is collision-free. Reserve the shared stretch before
// either nose enters it. A vehicle already inside gets room for its tail.
function crossingReservations(states,scheduled,net,time){
  const horizon=32, nearby=collisionIndex(), paths=new Map(), reserved=new Map(), available=new Map();
  for(const state of states.values())for(const body of state.footprints)nearby.add(body);
  function route(id,state){
    if(!paths.has(id))paths.set(id,[...state.footprints.map(body=>({...body,aheadM:0})),
      ...scheduled.pathAhead(id,state.progress,horizon)]);
    return paths.get(id);
  }
  function canClaim(id,state,path){
    if(available.has(id))return available.get(id);
    const firstAt=path.find(p=>p.aheadM>0)?.aheadM;
    const first=path.filter(p=>p.aheadM===firstAt);
    // A queued follower or a bus at a downstream red must leave the
    // intersection free for the vehicle that can clear it now.
    const moving=first.length && sweptBusClearance(state.footprints,first,nearby,emptyClaims,.25)>.95;
    available.set(id,Boolean(moving));
    return moving;
  }
  for(const [id,a] of states){
    const first=a.footprints[0];
    if(!first)continue;
    const neighbours=new Set(nearby.nearby(first,horizon*2).map(b=>b.id));
    for(const other of neighbours){
      if(id>=other)continue;
      const b=states.get(other),second=b?.footprints[0];
      if(!second || Math.hypot(first.x-second.x,first.z-second.z)>2*horizon+18)continue;
      const left=route(id,a),right=route(other,b);
      if(left.length===a.footprints.length || right.length===b.footprints.length)continue;
      let aAt=Infinity,bAt=Infinity;
      for(const x of left)for(const y of right){
        // Vehicles on parallel tracks already follow the body ahead. Only a
        // change of direction or approaching lane separation needs a grant.
        if(x.dx*y.dx+x.dz*y.dz>.96 && first.dx*second.dx+first.dz*second.dz>.96 &&
          Math.abs((x.x-y.x)*y.dz-(x.z-y.z)*y.dx)<.7)continue;
        if(!bodyOverlap(x,y,.25))continue;
        aAt=Math.min(aAt,x.aheadM);bAt=Math.min(bAt,y.aheadM);
      }
      if(!Number.isFinite(aAt))continue;
      const open=state=>{
        const row=state.rows.find(item=>item.lane?.signal);
        return !row || net.lamp?.(row.lane,time)==='green';
      };
      const aOpen=open(a),bOpen=open(b);
      const aFree=canClaim(id,a,left),bFree=canClaim(other,b,right);
      const inside=aAt===0 || bAt===0;
      if(!inside && !aFree && !bFree)continue;
      let aFirst=aAt<=bAt;
      if(aOpen!==bOpen)aFirst=aOpen;
      if(aFree!==bFree)aFirst=aFree;
      if(inside && aAt!==bAt)aFirst=aAt===0;
      const loser=aFirst?other:id;
      // Samples are 3 m apart. Stop before the swept corridor, allowing
      // for that sampling interval and a one-metre clearance at its edge.
      const distance=Math.max(0,(aFirst?bAt:aAt)-4);
      reserved.set(loser,Math.min(distance,reserved.get(loser)??Infinity));
    }
  }
  return reserved;
}

// The nominal service predicts signal/GTFS timings. Physical movement follows
// that route at an independent per-trip clock that pauses behind actual traffic.
export function createTransitMotion(scheduled,net){
  let states=new Map(),sampleTime=null;
  // Oncoming-lane admission (transit-admission.js), only with the `busAdmission` flag. The path samples and the
  // lanes they cover depend on the trip's metre alone, so they are kept per trip until it moves on.
  const admissionOn=Boolean(net.limits?.busAdmission), admissionPaths=new Map();
  // knotUnyield: per step, the private cars whose bodies a blocked vehicle's proposed step overlaps (real overlap).
  // It lapses the first step the vehicle is no longer blocked by that car (traffic-drivers.js reads it).
  const unyieldOn=Boolean(net.limits?.knotUnyield || net.limits?.knotCorrections);
  let blocking=new Map();
  // knotRecovery: a vehicle held 10 s or more records the ids that fail its step (`blamed` on its state); a vehicle
  // in a recovery's release phase ignores the padding toward its partner (traffic-drivers.js, knot-recovery.js).
  const recoveryOn=Boolean(net.limits?.knotRecovery || net.limits?.carRelease);
  const laneTangent=(lane,m)=>sampleLane(lane,m);
  function admission(id,state,privateBodies,otherBuses){
    if(!scheduled.pathAhead || !state.footprints.length)return Infinity;
    const meter=state.rows[0]?.pose?.meter;
    let cached=admissionPaths.get(id);
    if(!cached || cached.meter!==meter || cached.progress!==state.progress){
      const samples=pathSamples(scheduled.pathAhead(id,state.progress,ADMISSION_HORIZON_M));
      const rows=new Map();
      cached={meter,progress:state.progress,samples,occupancy:bodies=>{
        let r=rows.get(bodies);if(!r)rows.set(bodies,r=laneOccupancy(net,bodies));return r;}};
      if(admissionPaths.size>=512)admissionPaths.delete(admissionPaths.keys().next().value);
      admissionPaths.set(id,cached);
    }
    const occupied=body=>{
      for(const index of [privateBodies,otherBuses])for(const other of index.nearby(body,2))
        if(other.id!==id && bodyOverlap(body,other,.08)>0)return true;
      return false;
    };
    return admissionAllowance({front:state.footprints[0],rowsNow:state.rows,samples:cached.samples,
      occupancy:cached.occupancy,laneTangent,occupied});
  }
  const rowsAt=(id,t)=>scheduled.forTrip?.(id,t)??scheduled(t).filter(row=>busKey(row)===id);
  function initialSlot(id,time,nominal,privateBodies,busBodies,entryClaims) {
    // At a seek or first area entrance, the nominal placement can already
    // be occupied by an earlier bus. Admit behind it on the same recorded
    // shape instead of leaving a bus waiting invisibly at the blocked point.
    for(const seconds of [0,1,2,4,7,11,16,24,28,32,40,52]){
      const progress=time-seconds;
      const rows=seconds?rowsAt(id,progress):nominal;
      if(!rows.length)continue;
      const footprints=scheduledBodies(rows,net);
      if(entryClaims && footprints.some(body=>entryClaims.nearby(body).some(path=>bodyOverlap(body,path,.8)>0)))continue;
      if(sweptBusClearance([],footprints,privateBodies,busBodies)===1)
        return {rows,footprints,progress};
    }
    return null;
  }
  function intent(time,horizonMetres){
    const paths=[],heads=new Map();
    for(const [id,state] of states){
      const front=state.footprints[0];
      if(!front)continue;
      // A bus wedged behind traffic cannot reserve a turn sixty metres
      // away, including against the very queue that must move to free it.
      const speed=state.override?.speed??front.speed;
      // A bus waiting for admission to an oncoming lane long enough keeps its whole intent, so approaching cars
      // stop entering the box it waits to cross (transit-admission.js).
      const claiming=state.admissionSince!=null && time-state.admissionSince>=ADMISSION_CLAIM_S;
      const horizon=!claiming && time-state.blockedSince>=6 && speed<.35?Math.min(horizonMetres,6):horizonMetres;
      let crossingRoom=claimDistance(net,state,time,Math.min(36,horizon));
      if((state.override?.speed??front.speed)<.35){
        const next=scheduled.poseForTrip?.(id,state.progress+6);
        if(next && next.meter-state.rows[0]?.pose?.meter<.5)crossingRoom=Math.min(6,crossingRoom);
      }
      heads.set(id,{...front,crossingRoom,maneuverRoom:horizon,moving:speed});
      paths.push(...(scheduled.pathAhead?.(id,state.progress,horizonMetres)??[]));
    }
    return {paths,heads};
  }
  function seed(time,displayBodies=[]){
    sampleTime=time;
    states=new Map();
    const occupied=collisionIndex(),empty=collisionIndex(),entryClaims=collisionIndex();
    for(const body of displayBodies)occupied.add(body);
    for(const [id,rows] of group(scheduled(time))){
      const slot=initialSlot(id,time,rows,empty,occupied,entryClaims);
      if(!slot){
        states.set(id,{rows:[],footprints:[],progress:time,override:{hidden:true,elapsedDelay:0,holding:true}});
        continue;
      }
      const elapsedDelay=time-slot.progress;
      const pose=slot.rows[0]?.pose;
      const override=elapsedDelay && pose?{...pose,speed:0,braking:true,elapsedDelay,holding:true}:null;
      states.set(id,{...slot,override});
      for(const body of slot.footprints)occupied.add(body);
      for(const body of scheduled.pathAhead?.(id,slot.progress,28)??[])entryClaims.add(body);
    }
    // Every other active trip of the network's timetable part runs on its own clock outside the lane network, so
    // a vehicle keeps one timeline across the coverage edge (docs/MUNICIPAL.md, traffic worker protocol).
    for(const id of scheduled.activeIds?.(time)??[])if(!states.has(id))outside(states,id,time,time,false);
  }
  function outside(target,id,time,progress,holding){
    const pose=scheduled.poseForTrip?.(id,progress);
    if(pose)target.set(id,{rows:[],footprints:[],progress,
      override:{...pose,...(holding?{speed:0,braking:true}:{}),elapsedDelay:time-progress,holding}});
  }
  function advance(time,privateBodies,displayBodies=[],release=null){
    if(unyieldOn)blocking=new Map();
    const nominal=group(scheduled(time));
    const otherBuses=collisionIndex();
    for(const body of displayBodies)otherBuses.add(body);
    for(const state of states.values())for(const body of state.footprints)otherBuses.add(body);
    const priority=scheduled.pathAhead?crossingReservations(states,scheduled,net,time):new Map();
    const nextStates=new Map();
    let entryClaims;
    for(const id of new Set([...states.keys(),...nominal.keys(),...(scheduled.activeIds?.(time)??[])])){
      const previous=states.get(id);
      const prior=previous?.progress??time;
      const oldProgress=previous?.footprints.length && time-prior>step+1
        ? scheduled.waitEnd?.(id,prior,time-step)??prior : prior;
      // Preserve the clock through coverage gaps and retain late trips beyond
      // their nominal final time while their delayed feed state still exists.
      const progress=previous?Math.min(time,oldProgress+step):time;
      const candidates=progress===time?nominal.get(id)??[]:rowsAt(id,progress);
      if(!candidates.length){
        // Outside the lane network the trip keeps its own clock (and any delay it has built up), so it does not
        // jump when it leaves or re-enters coverage.
        outside(nextStates,id,time,progress,false);
        continue;
      }
      const proposed=scheduledBodies(candidates,net);
      const entering=!previous?.footprints.length;
      if(entering && !entryClaims){
        entryClaims=collisionIndex();
        for(const [owner,state] of states)if(state.footprints.length)
          for(const body of scheduled.pathAhead?.(owner,state.progress,28)??[])entryClaims.add(body);
      }
      const entryBlocked=entering && proposed.some(body=>
        entryClaims.nearby(body).some(path=>bodyOverlap(body,path,.8)>0));
      const partner=release?.get(id)??null;
      const blame=recoveryOn && previous?.blockedSince!=null && time-previous.blockedSince>=10 ? new Set() : null;
      const cautious=entryBlocked?0:sweptBusClearance(previous?.footprints??[],proposed,privateBodies,otherBuses,undefined,partner,blame);
      const waiting=previous?.blockedSince!=null && time-previous.blockedSince>=8 && previous.override?.speed<.65;
      // At walking speed a persistent stand-off may use the actual measured
      // rectangle plus 1 mm clearance, rather than the normal comfort padding.
      // This never permits penetration or a high-speed slip past an obstacle.
      const stillClose=previous?.creeping && previous.footprints.some(body=>
        (privateBodies.nearby(body).some(other=>bodyOverlap(body,other)>0) || otherBuses.nearby(body).some(other=>bodyOverlap(body,other)>0)));
      const creep=Boolean(stillClose || waiting && (cautious<1 || previous.curveBlocked));
      const physical=creep
        ? sweptBusClearance(previous.footprints,proposed,privateBodies,otherBuses,.001,partner,blame) : cautious;
      if(unyieldOn && physical<1 && previous?.footprints.length)
        for(const body of proposed)for(const other of privateBodies.nearby(body,2))
          if(other.id!=null && bodyOverlap(body,other,0)>0)(blocking.get(id)??blocking.set(id,new Set()).get(id)).add(other.id);
      // A late bus reaches the next junction at the actual city time.
      // It cannot reuse a green promised by its original timetable.
      const currentSignal=previous?.footprints.length ? actualGreenFraction(net,previous,proposed,time) : 1;
      const routeGrant=priority.get(id)??Infinity;
      const previousMeter=previous?.rows[0]?.pose?.meter;
      const routeDistance=candidates[0]?.pose?.meter-previousMeter;
      const priorityRoom=routeDistance>0 ? Math.min(1,routeGrant/routeDistance) : 1;
      const admit=admissionOn && previous?.footprints.length ? admission(id,previous,privateBodies,otherBuses) : Infinity;
      const grant=Math.min(routeGrant,admit);
      const admissionRoom=routeDistance>0 ? Math.min(1,admit/routeDistance) : 1;
      const headroom=Math.min(physical,currentSignal,priorityRoom,admissionRoom);
      const oldBody=previous?.footprints[0],proposedBody=proposed[0];
      const metres=oldBody && proposedBody ? Math.hypot(proposedBody.x-oldBody.x,proposedBody.z-oldBody.z) : 0;
      const previousSpeed=previous?.override?.speed;
      // Recover ordinary acceleration after a physical stop instead of
      // jumping directly to the free-flow speed of the timetable sample.
      const accelerationRoom=Number.isFinite(previousSpeed) && metres>.02
        ? clamp((previousSpeed+1.15*step/2)*step/metres,0,1) : 1;
      const creepRoom=creep && metres>.02?Math.min(1,.25/metres):1;
      const fraction=Math.min(headroom,accelerationRoom,creepRoom);
      if(explained)explained.set(id,{time,entering,entryBlocked,physical,signal:currentSignal,priority:priorityRoom,
        acceleration:accelerationRoom,creep:creepRoom,fraction,blockedSince:previous?.blockedSince??null,
        ...(admissionOn?{admission:admissionRoom}:{}),
        blockers:physical<1?blockers(previous?.footprints??[],proposed,privateBodies,otherBuses):[]});
      let rows=candidates,footprints=proposed,accepted=progress,hidden=false;
      if(fraction<1 && previous && !previous.footprints.length && !previous.override?.hidden){
        // Arriving from outside the lane network into an occupied entry: wait at the edge on the trip's own
        // clock instead of being placed further back along the route.
        outside(nextStates,id,time,oldProgress,true);
        continue;
      }
      if(fraction<1){
        if(!previous?.footprints.length || previous.override?.hidden){
          const slot=initialSlot(id,progress,candidates,privateBodies,otherBuses,entryClaims);
          if(slot){
            accepted=slot.progress;rows=slot.rows;footprints=slot.footprints;
          }else{
            accepted=oldProgress;
            hidden=true;rows=[];footprints=[];
          }
        }else{
          // Speed along a timetable leg is nonlinear. The initial geometric
          // fraction can overshoot on the actual curve. Find a clear real
          // pose instead of rejecting the same whole step on every tick.
          rows=previous.rows;footprints=previous.footprints;accepted=oldProgress;
          let upper=oldProgress+(progress-oldProgress)*fraction;
          for(let attempt=0;attempt<7 && upper-accepted>0.00005;attempt++){
            const target=attempt===0 ? upper : (upper+accepted)/2;
            const candidate=rowsAt(id,target);
            const exact=scheduledBodies(candidate,net);
            if(exact.length && !(candidate[0]?.pose?.meter-previousMeter>grant+.001) &&
                sweptBusClearance(previous.footprints,exact,privateBodies,otherBuses,
                creep ? .001 : undefined,partner,blame)>=.999){
              rows=candidate;footprints=exact;accepted=target;
            }else upper=target;
          }
        }
      }
      const elapsedDelay=Math.max(0,time-accepted),nominalPose=rows[0]?.pose;
      const curveBlocked=fraction>0 && accepted===oldProgress && progress>oldProgress && !hidden;
      let override=null;
      if(hidden)override={hidden:true,elapsedDelay,holding:true};
      else if(nominalPose && (elapsedDelay>.001 || fraction<1)){
        const priorPosition=previous?.footprints[0],position=footprints[0];
        const speed=fraction<1
          ? priorPosition && position ? Math.hypot(position.x-priorPosition.x,position.z-priorPosition.z)/step : 0
          : nominalPose.speed;
        override={...nominalPose,speed,braking:nominalPose.braking || headroom<1,
          elapsedDelay,holding:headroom<1 || curveBlocked};
        rows=rows.map(row=>({...row,pose:override,speed,braking:override.braking}));
      }
      const blockedSince=headroom<1 || curveBlocked ? previous?.blockedSince??time : undefined;
      const next={rows,footprints,progress:accepted,override,blockedSince,curveBlocked,creeping:creep};
      if(blame?.size)next.blamed=blame;
      if(admissionOn && admissionRoom<1)next.admissionSince=previous?.admissionSince??time;
      nextStates.set(id,next);
      for(const body of footprints)otherBuses.add(body);
      if(entering && footprints.length)for(const body of scheduled.pathAhead?.(id,accepted,28)??[])entryClaims.add(body);
    }
    states=nextStates;sampleTime=time;
  }
  return {
    seed,advance,intent,
    rows:()=>[...states.values()].flatMap(state=>state.rows),
    bodies:()=>[...states.values()].flatMap(state=>state.footprints),
    forecast:(time)=>{
      const nominal=group(scheduled(time));
      const bodies=[];
      for(const [id,state] of states){
        if(state.override?.holding || state.rows[0]?.speed<.1)continue;
        const rows=state.override?rowsAt(id,state.progress+time-sampleTime):nominal.get(id)??[];
        bodies.push(...scheduledBodies(rows,net));
      }
      return bodies;
    },
    snapshot:()=>states,
    blockingCars:()=>blocking,
    restore:(sample,state)=>{sampleTime=sample;states=state;},
    frame:()=>{
      const poses=new Map();
      for(const [id,state] of states){
        const position=state.override??state.rows[0]?.pose;
        // The visual layer uses the same accepted half-step even for an
        // undelayed bus, whose nominal path can advance before private bodies.
        if(position)poses.set(id,state.override??{...position,elapsedDelay:0,holding:false});
      }
      return {time:sampleTime,poses};
    },
  };
}
