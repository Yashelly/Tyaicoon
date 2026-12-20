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

test('spacing stays inside each original hour and rejects impossible intervals', () => {
  const s = schedule([flight(539, 'arrival'), flight(540, 'departure'), flight(540, 'arrival')]);
  const p = planFlightDay(s, field(), { intervalSeconds: 120 });
  assert.equal(checkFlightDay(s, p, { intervalSeconds: 120 }), true);
  for (const r of p.movements) {
    assert.equal(Math.floor(r.time / 3600), Math.floor(r.scheduledTime / 3600));
    assert.equal(r.time - r.scheduledTime, r.shiftSeconds);
  }
  assert.throws(() => planFlightDay(s, field(), { intervalSeconds: 7200 }), /interval/);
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
  assert.deepEqual(p.movements[0].occupancy, { start: 0, end: 1200 });
  assert.equal(checkFlightDay(s, p, options), true);
});

test('unknown airline or different type cannot form a turnaround', () => {
  const s = schedule([
    flight(0, 'arrival', { airline: null, other_position: null }),
    flight(60, 'departure', { airline: null }),
    flight(120, 'arrival'), flight(180, 'departure', { type: 'E190' })
  ]);
  const p = planFlightDay(s, field());
  assert.ok(p.movements.every(r => r.pair === null));
  assert.equal(p.movements[0].otherBearing, null);
  assert.equal(p.movements[0].occupancy.end, 3600);
  assert.equal(checkFlightDay(s, p), true);
});

test('requires network endpoints and validates date and overrides', () => {
  const s = schedule([flight(60, 'arrival'), flight(120, 'departure')]);
  const noExit = field(); noExit.exits = [];
  const noHold = field(); noHold.holds = [];
  assert.throws(() => planFlightDay(s, noExit), /exit/);
  assert.throws(() => planFlightDay(s, noHold), /hold/);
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
