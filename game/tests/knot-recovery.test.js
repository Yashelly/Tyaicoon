import test from 'node:test';
import assert from 'node:assert/strict';
import {createKnotRecovery, RECOVERY_TRIGGER_S, PHASE_S, HOLDOFF_S, HOLD_AFTER_REVERSE_S, REVERSE_MAX_M} from '../src/knot-recovery.js';
import {sweptBusClearance} from '../src/traffic-transit-motion.js';
import {bodyOverlap, clearAdvance, collisionIndex, privateBody, sweptBusIndex} from '../src/traffic-collisions.js';
import {createDrivers} from '../src/traffic-drivers.js';
import {buildNetwork} from '../src/traffic-network.js';

const pair = new Map([['bus|car', {bus: 'bus', car: 'car'}]]);
const still = {separated: false, transitMoved: false, carMoved: false, reverseStuck: false, partnerMovedLength: false};

test('knotRecovery triggers after 45 s of mutual hold, not before, and not while the hold breaks', () => {
  const r = createKnotRecovery();
  for (let t = 0; t < RECOVERY_TRIGGER_S; t += .5) r.observe(t, pair);
  assert.equal(r.active.size, 0);
  r.observe(RECOVERY_TRIGGER_S, pair);
  assert.equal(r.active.size, 1);
  assert.equal(r.transitRelease().get('bus'), 'car', 'the transit vehicle moves first');
  const broken = createKnotRecovery();
  for (let t = 0; t <= 60; t += .5) broken.observe(t, t === 30 ? new Map() : pair);
  assert.equal(broken.active.size, 0, 'a break restarts the clock');
});

test('knotRecovery phases: transit, then car, then a reverse of at most 1 m, then a hold that ends when the partner moves on', () => {
  const r = createKnotRecovery();
  for (let t = 0; t <= RECOVERY_TRIGGER_S; t += .5) r.observe(t, pair);
  const key = 'bus|car', rec = () => r.active.get(key);
  let t = RECOVERY_TRIGGER_S;
  for (; t < RECOVERY_TRIGGER_S + PHASE_S; t += .5) r.advance(key, t, still);
  r.advance(key, t, still);
  assert.equal(rec().phase, 'car');
  assert.equal(r.forCar('car').phase, 'car');
  for (const end = t + PHASE_S; t <= end; t += .5) r.advance(key, t, still);
  assert.equal(rec().phase, 'reverse');
  assert.equal(rec().reverseLeft, REVERSE_MAX_M);
  rec().reversed = .75; rec().reverseLeft = 0;
  r.advance(key, t, still);
  assert.equal(rec().phase, 'hold');
  r.advance(key, t + 1, {...still, partnerMovedLength: true});
  assert.equal(r.active.size, 0);
  assert.equal(r.stats.reverses, 1);
  assert.equal(r.stats.reverseMetres, .75);
});

test('knotRecovery ends a release on separation and holds the pair off, then caps it at 3 in 10 minutes', () => {
  const r = createKnotRecovery(), key = 'bus|car';
  let t = 0;
  const cycle = () => {
    const from = t;
    while (r.active.size === 0 && t < from + 400) { r.observe(t, pair); t += .5; }
    if (r.active.size) r.advance(key, t, {...still, separated: true});
  };
  cycle();
  assert.equal(r.stats.releasedBy.transit, 1);
  const ended = t;
  for (; t < ended + HOLDOFF_S - 1; t += .5) r.observe(t, pair);
  assert.equal(r.active.size, 0, 'held off for 120 s');
  cycle(); cycle();
  assert.equal(r.stats.triggered, 3);
  for (const until = t + 200; t < until; t += .5) r.observe(t, pair);
  assert.equal(r.stats.triggered, 3, 'capped at 3 within 10 minutes');
  assert.equal(r.stats.capped, 1);
  assert.ok(HOLD_AFTER_REVERSE_S > 0);
});

const box = (x, z, dx = 1, dz = 0, length = 12, width = 2.55, id = 'bus') => ({id, part: 0, x, z, dx, dz, length, width});

test('knotRecovery: a transit step ignores the padding toward its partner only, and real overlap stays forbidden', () => {
  const start = box(0, 0), next = box(1, 0);
  const near = collisionIndex(); near.add(box(9.35, 0, 1, 0, 4.6, 1.8, 'car')); // its rear 5 cm beyond the bus front after the step
  const fails = new Set();
  assert.ok(sweptBusClearance([start], [next], near, collisionIndex(), undefined, null, fails) < 1);
  assert.ok(fails.has('car'), 'the failing obstacle is named');
  assert.equal(sweptBusClearance([start], [next], near, collisionIndex(), undefined, 'car'), 1);
  assert.ok(sweptBusClearance([start], [next], near, collisionIndex(), undefined, 'someone else') < 1, 'only toward the partner');
  const into = collisionIndex(); into.add(box(9.1, 0, 1, 0, 4.6, 1.8, 'car')); // 0.2 m of real overlap after the step
  assert.ok(sweptBusClearance([start], [next], into, collisionIndex(), undefined, 'car') < 1);
});

test('knotRecovery: a car step ignores the padding toward its partner only, never with real overlap', () => {
  const lane = {id: 'lane', offsetM: 0, length: 64, parts: [{x: -40, z: 0, dx: 1, dz: 0, length: 64, at: 0}]};
  const car = () => ({id: 'car', lane, m: 30, length: 4.6, width: 1.8, wait: 0, speed: 0});
  const start = privateBody(car(), 30, 0);
  const bus = box(start.x + 2.3 + .05 + 6 + .3, 0); // 35 cm ahead after the car moves 0.3 m
  const buses = sweptBusIndex([bus], [bus]), fails = new Set();
  const held = clearAdvance(car(), 1, .5, buses, collisionIndex(), false, null, fails);
  assert.ok(held < 1 && fails.has('bus'));
  const freed = clearAdvance(car(), 1, .5, buses, collisionIndex(), false, 'bus');
  assert.ok(freed > held);
  const after = privateBody(car(), 30 + freed, .5);
  assert.equal(bodyOverlap(after, bus, 0), 0);
});

const xy = (x, z) => [x / 111320, -z / 111132];
const profile = {weekly: Array.from({length: 7}, () => Array(24).fill(.75))}, date = '2026-12-04';
const lane = (id, way, from, to, s, e) => ({id, way, from, to, coordinates: [xy(...s), xy(...e)], speedKph: 50, order: 0,
  direction: 'forward', highway: 'primary', offsetM: 0});
function run(limits, seconds) {
  const raw = {version: 1, bbox: [-.002, -.002, .002, .002], lanes: [lane('north', 1, 1, 2, [0, -120], [0, 0]), lane('east', 2, 2, 3, [0, 0], [120, 0])],
    crossings: [], turnRestrictions: [], platforms: [], controls: [], signalPlans: {}, movements: [{from: 'north', to: 'east', turn: 'right'}]};
  const net = buildNetwork(raw, profile, date);
  net.limits = limits;
  const [bx, bz] = net.project(xy(30, -6));
  const body = a => ({id: 'bus', part: 0, x: bx - a, z: bz, dx: -1, dz: 0, length: 12, width: 2.55, speed: 0});
  const scheduled = () => [{id: 'bus', busId: 'bus', lane: null, footprints: [body(0)], speed: 0, pose: {meter: 0, xy: xy(30, -6).concat(0), speed: 0}}];
  scheduled.forTrip = () => scheduled();
  scheduled.pathAhead = (id, time, horizon, includeDwell, stride = 3) => {
    const out = []; for (let a = stride; a <= horizon; a += stride) out.push({...body(a), aheadM: a}); return out; };
  const drivers = createDrivers(net, scheduled), frames = [];
  for (let s = 0; s <= seconds; s += 5) frames.push(JSON.stringify(drivers.poses(xy(0, -60), 400, s, 1000).map(c => [c.id, c.lane, c.m, c.speed])));
  return {drivers, frames};
}

test('knotRecovery off equals today, and on is deterministic', () => {
  assert.deepEqual(run({knotRecovery: false}, 90).frames, run({}, 90).frames);
  const a = run({knotRecovery: true}, 90), b = run({knotRecovery: true}, 90);
  assert.deepEqual(a.frames, b.frames);
  assert.ok(a.drivers.recoveryStats && Number.isFinite(a.drivers.recoveryStats.triggered));
});
