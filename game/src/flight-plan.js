// A day is planned in local seconds. All choices are stable for the same input.
const DAY = 86400;
import {flightSpeeds, arrivalFinalSeconds, flightMinRunway} from './flight-speeds.js';

const defaults = { intervalSeconds: 90, minimumTurnSeconds: 1200, unpairedSeconds: 900 };
const spans = {
  A319: 35.8, A320: 35.8, A321: 35.8, A319S: 35.8, A320S: 35.8, A321S: 35.8,
  A19N: 35.8, A20N: 35.8, A21N: 35.8, A318: 35.8,
  B736: 35.8, B737: 35.8, B738: 35.8, B739: 35.8, B38M: 35.9, B37M: 35.9, B39M: 35.9,
  BCS1: 35.1, BCS3: 35.1, E170: 26, E175: 26, E190: 28.7, E195: 28.7,
  E290: 35.1, E295: 35.1, CRJ7: 23.2, CRJ9: 24.9, AT72: 27, AT76: 27, DH8D: 28.4, Q400: 28.4,
  A332: 60.3, A333: 60.3, A359: 64.75, A35K: 64.75, A388: 79.8,
  B763: 47.6, B772: 60.9, B77W: 64.8, B788: 60.1, B789: 60.1, B748: 68.4,
  C25C: 15.5, C172: 11, R44: 10.1
};
const classes = 'ABCDEF';
const finite = n => typeof n === 'number' && Number.isFinite(n);
const validPosition = p => Array.isArray(p) && p.length === 2 && p.every(finite)
  && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const compareText = (a,b) => String(a??'').localeCompare(String(b??''), 'en');
const flightKey = f => [f.flight_number,f.callsign,f.airline,f.type,f.direction,f.other_airport,
  f.origin,f.destination,f.stand,f.gate].map(v=>String(v??'')).join('|');

function dateValue(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('Expected ISO service date');
  const d = new Date(s + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw Error('Invalid service date');
  return d;
}

function settings(schedule, field, options) {
  if (!schedule || schedule.version !== 1 || !Array.isArray(schedule.flights)
      || typeof schedule.airport !== 'string') throw Error('Invalid flight schedule');
  const date = options.date ?? schedule.date;
  const weekday = (dateValue(date).getUTCDay() + 6) % 7;
  if (schedule.date && schedule.date !== date) throw Error('Schedule date differs from service date');
  const airport = field?.airfields?.find(f => f.id === schedule.airport) ?? field;
  if (!airport || !Array.isArray(airport.runways) || !Array.isArray(airport.stands)
      || !Array.isArray(airport.holds) || !Array.isArray(airport.exits)) throw Error('Incomplete airfield network');
  const cfg = { ...defaults, ...options };
  for (const k of Object.keys(defaults)) {
    if (!Number.isInteger(cfg[k]) || cfg[k] < 0 || (k === 'intervalSeconds' && !cfg[k]))
      throw Error('Invalid ' + k);
  }
  return { date, weekday, airport, cfg };
}

function bearing(from, to) {
  if (!validPosition(from) || !validPosition(to)) return null;
  const rad = Math.PI / 180;
  const a = from[1] * rad, b = to[1] * rad, d = (to[0] - from[0]) * rad;
  const y = Math.sin(d) * Math.cos(b);
  const x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d);
  return Math.abs(x) + Math.abs(y) < 1e-12 ? null : (Math.atan2(y, x) / rad + 360) % 360;
}

function sizeClass(type) {
  const span = spans[type];
  if (!span) return 'C';
  return span < 15 ? 'A' : span < 24 ? 'B' : span < 36 ? 'C' :
    span < 52 ? 'D' : span < 65 ? 'E' : 'F';
}

function dateDraw(date) {
  let hash = 2166136261;
  for (const ch of date) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  return hash / 4294967296;
}

function selectEnd(airport, schedule, cfg, date) {
  const choices = airport.runways.flatMap(runway => (runway.ends ?? []).map(end => ({ runway, end })))
    .sort((a, b) => String(a.runway.id).localeCompare(String(b.runway.id), 'en')
      || String(a.end.designator).localeCompare(String(b.end.designator), 'en'));
  if (!choices.length) throw Error('No runway ends');
  let chosen, reason;
  if (cfg.runway != null) {
    chosen = choices.find(c => c.end.designator === cfg.runway);
    if (!chosen) throw Error('Unknown or ambiguous runway override');
    if (choices.filter(c => c.end.designator === cfg.runway).length > 1) throw Error('Ambiguous runway override');
    reason = 'override';
  } else {
    const monthly = schedule.runway_shares_monthly ?? {};
    let shares = monthly[date.slice(0, 7)];
    reason = 'monthly share';
    if (!shares) {
      shares = {};
      for (const [month, values] of Object.entries(monthly).sort()) {
        if (month.slice(5) !== date.slice(5, 7)) continue;
        for (const [key, value] of Object.entries(values ?? {}))
          if (finite(value) && value > 0) shares[key] = (shares[key] ?? 0) + value;
      }
      reason = 'month of year share';
    }
    const weighted = choices.filter(c => finite(shares?.[c.end.designator]) && shares[c.end.designator] > 0);
    const total = weighted.reduce((sum, c) => sum + shares[c.end.designator], 0);
    let draw = dateDraw(date) * total;
    chosen = weighted.find(c => (draw -= shares[c.end.designator]) < 0) ?? weighted.at(-1) ?? choices[0];
    if (!weighted.length) reason = 'first available end';
  }
  const matches = row => row.runway === chosen.runway.id && row.end === chosen.end.designator;
  const hold = airport.holds.filter(matches).sort((a,b)=>
    Math.abs(a.distance_m??0)-Math.abs(b.distance_m??0))[0];
  const exits = airport.exits.filter(matches).filter(e => e.usable!==false && finite(e.distance_m) && e.distance_m > 0)
    .sort((a,b)=>a.distance_m-b.distance_m || compareText(a.id,b.id));
  return { ...chosen, hold, exits, reason };
}

function inputRows(schedule, ctx) {
  const { date, weekday, cfg } = ctx;
  const rows=[], dropped=[];
  schedule.flights.forEach((f, index) => {
    const reject=reason=>dropped.push({sourceIndex:index,flightNumber:f?.flight_number??null,reason});
    if (!f || typeof f !== 'object') { reject('Invalid flight'); return; }
    if ((f.date != null && f.date !== date) || (f.weekday != null && f.weekday !== weekday)) return;
    if (!Number.isInteger(f.minute) || f.minute < 0 || f.minute >= 1440
        || !['arrival', 'departure'].includes(f.direction)) { reject('Invalid flight time or direction'); return; }
    const label=f.airline_name;
    const airline = f.airline ?? (label && Object.hasOwn(cfg.brands??{},label)?cfg.brands[label]:null);
    const status={...f.status};
    if(!f.airline && airline) status.airline='Estimated';
    const fleet = cfg.fleets?.[airline];
    const candidates = Array.isArray(fleet) ? fleet : [];
    let hash=0;
    for (const ch of flightKey(f)) hash=(Math.imul(hash,31)+ch.charCodeAt(0))>>>0;
    const type = f.type || candidates[hash % candidates.length] || 'A320';
    if (typeof type !== 'string' || !/^[A-Z][A-Z0-9]{1,4}$/.test(type)) { reject('Invalid aircraft type'); return; }
    if (!flightSpeeds(type)) { reject('Aircraft requires a separate helipad model'); return; }
    const other = f.other_airport ?? (f.direction === 'arrival' ? f.origin : f.destination) ?? null;
    const pos = f.other_position ?? cfg.airports?.[other] ?? null;
    const origin = schedule.position ?? cfg.position;
    rows.push({
      ...f, status,airline, type, other_airport: other, other_position: validPosition(pos) ? pos : null,
      otherBearing: bearing(origin, pos), scheduledMinute: f.minute,
      scheduledTime: f.minute * 60, sourceIndex: index,
      sizeClass: sizeClass(type),
      typeStatus: f.type ? (status.type ?? schedule.fields?.type?.status ?? 'Estimated') : 'Estimated',
      typeReason: f.type ? null : candidates.length ? 'carrier fleet' : 'default A320',
      sourceType: f.type ?? null, requestedStand: f.stand ?? f.gate ?? null,
    });
  });
  rows.sort((a,b)=>a.scheduledTime-b.scheduledTime || compareText(a.flight_number,b.flight_number)
    || compareText(flightKey(a),flightKey(b)) || a.sourceIndex-b.sourceIndex);
  return {rows,dropped};
}

// Admit only rows that fit the hour and gate constraints. Offsets turn runway
// and final-gate separation into a nondecreasing sequence of seconds.
function admit(rows, interval, dropped) {
  const accepted=[];
  let lastArrival=null, earliest=0, offset=0;
  const perHour=new Map();
  for (const r of rows) {
    const hour=Math.floor(r.scheduledTime/3600), n=perHour.get(hour)??0;
    const nextOffset=accepted.length ? Math.max(offset+interval,
      r.direction==='arrival' && lastArrival
        ? lastArrival.offset+Math.ceil(interval+r.finalSeconds-lastArrival.finalSeconds-1e-8) : 0) : 0;
    const first=Math.max(hour*3600, accepted.length ? earliest+nextOffset-offset : 0);
    const capacity=Math.max(1,Math.floor(3600/interval));
    if(n>=capacity || first>Math.min(hour*3600+3599,DAY-interval)) {
      dropped.push({sourceIndex:r.sourceIndex,flightNumber:r.flight_number??null,
        reason:n>=capacity?'Hourly runway capacity exceeded':'Runway or final-gate separation exceeds hour'});
      continue;
    }
    offset=nextOffset; earliest=first; r.separationOffset=offset;
    if(r.direction==='arrival') lastArrival={offset,finalSeconds:r.finalSeconds};
    perHour.set(hour,n+1); accepted.push(r);
  }
  return accepted;
}

// Subtract the required gaps, then fit a nondecreasing sequence of seconds.
// Pool adjacent violations within the hour bounds to spread a bank of equal
// times on both sides of the board minute. Reserve a gap before midnight.
function separate(rows, interval) {
  const pools=[];
  const value=p=>Math.max(p.lo,Math.min(p.hi,Math.round(p.sum/p.n)));
  for(let i=0;i<rows.length;i++) {
    const t=rows[i].scheduledTime, h=Math.floor(t/3600)*3600;
    const offset=rows[i].separationOffset;
    const p={sum:t-offset,n:1,lo:h-offset,hi:Math.min(h+3599,DAY-interval)-offset};
    while(pools.length && value(pools.at(-1))>value(p)) {
      const prev=pools.pop();
      p.lo=Math.max(p.lo,prev.lo); p.hi=Math.min(p.hi,prev.hi);
      p.sum+=prev.sum; p.n+=prev.n;
    }
    if(p.lo>p.hi) throw Error('Runway interval cannot preserve hourly counts');
    pools.push(p);
  }
  let i=0;
  for(const p of pools) {
    for(let n=0;n<p.n;n++,i++) {
      const row=rows[i];
      row.time=value(p)+row.separationOffset;
      row.shiftSeconds=row.time-row.scheduledTime;
      row.timeStatus=row.shiftSeconds?'Estimated':(row.status?.time??row.status?.minute??'Estimated');
    }
  }
}

function prepareRows(rows, selected, airport, dropped) {
  const ready=[];
  for (const r of rows) {
    const reject=reason=>dropped.push({sourceIndex:r.sourceIndex,flightNumber:r.flight_number??null,reason});
    const length=selected.runway.length_m;
    const minimum=Math.max({A:600,B:1000,C:1500,D:1800,E:2100,F:2600}[r.sizeClass],flightMinRunway(r.type));
    if (finite(length) && length<minimum) { reject('Runway too short for size class'); continue; }
    const speeds=flightSpeeds(r.type);
    if (r.direction==='arrival') {
      // Touchdown is approximately 300 m past the threshold. Allow 2.5 m/s²
      // braking to the exit speed, using the network's usable exits in order.
      const exit=selected.exits.find(e=>{
        const touch=Math.min(300,e.distance_m*.45);
        const exitSpeed=Math.min(speeds.touchdown,e.kind==='rapid'?25:8);
        return e.distance_m>=touch+(speeds.touchdown**2-exitSpeed**2)/5;
      });
      if (!exit) { reject('No usable exit within braking distance'); continue; }
      r.exit=exit;
      r.exitSpeed=Math.min(speeds.touchdown,exit.kind==='rapid'?25:8);
      r.finalSeconds=arrivalFinalSeconds(r.type,Math.min(300,exit.distance_m*.45));
    } else if (!selected.hold) { reject('Missing runway hold'); continue; }
    ready.push(r);
  }
  return ready;
}

function pairRows(rows, minimum) {
  for (const r of rows) r.pair = null;
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (a.direction !== 'arrival' || !a.airline || a.unassigned_service) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const d = rows[j];
      if (d.direction === 'departure' && !d.unassigned_service && d.pair === null && d.airline === a.airline
          && d.sizeClass === a.sizeClass && d.time - a.time >= minimum) {
        a.pair = j; d.pair = i; a.visualType=a.type; d.visualType=a.type; break;
      }
    }
  }
}

function assignStands(rows, stands, cfg) {
  const unpaired = cfg.unpairedSeconds;
  const used = new Map(stands.map(s => [s.id, []]));
  const jobs = [];
  function job(i, partner=null) {
    const r=rows[i];
    const start=r.direction==='arrival'?r.time:Math.max(0,r.time-unpaired);
    const end=partner?partner.time:r.direction==='arrival'?Math.min(DAY,r.time+unpaired):r.time;
    return {i,partner,start,end};
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.pair !== null && r.pair < i) continue;
    const partner = r.pair === null ? null : rows[r.pair];
    jobs.push(job(i,partner));
  }
  while(jobs.length) {
    jobs.sort((a,b)=>a.start-b.start || a.i-b.i);
    const {i,partner,start,end}=jobs.shift();
    const r = rows[i];
    const requested = r.requestedStand ?? partner?.requestedStand;
    const preference = r.standPreference ?? r.stand_preference
      ?? partner?.standPreference ?? partner?.stand_preference
      ?? (Array.isArray(cfg.remoteAirlines) && cfg.remoteAirlines.includes(r.airline) ? 'remote' : 'contact');
    const bridge = preference !== 'remote';
    const candidates = stands.filter(s => s.connected!==false && typeof s.size_class === 'string' && /^[A-F]$/.test(s.size_class)
      && classes.indexOf(s.size_class) >= classes.indexOf(r.sizeClass)
      && !used.get(s.id).some(([a, b]) => start < b && a < end)
      && fitsRoute(s,r,partner,cfg))
      .sort((a, b) => Number(b.id === requested || b.ref === requested) - Number(a.id === requested || a.ref === requested)
        || Number(Boolean(b.bridge) === bridge) - Number(Boolean(a.bridge) === bridge)
        || classes.indexOf(a.size_class) - classes.indexOf(b.size_class)
        || String(a.id).localeCompare(String(b.id), 'en'));
    const stand = end>start ? candidates[0]??null : null;
    if(!stand && partner) {
      const j=r.pair;
      r.pair=null; partner.pair=null; delete r.visualType; delete partner.visualType;
      jobs.push(job(i),job(j));
      continue;
    }
    if (stand) used.get(stand.id).push([start, end]);
    for (const item of partner ? [r, partner] : [r]) {
      item.stand = stand;
      item.occupancy = stand ? { start, end } : null;
      item.standReason = stand ? null : 'No compatible free stand';
      item.standPreferenceUsed = preference;
      if(stand && item.direction==='departure' && cfg.network?.holdFor)
        item.hold=cfg.network.holdFor(item.runway.id,item.end.designator,stand.id)??item.hold;
    }
  }
}

function fitsRoute(stand, movement, partner, cfg) {
  try { return reachable(stand,movement,partner,cfg); }
  catch { return false; } // A malformed route affects this stand only.
}

function reachable(stand, movement, partner, cfg) {
  const network=cfg.network;
  const arrival=movement.direction==='arrival'?movement:partner;
  const departure=movement.direction==='departure'?movement:partner;
  let distance=0;
  if(network?.route) {
    if(arrival) {
      const route=network.route(arrival.exit,stand.id);
      if(!route) return false;
      distance+=route.length??0;
    }
    if(departure) {
      const hold=network.holdFor?.(departure.runway.id,departure.end.designator,stand.id)??departure.hold;
      const route=hold&&network.route(stand.id,hold);
      if(!route) return false;
      distance+=route.length??0;
    }
  } else {
    const stop=stand.stop, a=arrival?.exit && cfg.fieldNodes?.[arrival.exit.node],
      d=departure?.hold && cfg.fieldNodes?.[departure.hold.node];
    if(stop && a) distance+=Math.hypot(stop[0]-a[0],stop[1]-a[1]);
    if(stop && d) distance+=Math.hypot(stop[0]-d[0],stop[1]-d[1]);
  }
  // Reserve time for runway exit, taxi, parking, pushback and lineup.
  return partner ? partner.time-movement.time >= 180+distance/4.5
    : cfg.unpairedSeconds >= 90+distance/4.5;
}

export function planFlightDay(schedule, field, options = {}) {
  const ctx = settings(schedule, field, options);
  const { airport, cfg, date } = ctx;
  const input = inputRows(schedule, ctx);
  const {dropped}=input;
  const selected = selectEnd(airport, schedule, cfg, date);
  const ready=prepareRows(input.rows,selected,airport,dropped);
  const rows=admit(ready,cfg.intervalSeconds,dropped);
  separate(rows, cfg.intervalSeconds);
  for(const r of rows) {
    r.runway=selected.runway; r.end=selected.end;
    r.hold=r.direction==='departure'?selected.hold:null;
    if(r.direction==='arrival') r.exit??=null;
  }
  pairRows(rows, cfg.minimumTurnSeconds);
  assignStands(rows, airport.stands, {...cfg,fieldNodes:airport.nodes});
  const movements=rows.map(r=>({...r,exit:r.exit??null,hold:r.hold??null}));
  const issues=[
    ...dropped.map(d=>({...d,kind:'dropped'})),
    ...movements.filter(r=>!r.stand).map(r=>({kind:'stand overflow',sourceIndex:r.sourceIndex,
      flightNumber:r.flight_number??null,reason:r.standReason}))
  ];
  const assumptions = [
    { kind: 'runway', end: selected.end.designator, reason: selected.reason, status: 'Estimated' },
    { kind: 'spacing', seconds: cfg.intervalSeconds, status: 'Synthetic' },
    { kind: 'turnaround', minimumSeconds: cfg.minimumTurnSeconds, unpairedSeconds: cfg.unpairedSeconds,
      occupancy: 'runway event to runway event', status: 'Estimated' },
    { kind: 'stands', preference: 'contact unless requested remote', remoteAirlines: cfg.remoteAirlines ?? [],
      status: 'Estimated' }
  ];
  return { date, movements, assumptions, dropped, issues };
}

export function checkFlightDay(schedule, plan, options = {}) {
  const date = options.date ?? schedule.date;
  const weekday = (dateValue(date).getUTCDay() + 6) % 7;
  const interval = options.intervalSeconds ?? defaults.intervalSeconds;
  const minimum = options.minimumTurnSeconds ?? defaults.minimumTurnSeconds;
  const expected = new Map(), actual = new Map();
  const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const dropped=plan.dropped??[];
  if(dropped.length && !options.allowDropped) throw Error('Flight day has dropped movements');
  const excluded=new Set(dropped.map(d=>d.sourceIndex));
  if(excluded.size!==dropped.length || [...excluded].some(i=>!Number.isInteger(i)||i<0||i>=schedule.flights.length))
    throw Error('Invalid dropped flight');
  const sources=new Set();
  for (const [i,f] of schedule.flights.entries()) {
    if (f && ((f.date != null && f.date !== date) || (f.weekday != null && f.weekday !== weekday))) continue;
    if(excluded.has(i)) continue;
    sources.add(i);
    if(!f || !Number.isInteger(f.minute)) throw Error('Invalid scheduled flight');
    add(expected, Math.floor(f.minute / 60) + '/' + f.direction);
  }
  if (plan.date !== date || !Array.isArray(plan.movements)) throw Error('Invalid day plan');
  const rows = plan.movements;
  const seen = new Set(), occupied = new Map();
  let lastGate=null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Number.isInteger(r.time) || r.time < 0 || r.time > DAY-interval
        || (i && r.time - rows[i - 1].time < interval)) throw Error('Runway separation violated');
    if (seen.has(r.sourceIndex) || !sources.has(r.sourceIndex)) throw Error('Duplicate or unknown source flight');
    seen.add(r.sourceIndex);
    const source=schedule.flights[r.sourceIndex];
    if(r.scheduledMinute!==source.minute || r.direction!==source.direction) throw Error('Source flight differs');
    if(r.direction==='arrival') {
      if(!r.exit) throw Error('Missing arrival exit');
      const gate=r.time-arrivalFinalSeconds(r.type,Math.min(300,r.exit.distance_m*.45));
      if(lastGate!==null && gate-lastGate<interval-1e-8) throw Error('Final gate separation violated');
      lastGate=gate;
    }
    add(actual, Math.floor(r.time / 3600) + '/' + r.direction);
    if (r.pair !== null) {
      const p = rows[r.pair];
      if (!p || p.pair !== i || p.airline !== r.airline || !r.airline || p.sizeClass !== r.sizeClass
          || p.direction === r.direction || p.stand?.id !== r.stand?.id
          || Math.abs(p.time - r.time) < minimum
          || (r.direction === 'arrival' && p.time <= r.time)
          || (r.direction === 'departure' && p.time >= r.time)) throw Error('Invalid turnaround pair');
    }
    if (r.stand) {
      if (!r.occupancy || !finite(r.occupancy.start) || !finite(r.occupancy.end)
          || r.occupancy.start > r.occupancy.end) throw Error('Invalid stand occupancy');
      if (r.pair !== null && r.pair < i) continue;
      const { start, end } = r.occupancy;
      const intervals = occupied.get(r.stand.id) ?? [];
      if (intervals.some(([a, b]) => start < b && a < end)) throw Error('Stand double booked');
      intervals.push([start, end]); occupied.set(r.stand.id, intervals);
    }
  }
  if(seen.size!==sources.size) throw Error('Flight counts differ from source');
  if (expected.size !== actual.size || [...expected].some(([k, v]) => actual.get(k) !== v))
    throw Error('Hourly flight counts differ from schedule');
  return true;
}
