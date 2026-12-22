// SPDX-License-Identifier: GPL-3.0-or-later
// Cars that come to and leave the sites of minor roads (#45, harness/access_sites.py), for the lane simulation.
// The network file gives each site its arrivals on an average day and the hours of each use. Here they become times: a
// stable draw per site, day, hour and index, so a seek or a camera jump finds the same schedule and nothing is replayed.
//   A departure enters at the inner end of its site.
//   An arrival is taken by the next car on the street that can legally turn in. With no such car in time it is dropped.
import {clamp,fraction} from './traffic-network.js';

export const ARRIVAL_WAIT_S=300,DEPARTURE_WAIT_S=120;
const GAP_S=5;  // between two events of one kind at a site, unless its rate asks for more
const HOUR=3600;

// The times within an hour, in seconds: `rate` events on average, spread evenly with a jitter that keeps the gap.
export function eventTimes(rate,key){
  const n=Math.floor(rate+fraction(key)),pitch=HOUR/n,slack=Math.max(0,pitch-GAP_S);
  return Array.from({length:n},(_,i)=>i*pitch+slack*fraction(key+'/'+i));
}
// Arrivals and departures of a site in an hour of the week, Monday 0: hourly() of harness/access_sites.py.
export function siteHour(site,patterns,weekday,hour){
  let arrivals=0,departures=0;
  for(const [use,number] of Object.entries(site.arrivalsByUse)){
    const pattern=patterns[use],curves=weekday>=5?pattern.weekend??pattern:pattern;
    const level=number*pattern.week[Math.max(0,weekday-4)]/100;
    arrivals+=level*curves.arrivals[hour];departures+=level*curves.departures[hour];
  }
  return {arrivals,departures};
}

// Hourly rates of a site by the clock: `h` counts hours from midnight of `date`.
function siteRates(date,patterns){
  const firstDay=(new Date(date+'T00:00:00Z').getUTCDay()+6)%7,hours=new Map();
  return (site,h)=>{
    const key=site.id+'/'+((h%168)+168)%168;
    if(!hours.has(key))hours.set(key,siteHour(site,patterns,((firstDay+Math.floor(h/24))%7+7)%7,((h%24)+24)%24));
    return hours.get(key);
  };
}

// The sites with their lanes and ends, and the part of a site's arrivals and departures that drives along each lane.
// Needs the trip routes of traffic-demand.js. lane_shares() of harness/access_flow.py does the same for the city table.
function siteShares(net){
  const data=net.accessSites;
  if(data.version!==1)throw Error('Unsupported access sites.');
  const sites=new Map(data.sites.map(s=>[s.id,{...s,lanes:[],entries:[],origins:[]}]));
  for(const lane of net.lanes.values())if(lane.accessOnly && lane.privateTraffic)sites.get(lane.site)?.lanes.push(lane);
  const shares=new Map(),feeds=new Map();  // feeds: street lane that leads only to sites -> [site, share of its arrivals]
  for(const site of sites.values()){
    const entered=site.lanes.filter(l=>Number.isFinite(l.destinationSteps));
    for(const lane of entered)for(const from of lane.incoming)
      if(from.privateTraffic && !from.accessOnly)site.entries.push({from,lane});
    const mouths=[...new Set(site.entries.map(e=>e.lane))];
    // A street lane that leads only here has the arrivals of the entrance, and is an entrance for the lanes before it.
    for(const {from,lane} of site.entries)if(from.siteOnly){
      const whole=lane.accessOnly?1/mouths.length:feeds.get(lane).filter(([s])=>s===site).reduce((n,[,share])=>n+share,0);
      if(!feeds.has(from))feeds.set(from,[]);
      feeds.get(from).push([site,whole/lane.incoming.filter(l=>l.privateTraffic && !l.accessOnly).length]);
      for(const before of from.incoming)
        if(before.privateTraffic && !before.accessOnly && !site.entries.some(e=>e.from===before && e.lane===from))
          site.entries.push({from:before,lane:from});
    }
    const out=site.lanes.filter(l=>Number.isFinite(l.outboundSteps)),tips=out.filter(l=>!l.incoming.some(p=>p.privateTraffic));
    const deepest=out.reduce((n,l)=>Math.max(n,l.outboundSteps),0);
    site.origins=tips.length?tips:out.filter(l=>l.outboundSteps===deepest);
    const spread=(key,steps,starts,lanes)=>{
      for(const l of starts)add(l,key,1/starts.length);
      for(const l of [...lanes].sort((a,b)=>b[steps]-a[steps])){
        const on=l.next.map(m=>m.lane).filter(n=>n.privateTraffic && n[steps]<l[steps] && (n.site===site.id || !n.accessOnly));
        for(const n of on)if(n.accessOnly)add(n,key,(shares.get(l)?.[key]??0)/on.length);
      }
    };
    spread('arrivals','destinationSteps',mouths,entered);
    spread('departures','outboundSteps',site.origins,out);
  }
  function add(lane,key,share){
    let s=shares.get(lane);if(!s)shares.set(lane,s={arrivals:0,departures:0});
    s[key]+=share;
  }
  return {sites,shares,feeds};
}

// What the estimated flow (road-flow.js) needs of the sites, small enough to send from the worker: a display network
// has no routes. Per way and direction: the site, its shares averaged over the length, and the speed. Null without sites.
export function packAccessFlow(net){
  if(!net.accessSites)return null;
  const {sites,shares}=siteShares(net),ways=new Map();
  for(const lane of net.lanes.values()){
    if(lane.transit)continue;
    const key=lane.way+'/'+Number(lane.direction==='backward');
    let w=ways.get(key);if(!w)ways.set(key,w={metres:0,sites:new Map()});
    w.metres+=lane.length;
    if(!sites.has(lane.site))continue;
    let s=w.sites.get(lane.site);if(!s)w.sites.set(lane.site,s={metres:0,first:0,arrivals:0,departures:0,hours:0});
    const share=shares.get(lane);
    s.metres+=lane.length;s.hours+=lane.length/lane.speedKph;
    if(!lane.order)s.first+=lane.length;
    s.arrivals+=(share?.arrivals??0)*lane.length;s.departures+=(share?.departures??0)*lane.length;
  }
  const rows=[];
  for(const [key,w] of ways){
    // A way that is mostly a street stays one.
    const [id,s]=[...w.sites].sort((a,b)=>b[1].metres-a[1].metres)[0]??[];
    if(!s || s.metres*2<=w.metres)continue;
    // Lanes side by side share the road: the flow is that of the whole direction.
    const road=s.first||s.metres;
    rows.push([key,id,s.arrivals/road,s.departures/road,Math.round(s.metres/s.hours*10)/10]);
  }
  return {date:net.date,patterns:net.accessSites.defaults.patterns,
    sites:net.accessSites.sites.map(({id,arrivalsByUse})=>({id,arrivalsByUse})),rows};
}
// The roads of packAccessFlow by OSM way: {site, speed in km/h, flow(seconds) in cars an hour}, or null for a street.
export function accessRoads(packed){
  const rates=siteRates(packed.date,packed.patterns),sites=new Map(packed.sites.map(s=>[s.id,s]));
  const roads=new Map(packed.rows.map(([key,id,arrivals,departures,speed])=>[key,{site:id,speed,flow(seconds){
    const rate=rates(sites.get(id),Math.floor(seconds/HOUR));
    return rate.arrivals*arrivals+rate.departures*departures;
  }}]));
  return (feature,reverse)=>roads.get(/(?:^|-)way-(\d+)(?:-|$)/.exec(feature)?.[1]+'/'+Number(reverse))??null;
}

// Null for a network without sites: today's rates apply.
export function createAccessDemand(net){
  if(!net.accessSites)return null;
  const {sites,shares,feeds}=siteShares(net),rates=siteRates(net.date,net.accessSites.defaults.patterns);
  function flow(lane,time){
    const h=Math.floor(time/HOUR);
    if(lane.siteOnly)return {arrivals:(feeds.get(lane)??[]).reduce((n,[site,share])=>n+rates(site,h).arrivals*share,0),departures:0};
    const share=shares.get(lane),site=sites.get(lane.site);
    if(!share || !site)return {arrivals:0,departures:0};
    const rate=rates(site,h);
    return {arrivals:rate.arrivals*share.arrivals,departures:rate.departures*share.departures};
  }
  // Metres between two cars: what an access road holds is its flow divided by its speed.
  function headway(lane,time){
    const {arrivals,departures}=flow(lane,time);
    return clamp(lane.speedKph*1000*.94/Math.max(1e-9,arrivals+departures),6.5,1e9);
  }
  const inbound=(lane,time,key)=>{
    const {arrivals,departures}=flow(lane,time);
    return fraction('inbound/'+key)*(arrivals+departures)<arrivals;
  };

  // The schedule of the sites in the simulated area, one hour at a time.
  let active=()=>true,plan=null,planned=null,arrivals=[],departures=[];
  const stats={arrivalsDue:0,turnedIn:0,arrived:0,arrivalsDropped:0,departuresDue:0,departed:0,departuresDropped:0};
  function setActive(has){
    active=has;planned=null;
    arrivals=arrivals.filter(e=>e.site.entries.some(v=>has(v.from)));
    departures=departures.filter(e=>has(e.lane));
  }
  function schedule(h){
    if(planned===h)return plan;
    planned=h;plan=[];
    for(const site of sites.values())for(const kind of ['arrivals','departures']){
      const ends=kind==='arrivals'?site.entries.map(e=>e.from):site.origins;
      if(!ends.some(active))continue;
      const key=site.id+'/'+net.date+'/'+h+'/'+kind;
      eventTimes(rates(site,h)[kind],key).forEach((at,i)=>{
        // Each end of the site has its share. An event at an end outside the area is not ours.
        const lane=ends[Math.floor(fraction(key+'/end/'+i)*ends.length)];
        if(active(lane))plan.push({kind,site,lane,time:h*HOUR+at,id:key+'/'+i});
      });
    }
    plan.sort((a,b)=>a.time-b.time || (a.id<b.id?-1:1));
    return plan;
  }
  // Start of a step from `from` to `time`: what became due, without what has waited too long.
  function due(from,time){
    for(const e of schedule(Math.floor(from/HOUR)))if(e.time>=from && e.time<time){
      (e.kind==='arrivals'?arrivals:departures).push(e);stats[e.kind+'Due']++;
    }
    const waiting=(list,limit,dropped)=>list.filter(e=>time-e.time<limit || (stats[dropped]++,false));
    arrivals=waiting(arrivals,ARRIVAL_WAIT_S,'arrivalsDropped');
    departures=waiting(departures,DEPARTURE_WAIT_S,'departuresDropped');
  }
  // Give each arrival to the nearest car that can still turn in: on the lane before the entrance, or bound for it.
  function turnIn(cars,legal){
    for(const car of cars){
      const e=car.turnIn;
      if(!e || car.localDestination || leadsIn(e.site,car.next?.lane))continue;
      car.turnIn=null;arrivals.push(e);stats.turnedIn--;  // its way changed: the next car may take it
    }
    if(!arrivals.length)return;
    const wanted=new Map();
    for(const e of arrivals)for(const {from,lane} of e.site.entries){
      if(!wanted.has(from))wanted.set(from,new Map());
      wanted.get(from).set(e.site,lane);
    }
    const near=[];
    for(const car of cars){
      if(car.turnIn || car.localDestination || car.committed || car.changing || car.backing || !car.next)continue;
      const left=car.lane.length-car.m;
      // Room to slow down for the turn from behind the junction.
      if(wanted.has(car.lane) && left>car.length+4+car.speed**2/4)near.push({car,left,entries:wanted.get(car.lane)});
      else if(wanted.has(car.next.lane))near.push({car,left:left+car.next.lane.length,entries:wanted.get(car.next.lane),later:true});
    }
    near.sort((a,b)=>a.left-b.left || (a.car.id<b.car.id?-1:1));
    for(const {car,entries,later} of near){
      // The first arrival this car can legally take. One it cannot take stays queued for another car. A car that is
      // still a lane away is checked when it gets there.
      const moves=later?null:legal(car);
      const i=arrivals.findIndex(e=>entries.has(e.site) && (later || moves.some(m=>m.lane===entries.get(e.site))));
      if(i<0)continue;
      const e=arrivals[i];
      if(!later)car.next=moves.find(m=>m.lane===entries.get(e.site));
      car.turnIn=e;arrivals.splice(i,1);stats.turnedIn++;
    }
  }
  const leadsIn=(site,lane)=>Boolean(lane) && (lane.site===site.id || site.entries.some(e=>e.from===lane));
  // Let the due departures out. One that finds no room tries again.
  function leave(enter){
    departures=departures.filter(e=>!enter(e.lane,e.id) || (stats.departed++,false));
  }
  return {sites,flow,headway,inbound,setActive,due,turnIn,leave,stats,
    arrive(){stats.arrived++;},
    reset(){arrivals=[];departures=[];},
    snapshot:()=>({arrivals:[...arrivals],departures:[...departures]}),
    restore(s){arrivals=[...s.arrivals];departures=[...s.departures];}};
}
