// SPDX-License-Identifier: GPL-3.0-or-later
import {course,destinations,resolveArrival,directory,registered,confirmDeparture} from './journey-directory.js';
import {journeyPath} from './journey-path.js';
import {flightNetwork} from './flight-frame.js';
import {createAircraftLayer} from './aircraft.js';
import {flightLamps} from './flight-lamps.js';
import './journey.css';

const code=a=>a.iata||a.icao;
const add=(parent,tag,text,cls)=>{
  const el=document.createElement(tag);
  if(cls) el.className=cls;
  el.textContent=text;
  parent.append(el);
  return el;
};

export function onField(field,x,z) {
  // Keep the hit area close to mapped runways and parking, even for an
  // aerodrome whose reference point is in a grassy infield.
  if(field.stands?.some(s=>Math.hypot(s.stop[0]-x,s.stop[1]-z)<95)) return true;
  return field.runways.some(r=>{
    const [[a,b],[c,d]]=r.ends.map(end=>end.threshold);
    const dx=c-a,dz=d-b;
    const t=Math.max(0,Math.min(1,((x-a)*dx+(z-b)*dz)/(dx*dx+dz*dz)));
    return Math.hypot(x-a-dx*t,z-b-dz*t)<Math.max(55,r.width_m);
  });
}

export async function prepareJourney(ticket,data) {
  const book=await directory(location.href);
  const fields=data.airfield_network.airfields;
  const airports=book.home.airports.filter(a=>fields.some(f=>f.id===a.icao));
  if(!airports.length) return null;
  let arrival;
  if(ticket && airports.some(a=>a.icao===ticket.toAirport)) {
    const {cities}=await book.list();
    arrival=resolveArrival(book.home,cities,ticket);
  }
  return {arrival,install:options=>install({...options,data,book,airports,arrival})};
}

function install({scene,controls,camera,model,data,frame,book,airports,arrival,reducedMotion,redraw,select}) {
  const fields=new Map();
  for(const a of airports) {
    const field=flightNetwork(data.airfield_network,a.icao,frame,data.terrain?.datum_m);
    field.terrainHeight=(x,z)=>model.elevation(x,z);
    fields.set(a,field);
  }
  const [west,south,east,north]=data.bbox;
  const bounds=[...model.project([west,north]),...model.project([east,south])];
  const dialog=add(document.body,'dialog','','trip-picker');
  dialog.setAttribute('aria-label','Fly to another city');
  const present=add(document.body,'div','','trip-stage');
  present.hidden=true;
  const chip=add(document.body,'button','','trip-open');
  chip.hidden=true;
  let active=null,near,revision=0;
  chip.onclick=()=>open(near);
  dialog.addEventListener('click',e=>{if(e.target===dialog) dialog.close();});

  async function open(here,message) {
    if(!here||active) return;
    select();
    const version=++revision;
    dialog.replaceChildren();
    const panel=add(dialog,'section','');
    const close=add(panel,'button','×','trip-close');
    close.setAttribute('aria-label','Close destinations');
    close.onclick=()=>dialog.close();
    add(panel,'small',here.icao+'   /   '+here.name);
    add(panel,'h2','Fly to another city');
    const notice=add(panel,'p',message||'Checking destinations…');
    if(!dialog.open) dialog.showModal();
    if(message) return;
    try {
      const {cities,live}=await book.list();
      if(version!==revision||!dialog.open) return;
      const routes=destinations(book.home,cities,here.icao);
      const online=live && navigator.onLine;
      const listed=registered(book.home,cities,here.icao);
      notice.textContent=!routes.length?'No other airports have joined yet.':
        !online?'Saved destinations · Connect to check availability.':
        !listed?'This airport is waiting for registry approval.':
        'You’ll open another builder’s site. Check the address. Flying needs no login or payment.';
      const list=add(panel,'div','','trip-options');
      for(const route of routes) {
        const {city,airport,url}=route;
        const row=add(list,'button','');
        add(row,'b',code(airport));
        const text=add(row,'span','');
        add(text,'strong',city.name);
        add(text,'span',airport.name+' · '+airport.icao);
        add(text,'small',url.host+(url.pathname==='/'?'':url.pathname));
        add(row,'i','↗').setAttribute('aria-hidden','true');
        row.disabled=!online||!listed;
        row.onclick=async()=>{
          for(const button of list.children) button.disabled=true;
          notice.textContent='Checking this route…';
          const selected=await confirmDeparture(book,here.icao,route).catch(()=>null);
          if(version!==revision||!dialog.open) return;
          if(!selected||!navigator.onLine) {
            notice.textContent='Route unavailable. Reopen destinations to refresh the list.';
            return;
          }
          dialog.close();
          begin(here,selected);
        };
      }
    } catch {notice.textContent='Destinations are temporarily unavailable.';}
  }

  function begin(here,other) {
    const outbound=Boolean(other.url);
    const from=outbound?here:other.airport,to=outbound?other.airport:here;
    let fleet;
    try {
      const path=journeyPath(fields.get(here),outbound?'departure':'arrival',course(here,other.airport),{bounds});
      fleet=createAircraftLayer({capacity:1,lamps:flightLamps});
      const plane=fleet.createAircraft('A320','TYC','near');
      scene.add(fleet.group);
      active={path,here,other,outbound,plane,fleet,prior:controls.pose(),enabled:controls.enabled,
        elapsed:0,last:null};
      controls.cancelMotion();
      controls.enabled=false;
      document.body.classList.add('in-journey');
      chip.hidden=true;
      present.replaceChildren();
      present.hidden=false;
      const ticket=add(present,'div','','trip-ticket');
      add(ticket,'small','TYAICOON AIR   /   A320');
      add(ticket,'strong',code(from)+'   →   '+code(to));
      add(ticket,'span',outbound?'To '+other.city.name+' · '+other.url.host:'From '+other.city.name);
      active.progress=add(ticket,'progress','');
      active.progress.max=path.duration;
      active.progress.setAttribute('aria-label','Flight progress');
      const skip=add(present,'button',outbound?'Skip flight':'Skip landing');
      skip.onclick=()=>finish(true);
      skip.focus({preventScroll:true});
      active.welcome=add(present,'div','','trip-welcome');
      active.welcome.setAttribute('role','status');
      active.welcome.hidden=true;
      add(active.welcome,'small','Welcome to');
      add(active.welcome,'strong',book.home.name);
      redraw();
    } catch(error) {
      console.warn('Journey unavailable',error);
      if(active) finish(false); else fleet?.dispose();
      if(outbound) open(here,'This runway is unavailable for departure.');
    }
  }

  function finish(travel) {
    const trip=active;
    if(!trip) return;
    active=null;
    const {outbound,here,path,prior,enabled,fleet,other}=trip;
    fleet.group.removeFromParent();
    fleet.dispose();
    controls.enabled=enabled;
    near=null;
    document.body.classList.remove('in-journey');
    present.hidden=true;
    present.replaceChildren();
    if(outbound) {
      controls.flyTo(prior,{instant:true});
      if(travel && navigator.onLine) {
        // Do not leak a private scene, share URL or game settings to another host.
        const link=document.createElement('a');
        link.href=other.url.href;
        link.rel='noreferrer noopener';
        link.referrerPolicy='no-referrer';
        link.click();
      } else if(travel) open(here,'Connect to travel to another city.');
    } else {
      const end=path.sample(path.duration);
      controls.flyTo({target:{x:end.x,y:model.elevation(end.x,end.z),z:end.z},
        distance:620,azimuth:-end.heading,polar:.85},{instant:true});
    }
    redraw();
  }
  function key(event) {
    if(!active||event.key!=='Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(false);
  }
  function reset() {finish(false);}
  function visibility() {
    // A suspended browser tab can outlive the listing that authorized the trip.
    if(document.hidden && active?.outbound) reset();
  }
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('keydown',key,true);
  window.addEventListener('pagehide',reset);
  function paint(time,night) {
    const t=active;
    if(!t) {
      const {x,z}=controls.target;
      const current=controls.getDistance()<3500 && airports.find(a=>onField(fields.get(a),x,z));
      if(current!==near) {
        near=current;
        chip.hidden=!near;
        if(near) chip.textContent='✈   Fly from '+code(near);
      }
      return;
    }
    if(t.last!==null&&!document.hidden) t.elapsed+=Math.min(.15,Math.max(0,(time-t.last)/1000));
    t.last=time;
    const {path,plane,fleet,outbound}=t;
    const sec=reducedMotion?path.duration:t.elapsed;
    if(sec>=path.duration && (outbound || t.elapsed>=(reducedMotion?1.5:path.duration+1.5))) {
      finish(true);
      return;
    }
    const p=path.sample(sec);
    t.progress.value=Math.min(sec,path.duration);
    fleet.setNight(night);
    plane.setPose(p,p.heading,p.pitch,p.bank,p.gear,{navigation:true,beacon:true,landing:p.landing,
      strobe:p.strobe,taxi:p.phase==='lineup',logo:night,ground:p.ground,grade:0,wash:night?.45:0});
    fleet.setTime(sec);
    const wide=outbound?0:Math.min(1,Math.max(0,(sec-6.7)/2.3));
    const zoom=wide*wide*(3-2*wide);
    const portrait=Math.max(1,Math.min(2,1/camera.aspect));
    const distance=(80+Math.min(80,Math.max(0,p.y-p.ground)*.2))*portrait;
    const yaw=p.heading+(outbound?1.12-.95*Math.min(1,sec/6):-.32)*(1-zoom);
    const range=distance+(620*Math.sin(.85)-distance)*zoom;
    const height=distance*.31+(620*Math.cos(.85)-distance*.31)*zoom;
    controls.hold({position:{x:p.x-Math.sin(yaw)*range,y:p.y+height+3,z:p.z+Math.cos(yaw)*range},
      heading:yaw,tilt:-Math.atan2(height,range)});
    if(!outbound && sec>=7.35) {
      t.welcome.hidden=false;
      t.progress.parentElement.hidden=true;
    }
    redraw();
  }
  return {
    active:()=>Boolean(active),
    arrive(){ if(arrival) begin(arrival.here,arrival); },
    pick(position,canvas) {
      if(active) return true;
      const rect=canvas.getBoundingClientRect();
      const point=controls.groundAt(rect.left+(1+position.x)*rect.width/2,rect.top+(1-position.y)*rect.height/2);
      const a=point&&!point.clamped&&airports.find(a=>onField(fields.get(a),point.x,point.z));
      if(a) open(a);
      return Boolean(a);
    },
    paint(time,night) {
      try {paint(time,night);}
      catch(error) {console.warn('Stopping journey',error);reset();}
    },
    dispose() {
      reset();
      window.removeEventListener('keydown',key,true);
      window.removeEventListener('pagehide',reset);
      document.removeEventListener('visibilitychange',visibility);
      dialog.remove(); chip.remove(); present.remove();
    },
  };
}
