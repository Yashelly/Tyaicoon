// A day is planned in local seconds. All choices are stable for the same input.
const DAY = 86400;
const defaults = { intervalSeconds: 90, minimumTurnSeconds: 1200, unpairedSeconds: 3600 };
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
  const exits = airport.exits.filter(matches).filter(e => e.usable!==false && finite(e.distance_m) && e.distance_m > 0);
  const viable = exits.filter(e => !finite(chosen.runway.length_m) || e.distance_m >= chosen.runway.length_m * .65);
  const exit = viable.length ? viable.sort((a, b) =>
    (a.kind === 'rapid' ? 0 : 1) - (b.kind === 'rapid' ? 0 : 1) || a.distance_m - b.distance_m)[0]
    : exits.sort((a, b) => b.distance_m - a.distance_m)[0];
  return { ...chosen, hold, exit, reason };
}

function inputRows(schedule, ctx) {
  const { date, weekday, cfg } = ctx;
  return schedule.flights.flatMap((f, index) => {
    if (!f || typeof f !== 'object') throw Error('Invalid flight');
    if ((f.date != null && f.date !== date) || (f.weekday != null && f.weekday !== weekday)) return [];
    if (!Number.isInteger(f.minute) || f.minute < 0 || f.minute >= 1440
        || !['arrival', 'departure'].includes(f.direction)) throw Error('Invalid flight time or direction');
    const label=f.airline_name;
    const airline = f.airline ?? (label && Object.hasOwn(cfg.brands??{},label)?cfg.brands[label]:null);
    const status={...f.status};
    if(!f.airline && airline) status.airline='Estimated';
    const fleet = cfg.fleets?.[airline];
    const candidates = Array.isArray(fleet) ? fleet : [];
    const type = f.type || candidates[index % candidates.length] || 'A320';
    if (typeof type !== 'string' || !/^[A-Z][A-Z0-9]{1,4}$/.test(type)) throw Error('Invalid aircraft type');
    const other = f.other_airport ?? (f.direction === 'arrival' ? f.origin : f.destination) ?? null;
    const pos = f.other_position ?? cfg.airports?.[other] ?? null;
    const origin = schedule.position ?? cfg.position;
    return [{
      ...f, status,airline, type, other_airport: other, other_position: validPosition(pos) ? pos : null,
      otherBearing: bearing(origin, pos), scheduledMinute: f.minute,
      scheduledTime: f.minute * 60, sourceIndex: index,
      sizeClass: sizeClass(type),
      typeStatus: f.type ? (status.type ?? schedule.fields?.type?.status ?? 'Estimated') : 'Estimated',
      typeReason: f.type ? null : candidates.length ? 'carrier fleet' : 'default A320',
      sourceType: f.type ?? null, requestedStand: f.stand ?? f.gate ?? null,
    }];
  }).sort((a, b) => a.scheduledTime - b.scheduledTime || a.sourceIndex - b.sourceIndex);
}

// Subtract the required gap, then fit a nondecreasing sequence of seconds.
// Pool adjacent violations within the hour bounds to spread a bank of equal
// times on both sides of the board minute. Reserve a gap before midnight.
function separate(rows, interval) {
  const pools=[];
  const value=p=>Math.max(p.lo,Math.min(p.hi,Math.round(p.sum/p.n)));
  for(let i=0;i<rows.length;i++) {
    const t=rows[i].scheduledTime, h=Math.floor(t/3600)*3600;
    const p={sum:t-i*interval,n:1,lo:h-i*interval,hi:Math.min(h+3599,DAY-interval)-i*interval};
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
      row.time=value(p)+i*interval;
      row.shiftSeconds=row.time-row.scheduledTime;
      row.timeStatus=row.shiftSeconds?'Estimated':(row.status?.time??row.status?.minute??'Estimated');
    }
  }
}

function pairRows(rows, minimum) {
  for (const r of rows) r.pair = null;
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (a.direction !== 'arrival' || !a.airline) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const d = rows[j];
      if (d.direction === 'departure' && d.pair === null && d.airline === a.airline
          && d.type === a.type && d.time - a.time >= minimum) {
        a.pair = j; d.pair = i; break;
      }
    }
  }
}

function assignStands(rows, stands, cfg) {
  const unpaired = cfg.unpairedSeconds;
  const used = new Map(stands.map(s => [s.id, []]));
  const jobs = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.pair !== null && r.pair < i) continue;
    const partner = r.pair === null ? null : rows[r.pair];
    const start = r.direction === 'arrival' ? r.time : Math.max(0,r.time - unpaired);
    const end = partner ? partner.time : r.direction === 'arrival' ? Math.min(DAY,r.time + unpaired) : r.time;
    jobs.push({ i, partner, start, end });
  }
  for (const { i, partner, start, end } of jobs) {
    const r = rows[i];
    const requested = r.requestedStand ?? partner?.requestedStand;
    const preference = r.standPreference ?? r.stand_preference
      ?? partner?.standPreference ?? partner?.stand_preference
      ?? (Array.isArray(cfg.remoteAirlines) && cfg.remoteAirlines.includes(r.airline) ? 'remote' : 'contact');
    const bridge = preference !== 'remote';
    const candidates = stands.filter(s => s.connected!==false && typeof s.size_class === 'string' && /^[A-F]$/.test(s.size_class)
      && classes.indexOf(s.size_class) >= classes.indexOf(r.sizeClass)
      && !used.get(s.id).some(([a, b]) => start < b && a < end))
      .sort((a, b) => Number(b.id === requested || b.ref === requested) - Number(a.id === requested || a.ref === requested)
        || Number(Boolean(b.bridge) === bridge) - Number(Boolean(a.bridge) === bridge)
        || classes.indexOf(a.size_class) - classes.indexOf(b.size_class)
        || String(a.id).localeCompare(String(b.id), 'en'));
    const stand = end>start ? candidates[0]??null : null;
    if (stand) used.get(stand.id).push([start, end]);
    for (const item of partner ? [r, partner] : [r]) {
      item.stand = stand;
      item.occupancy = stand ? { start, end } : null;
      item.standReason = stand ? null : 'No compatible free stand';
      item.standPreferenceUsed = preference;
    }
  }
}

export function planFlightDay(schedule, field, options = {}) {
  const ctx = settings(schedule, field, options);
  const { airport, cfg, date } = ctx;
  const rows = inputRows(schedule, ctx);
  const selected = selectEnd(airport, schedule, cfg, date);
  if (rows.some(r => r.direction === 'arrival') && !selected.exit) throw Error('Missing runway exit');
  if (rows.some(r => r.direction === 'departure') && !selected.hold) throw Error('Missing runway hold');
  separate(rows, cfg.intervalSeconds);
  pairRows(rows, cfg.minimumTurnSeconds);
  assignStands(rows, airport.stands, cfg);
  const movements = rows.map(r => ({
    ...r, runway: selected.runway, end: selected.end,
    exit: r.direction === 'arrival' ? selected.exit : null,
    hold: r.direction === 'departure' ? selected.hold : null
  }));
  const assumptions = [
    { kind: 'runway', end: selected.end.designator, reason: selected.reason, status: 'Estimated' },
    { kind: 'spacing', seconds: cfg.intervalSeconds, status: 'Synthetic' },
    { kind: 'turnaround', minimumSeconds: cfg.minimumTurnSeconds, unpairedSeconds: cfg.unpairedSeconds,
      occupancy: 'runway event to runway event', status: 'Estimated' },
    { kind: 'stands', preference: 'contact unless requested remote', remoteAirlines: cfg.remoteAirlines ?? [],
      status: 'Estimated' }
  ];
  return { date, movements, assumptions };
}

export function checkFlightDay(schedule, plan, options = {}) {
  const date = options.date ?? schedule.date;
  const weekday = (dateValue(date).getUTCDay() + 6) % 7;
  const interval = options.intervalSeconds ?? defaults.intervalSeconds;
  const minimum = options.minimumTurnSeconds ?? defaults.minimumTurnSeconds;
  const expected = new Map(), actual = new Map();
  const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const f of schedule.flights) {
    if ((f.date != null && f.date !== date) || (f.weekday != null && f.weekday !== weekday)) continue;
    add(expected, Math.floor(f.minute / 60) + '/' + f.direction);
  }
  if (plan.date !== date || !Array.isArray(plan.movements)) throw Error('Invalid day plan');
  const rows = plan.movements;
  const seen = new Set(), occupied = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Number.isInteger(r.time) || r.time < 0 || r.time > DAY-interval
        || (i && r.time - rows[i - 1].time < interval)) throw Error('Runway separation violated');
    if (seen.has(r.sourceIndex)) throw Error('Duplicate source flight');
    seen.add(r.sourceIndex);
    add(actual, Math.floor(r.time / 3600) + '/' + r.direction);
    if (r.pair !== null) {
      const p = rows[r.pair];
      if (!p || p.pair !== i || p.airline !== r.airline || !r.airline || p.type !== r.type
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
  if (expected.size !== actual.size || [...expected].some(([k, v]) => actual.get(k) !== v))
    throw Error('Hourly flight counts differ from schedule');
  return true;
}
