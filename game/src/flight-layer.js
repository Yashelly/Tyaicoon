// SPDX-License-Identifier: GPL-3.0-or-later
import * as T from 'three';
import {createAircraftLayer} from './aircraft.js';
import {flightLamps} from './flight-lamps.js';
import {mixedBodies} from './flight-batch.js';
import {bucketSeconds,compileService} from './flight-service.js';

const pad=n=>String(n).padStart(2,'0');
export function flightDetails(m) {
  const arrival=m.direction==='arrival';
  const labels=[m.airline_name,m.airline].filter(Boolean).join(' · ');
  const estimates=['runway '+m.end.designator,'path'];
  if(m.typeStatus!=='Observed') estimates.unshift(m.type+' model');
  if(m.stand&&!m.standReason) estimates.push('stand '+(m.stand.ref??m.stand.id));
  if(m.status?.airline==='Estimated'||m.status?.airline==='Derived') estimates.push('carrier');
  const title=m.flight_number||m.callsign||(arrival?'Arrival':'Departure');
  return [title,(labels||'Carrier unknown')+' · '+m.type,
    (arrival?'From ':'To ')+(m.other_airport||m.other_iata||'unknown')+' · '+
      pad(Math.floor(m.minute/60))+':'+pad(m.minute%60)+' local',
    'Modelled: '+estimates.join(', ')];
}

function openCard(m) {
  const card=document.createElement('aside');
  card.className='flight-card';
  card.setAttribute('aria-label','Flight details');
  const close=document.createElement('button');
  close.type='button'; close.textContent='×'; close.setAttribute('aria-label','Close flight details');
  close.onclick=()=>card.remove();
  card.append(close);
  for(const [i,line] of flightDetails(m).entries()) {
    const row=document.createElement(i===0?'strong':i===3?'small':'div');
    row.textContent=line;
    card.append(row);
  }
  document.body.append(card);
  return card;
}

export function createFlightLayer({scene,block,airfields,network=null,date,profile={},atlas}) {
  const capacity=40;
  let service=compileService(block,airfields,network,date);
  const bodies=mixedBodies(capacity,atlas), fleet=createAircraftLayer({capacity,bodies,lamps:flightLamps});
  const frustum=new T.Frustum(), vp=new T.Matrix4(), sphere=new T.Sphere();
  const possible=new Array(capacity),shown=new Array(capacity);
  const phone=profile.name==='low'||profile.name==='minimal';
  let count=0,card=null,lastNight=null;
  scene.add(fleet.group);

  function frame(camera,time,night,localDate) {
    if(localDate && !block.options?.date && !block.schedule.date && service.plan.date!==localDate)
      service=compileService(block,airfields,network,localDate);
    if(lastNight!==night) { fleet.setNight(night); lastNight=night; }
    const seconds=((time%86400)+86400)%86400;
    const candidates=service.buckets[Math.floor(seconds/bucketSeconds)];
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    let visible=0;
    for(let i=0;i<candidates.length;i++) {
      const c=candidates[i];
      if(seconds<c.start||seconds>=c.end) continue;
      sphere.center.set(c.x,c.y,c.z); sphere.radius=c.radius;
      if(!frustum.intersectsSphere(sphere)) continue;
      const r=c.target,p=r.pose;
      r.m=r.trip.sample(seconds-r.offset,p);
      sphere.center.set(p.x,p.y,p.z); sphere.radius=46;
      if(!frustum.intersectsSphere(sphere)) continue;
      const d=camera.position.distanceTo(sphere.center);
      if(d>Math.min(camera.far,night?24000:18000)) continue;
      r.distance=d;
      let j=visible;
      while(j>0 && possible[j-1].distance>d) {
        if(j<capacity) possible[j]=possible[j-1];
        j--;
      }
      if(j<capacity) { possible[j]=r; visible=Math.min(capacity,visible+1); }
    }
    const changed=count>0||visible>0;
    for(let i=0;i<visible;i++) possible[i].retain=true;
    for(let i=0;i<count;i++) {
      const r=shown[i];
      if(!r.retain) { r.handle.dispose(); r.handle=null; }
      shown[i]=null;
    }
    count=visible;
    for(let i=0;i<count;i++) {
      const r=shown[i]=possible[i],p=r.pose,m=r.m;
      r.retain=false;
      const level=i<(phone?6:12)&&r.distance<(phone?350:650)?'near':
        i<(phone?18:32)&&r.distance<(phone?1500:2400)?'mid':'far';
      if(!r.handle) r.handle=fleet.createAircraft(m.type,m.airline,level);
      else r.handle.setLevel(level);
      const l=r.lights;
      l.navigation=p.nav; l.beacon=p.beacon; l.strobe=p.strobe; l.landing=p.landing; l.logo=night;
      l.taxi=p.phase==='taxi'||p.phase==='lineup';
      l.ground=p.ground??p.y;
      l.grade=p.grade??0;
      const agl=Math.max(0,p.y-l.ground);
      l.wash=night?(l.taxi?.36:.52)*Math.max(0,1-agl/45)**2:0;
      r.handle.setGear(p.gear);
      r.handle.setLights(l);
      r.handle.setPose(p,p.heading,p.pitch,p.bank);
    }
    fleet.setTime(seconds);
    return changed;
  }
  function pick(position,camera,canvas,padding=5,maxDistance=Infinity) {
    card?.remove(); card=null;
    const point=new T.Vector3();
    let hit=null,best=Infinity;
    for(let i=0;i<count;i++) {
      const r=shown[i],p=r.pose;
      if(r.distance>maxDistance+5) continue;
      point.set(p.x,p.y+2,p.z).project(camera);
      if(Math.abs(point.z)>1) continue;
      const error=Math.hypot((position.x-point.x)*canvas.clientWidth,(position.y-point.y)*canvas.clientHeight)/2;
      const size=r.handle.airframe.length*.5*camera.projectionMatrix.elements[5]*canvas.clientHeight/(2*r.distance);
      if(error<=padding+size && error<best) { best=error; hit=r; }
    }
    if(!hit) return false;
    card=openCard(hit.m);
    return true;
  }
  return {frame,pick,get service(){return service;},
    stats:()=>({visible:count,drawCalls:count?2:0,triangles:count?bodies.mesh.geometry.index.count/3:0,
      paintBytes:bodies.mesh.material.map.userData.bytes??0,
      movements:service.plan.movements.length,day:service.plan.date,
      aircraft:shown.slice(0,count).map(r=>({number:r.m.flight_number,...r.pose}))}),
    dispose(){card?.remove(); fleet.dispose();}};
}
