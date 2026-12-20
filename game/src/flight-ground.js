// SPDX-License-Identifier: GPL-3.0-or-later
// Ground paths use scene metres and clockwise bearings from north (-Z).
const radians = Math.PI / 180;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = x => { x = Math.max(0, Math.min(1, x)); return x*x*(3-2*x); };
const blend = (a,b,t) => a + wrap(b-a)*t;
const distance = (a,b) => Math.hypot(b[0]-a[0], b[1]-a[1]);
const point = p => Array.isArray(p) ? [p[0],p[1]] : [p?.x,p?.z];
const valid = p => p && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// Round corners while keeping the route's endpoints and staying close to its centre line.
function rounded(points) {
  const clean=[];
  for(const p of points) if(valid(p) && (!clean.length || distance(clean.at(-1),p)>1e-4)) clean.push(p);
  if(clean.length<2) return [];
  const result=[clean[0]];
  function lineTo(p) {
    const a=result.at(-1), n=Math.max(1,Math.ceil(distance(a,p)/5));
    for(let i=1;i<=n;i++) result.push([a[0]+(p[0]-a[0])*i/n,a[1]+(p[1]-a[1])*i/n]);
  }
  for(let i=1;i<clean.length-1;i++) {
    const a=clean[i-1], b=clean[i], c=clean[i+1];
    const ab=distance(a,b), bc=distance(b,c), cut=Math.min(15,ab*.25,bc*.25);
    const p=[b[0]+(a[0]-b[0])*cut/ab,b[1]+(a[1]-b[1])*cut/ab];
    const q=[b[0]+(c[0]-b[0])*cut/bc,b[1]+(c[1]-b[1])*cut/bc];
    lineTo(p);
    for(let j=1;j<=8;j++) {
      const t=j/8, u=1-t;
      result.push([u*u*p[0]+2*u*t*b[0]+t*t*q[0],u*u*p[1]+2*u*t*b[1]+t*t*q[1]]);
    }
  }
  lineTo(clean.at(-1));
  return result;
}

// A bounded acceleration profile with continuous speed at both ends.
function speedProfile(length, v0, v1) {
  let accel=1, brake=1.2;
  if(v1*v1>v0*v0) accel=Math.max(accel,(v1*v1-v0*v0)/(2*length)*1.01);
  if(v0*v0>v1*v1) brake=Math.max(brake,(v0*v0-v1*v1)/(2*length)*1.01);
  let peak=Math.max(7,v0,v1);
  const rise=(peak*peak-v0*v0)/(2*accel), fall=(peak*peak-v1*v1)/(2*brake);
  if(rise+fall>length) peak=Math.sqrt((2*accel*brake*length+brake*v0*v0+accel*v1*v1)/(accel+brake));
  const d0=Math.max(0,(peak*peak-v0*v0)/(2*accel));
  const d1=Math.max(0,(peak*peak-v1*v1)/(2*brake));
  const t0=Math.max(0,(peak-v0)/accel), cruise=Math.max(0,length-d0-d1)/peak;
  const t1=Math.max(0,(peak-v1)/brake);
  return {duration:t0+cruise+t1, distanceAt(t,out) {
    if(t<t0) {out.speed=v0+accel*t; return v0*t+.5*accel*t*t;}
    if(t<t0+cruise) {out.speed=peak; return d0+peak*(t-t0);}
    const dt=Math.min(t1,Math.max(0,t-t0-cruise));
    out.speed=Math.max(v1,peak-brake*dt);
    return Math.min(length,d0+peak*cruise+peak*dt-.5*brake*dt*dt);
  }};
}

export function createGroundPath(movement,field,network,airPath,noseOffset=0) {
  const arrival=movement.direction==='arrival', stand=movement.stand;
  const boundary=arrival?movement.exit:movement.hold;
  if(!['arrival','departure'].includes(movement.direction) || !stand || !boundary ||
    !valid(stand.stop) || !Number.isFinite(stand.heading_deg) || !airPath) return null;
  const airTime=arrival?airPath.end:airPath.start;
  const pose={};
  if(!Number.isFinite(airTime)) return null;
  airPath.sample(airTime,pose);
  const airPoint=[pose.x,pose.z], stop=stand.stop;
  if(!valid(airPoint) || !Number.isFinite(pose.y) || !Number.isFinite(pose.heading) ||
    !Number.isFinite(pose.speed) || pose.speed<0) return null;
  let points;
  if(network) {
    if(typeof network.route!=='function') return null;
    const route=arrival?network.route(boundary,stand.id):network.route(stand.id,boundary);
    if(!route) return null;
    const line=Array.isArray(route)?route:route.points??route.polyline??route.coordinates;
    if(ArrayBuffer.isView(line) || (Array.isArray(line)&&typeof line[0]==='number')) {
      if(line.length<4||line.length%2) return null;
      points=[];
      for(let i=0;i<line.length;i+=2) points.push([line[i],line[i+1]]);
    } else {
      if(!Array.isArray(line) || line.length<2) return null;
      points=line.map(point);
    }
    if(!points.every(valid)) return null;
    // The route must run in the requested direction.
    const expected=arrival?airPoint:stop, final=arrival?stop:airPoint;
    if(distance(points[0],expected)+distance(points.at(-1),final) >
      distance(points[0],final)+distance(points.at(-1),expected)) points.reverse();
  } else points=[];
  const path=rounded(arrival?[airPoint,...points,stop]:[stop,...points,airPoint]);
  if(path.length<2) return null;
  const lengths=[0], headings=[];
  for(let i=1;i<path.length;i++) lengths.push(lengths[i-1]+distance(path[i-1],path[i]));
  const length=lengths.at(-1);
  if(length<.1) return null;
  const standHeading=stand.heading_deg*radians;
  const firstHeading=arrival?pose.heading:standHeading, lastHeading=arrival?standHeading:pose.heading;
  for(let i=0;i<path.length;i++) {
    const a=path[Math.max(0,i-1)], b=path[Math.min(path.length-1,i+1)];
    let h=Math.atan2(b[0]-a[0],a[1]-b[1]);
    const d=lengths[i], margin=Math.min(20,length/2);
    h=blend(firstHeading,h,smooth(d/margin));
    h=blend(h,lastHeading,smooth((d-(length-margin))/margin));
    headings.push(h);
  }
  const profile=speedProfile(length,arrival?pose.speed:0,arrival?0:pose.speed);
  const start=arrival?airTime:airTime-profile.duration, end=arrival?airTime+profile.duration:airTime;
  const standY=stand.elevation_m??field?.elevation_m??pose.y;
  if(!Number.isFinite(standY)) return null;
  const startY=arrival?pose.y:standY, endY=arrival?standY:pose.y;
  const boundaryPitch=Number.isFinite(pose.pitch)?pose.pitch:0;
  const boundaryBank=Number.isFinite(pose.bank)?pose.bank:0;
  return {start,end,length,sample(absoluteSeconds,out) {
    const finished=absoluteSeconds>=end;
    const t=finished?profile.duration:Math.max(0,Math.min(profile.duration,absoluteSeconds-start));
    const d=t===profile.duration?length:profile.distanceAt(t,out);
    if(t===profile.duration) out.speed=arrival?0:pose.speed;
    let lo=0, hi=lengths.length-1;
    while(hi-lo>1) {const mid=(lo+hi)>>1; if(lengths[mid]<=d) lo=mid; else hi=mid;}
    const f=Math.max(0,Math.min(1,(d-lengths[lo])/(lengths[hi]-lengths[lo])));
    out.x=path[lo][0]+(path[hi][0]-path[lo][0])*f;
    out.z=path[lo][1]+(path[hi][1]-path[lo][1])*f;
    out.y=startY+(endY-startY)*smooth(d/length);
    out.ground=out.y; out.grade=0;
    out.heading=blend(headings[lo],headings[hi],f);
    // A mapped stop is the nose-wheel target. Blend out the model offset
    // along the lead-in, preserving the exact handoff at the runway.
    const inset=noseOffset*smooth((arrival?d:length-d)/Math.min(length,Math.max(45,2*noseOffset)));
    out.x-=Math.sin(standHeading)*inset;
    out.z+=Math.cos(standHeading)*inset;
    const edge=arrival?1-smooth(d/Math.min(20,length)):smooth((d-(length-Math.min(20,length)))/Math.min(20,length));
    out.pitch=boundaryPitch*edge; out.bank=boundaryBank*edge;
    const parked=arrival?finished:absoluteSeconds<=start;
    out.phase=parked?'parked':'taxi';
    out.gear=true; out.beacon=!parked; out.nav=!parked; out.landing=false; out.strobe=false;
    return out;
  }};
}
