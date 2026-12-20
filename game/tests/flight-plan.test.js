import test from 'node:test';
import assert from 'node:assert/strict';
import { planFlightDay, checkFlightDay } from '../src/flight-plan.js';

const end = designator => ({ designator, threshold: [0, 0], heading_deg: 180 });
function field(stands = 2) {
  return {
    id: 'ZZZZ',
    runways: [{ id: '18/36', ends: [end('18'), end('36')] }],
    holds: ['18', '36'].map(end => ({ runway: '18/36', end, node: 1 })),
    exits: ['18', '36'].map(end => ({ runway: '18/36', end, node: 2, kind: 'rapid', distance_m: 1800 })),
    stands: Array.from({ length: stands }, (_, i) =>
      ({ id: 'S' + i, size_class: 'C', bridge: i === 0, stop: [i, 0] }))
  };
}
const flight = (minute, direction, changes = {}) => ({
  minute, direction, airline: 'QZX', flight_number: 'QZ12', type: 'A320',
  other_airport: 'YYYY', other_position: [1, 0], status: { type: 'Observed' }, ...changes
});
const schedule = flights => ({
  version: 1, airport: 'ZZZZ', date: '2026-02-03', timeZone: 'UTC',
  position: [0, 0], runway_shares_monthly: { '2026-02': { '36': 0.8, '18': 0.2 } }, flights
});

test('pairs matching flights and reserves entire runway interval on a compatible stand', () => {
  const s = schedule([
    flight(480, 'arrival'), flight(500, 'arrival', { flight_number: 'QZ13' }),
    flight(540, 'departure'), flight(560, 'departure', { flight_number: 'QZ14' })
  ]);
  const p = planFlightDay(s, field(1));
  assert.deepEqual(p, planFlightDay(s, field(1)));
  assert.equal(checkFlightDay(s, p), true);
  assert.equal(p.movements[0].end.designator, '36');
  assert.equal(p.movements[0].pair, 2);
  assert.equal(p.movements[2].pair, 0);
  assert.deepEqual(p.movements[0].occupancy, { start: 480 * 60, end: 540 * 60 });
  assert.equal(p.movements[1].stand, null);
  assert.match(p.movements[1].standReason, /free stand/);
  assert.equal(p.movements[0].otherBearing, 90);
});

test('spacing stays inside each original hour and reports impossible intervals', () => {
  const s = schedule([flight(539, 'arrival'), flight(540, 'departure'), flight(540, 'arrival')]);
  const p = planFlightDay(s, field(), { intervalSeconds: 120 });
  assert.equal(checkFlightDay(s, p, { intervalSeconds: 120 }), true);
  for (const r of p.movements) {
    assert.equal(Math.floor(r.time / 3600), Math.floor(r.scheduledTime / 3600));
    assert.equal(r.time - r.scheduledTime, r.shiftSeconds);
  }
  const crowded=planFlightDay(s,field(),{intervalSeconds:7200});
  assert.ok(crowded.dropped.length);
  assert.throws(()=>checkFlightDay(s,crowded,{intervalSeconds:7200}),/dropped/);
  assert.equal(checkFlightDay(s,crowded,{intervalSeconds:7200,allowDropped:true}),true);
  const tampered = structuredClone(p);
  tampered.movements.pop();
  assert.throws(() => checkFlightDay(s, tampered, { intervalSeconds: 120 }), /counts/);
});

test('weekly schedules use selected weekday and estimate missing aircraft', () => {
  const s = schedule([
    flight(10, 'arrival', { weekday: 0 }),
    flight(20, 'departure', { weekday: 1, type: null, other_position: null }),
  ]);
  delete s.date;
  const options = { date: '2026-02-03', runway: '18', fleets: { QZX: ['E190'] },
    airports: { YYYY: [0, 1] } };
  const p = planFlightDay(s, field(), options);
  assert.equal(p.movements.length, 1);
  assert.equal(p.movements[0].type, 'E190');
  assert.equal(p.movements[0].typeStatus, 'Estimated');
  assert.equal(p.movements[0].end.designator, '18');
  assert.deepEqual(p.movements[0].occupancy, { start: 300, end: 1200 });
  assert.equal(checkFlightDay(s, p, options), true);
});

test('unknown airline cannot pair, while same-size aircraft share a turn', () => {
  const s = schedule([
    flight(0, 'arrival', { airline: null, other_position: null }),
    flight(60, 'departure', { airline: null }),
    flight(120, 'arrival'), flight(180, 'departure', { type: 'E190' })
  ]);
  const p = planFlightDay(s, field());
  assert.equal(p.movements[0].pair,null);
  assert.equal(p.movements[1].pair,null);
  assert.equal(p.movements[2].pair,3);
  assert.equal(p.movements[3].visualType,'A320');
  assert.equal(p.movements[0].otherBearing, null);
  assert.equal(p.movements[0].occupancy.end, 900);
  assert.equal(checkFlightDay(s, p), true);
});

test('reports missing network endpoints and validates date and overrides', () => {
  const s = schedule([flight(60, 'arrival'), flight(120, 'departure')]);
  const noExit = field(); noExit.exits = [];
  const noHold = field(); noHold.holds = [];
  assert.match(planFlightDay(s,noExit).dropped[0].reason,/exit/);
  assert.match(planFlightDay(s,noHold).dropped[0].reason,/hold/);
  assert.throws(() => planFlightDay(s, field(), { runway: '99' }), /runway/);
  assert.throws(() => planFlightDay(s, field(), { date: '2026-02-30' }), /date/);
  assert.throws(() => planFlightDay(s, field(), { intervalSeconds: 0 }), /interval/);
});

test('weighted runway selection is stable and falls back to the same month of another year', () => {
  const s = schedule([flight(60, 'arrival')]);
  delete s.date;
  s.runway_shares_monthly = { '2025-02': { '18': 1, '36': 1 } };
  const choices = new Set();
  for (let day = 1; day <= 28; day++) {
    const options = { date: '2026-02-' + String(day).padStart(2, '0') };
    const plan = planFlightDay(s, field(), options);
    assert.deepEqual(plan, planFlightDay(s, field(), options));
    assert.equal(plan.assumptions[0].reason, 'month of year share');
    choices.add(plan.movements[0].end.designator);
  }
  assert.equal(choices.size, 2);
});

test('remote preference and runway exit distance are respected', () => {
  const s = schedule([flight(60, 'arrival', { gate: 'S1' })]);
  const f = field();
  f.runways[0].length_m = 2700;
  f.exits.push({ runway: '18/36', end: '36', node: 3, kind: 'rapid', distance_m: 300 });
  const p = planFlightDay(s, f, { runway: '36', remoteAirlines: ['QZX'] });
  assert.equal(p.movements[0].stand.id, 'S1');
  assert.equal(p.movements[0].requestedStand, 'S1');
  assert.equal(p.movements[0].standPreferenceUsed, 'remote');
  assert.equal(p.movements[0].exit.distance_m, 1800);
  assert.equal(checkFlightDay(s, p), true);
  const override = schedule([flight(60, 'arrival', { standPreference: 'contact' })]);
  assert.equal(planFlightDay(override, f, { remoteAirlines: ['QZX'] }).movements[0].stand.id, 'S0');
});

test('gate separation prevents a faster arrival overtaking a slower one', () => {
  const s=schedule([flight(600,'arrival',{type:'A320',flight_number:'QZ1'}),
    flight(602,'arrival',{type:'AT72',flight_number:'QZ2'}),
    flight(604,'arrival',{type:'A320',flight_number:'QZ3'})]);
  const p=planFlightDay(s,field(3));
  assert.equal(checkFlightDay(s,p),true);
  assert.ok(p.movements.some(r=>r.shiftSeconds!==0));
  assert.ok(p.movements.every(r=>r.exitSpeed===25));
});

test('capacity and short runways report dropped flights without taking down the day', () => {
  const crowded=schedule(Array.from({length:45},(_,i)=>
    flight(600,'departure',{flight_number:'QZ'+String(i).padStart(2,'0')})));
  const p=planFlightDay(crowded,field());
  assert.equal(p.movements.length,40);
  assert.equal(p.dropped.length,5);
  assert.equal(p.issues.filter(i=>i.kind==='dropped').length,5);
  assert.throws(()=>checkFlightDay(crowded,p),/dropped/);
  assert.equal(checkFlightDay(crowded,p,{allowDropped:true}),true);
  const f=field(); f.runways[0].length_m=2000;
  const mixed=schedule([flight(600,'departure'),flight(610,'arrival',{type:'A359'})]);
  const q=planFlightDay(mixed,f);
  assert.equal(q.movements.length,1);
  assert.match(q.dropped[0].reason,/short/);
  assert.equal(checkFlightDay(mixed,q,{allowDropped:true}),true);
});

test('first reachable exit is chosen by braking distance and exit kind', () => {
  const f=field();
  f.exits.push({id:'early',runway:'18/36',end:'36',node:3,kind:'rapid',distance_m:1100,usable:true},
    {id:'too-early',runway:'18/36',end:'36',node:4,kind:'rapid',distance_m:500,usable:true});
  const p=planFlightDay(schedule([flight(600,'arrival')]),f,{runway:'36'});
  assert.equal(p.movements[0].exit.id,'early');
  assert.equal(p.movements[0].exitSpeed,25);
});

test('same-minute flights are ordered by number regardless of input order', () => {
  const flights=['QZ3','QZ1','QZ2'].map(flight_number=>flight(600,'arrival',{flight_number}));
  const order=rows=>planFlightDay(schedule(rows),field()).movements.map(r=>[r.flight_number,r.time]);
  assert.deepEqual(order(flights),order(flights.toReversed()));
  assert.deepEqual(order(flights).map(r=>r[0]),['QZ1','QZ2','QZ3']);
});

test('short taxi turnarounds are split and stand shortages reported', () => {
  const f=field(1), s=schedule([flight(600,'arrival'),flight(601,'departure')]);
  const network={route:()=>({length:5000}),holdFor:()=>f.holds[0]};
  const p=planFlightDay(s,f,{minimumTurnSeconds:0,network});
  assert.ok(p.movements.every(r=>r.pair===null));
  assert.ok(p.issues.some(i=>i.kind==='stand overflow'));
  assert.equal(checkFlightDay(s,p,{minimumTurnSeconds:0}),true);
});

test('a count-only sample cannot establish a turnaround identity',()=>{
  const s=schedule([flight(600,'arrival',{unassigned_service:true}),flight(660,'departure')]);
  const plan=planFlightDay(s,field());
  assert.equal(plan.movements.length,2);
  assert.ok(plan.movements.every(r=>r.pair===null));
  assert.equal(checkFlightDay(s,plan),true);
});
