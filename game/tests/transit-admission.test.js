import test from 'node:test';
import assert from 'node:assert/strict';
import {collisionIndex,bodyOverlap} from '../src/traffic-collisions.js';
import {createTransitMotion} from '../src/traffic-transit-motion.js';
import {laneOccupancy} from '../src/traffic-transit-occupancy.js';
import {sampleLane} from '../src/traffic-network.js';
import {admissionAllowance,pathSamples,rowAgainst} from '../src/transit-admission.js';

// Pure rule. Samples 3 m apart; a fake occupancy marks which samples lie on lanes: 'west' runs against an
// eastbound body, 'north' against a southbound one.
const tangent = lane => lane.id === 'west' ? {dx: -1, dz: 0} : {dx: 0, dz: 1};
const body = (aheadM, dx = 1, dz = 0) => ({id: 'bus', part: 0, x: aheadM, z: 0, dx, dz, length: 12, width: 2.55, aheadM});
function rule({against, turn = true, occupiedAt = [], rowsNow = [], horizon = 48}) {
  const path = [];
  for (let a = 3; a <= horizon; a += 3) path.push(turn && a >= 30 ? body(a, 0, -1) : body(a));
  const samples = pathSamples(path);
  const occupancy = bodies => against.includes(bodies[0].aheadM) ? [{lane: {id: 'west'}, m: 1}, {lane: {id: 'north'}, m: 1}] : [];
  return admissionAllowance({front: body(0), rowsNow, samples, occupancy, laneTangent: tangent,
    occupied: b => occupiedAt.includes(b.aheadM)});
}

test('admission holds a turning bus before oncoming lanes when the far side is occupied', () => {
  assert.equal(rule({against: [9, 12, 15], occupiedAt: [18]}), 6);
  assert.equal(rule({against: [3, 6], occupiedAt: [9]}), 0);
});

test('admission lets the bus go when the far side has room for its body and 2 m', () => {
  assert.equal(rule({against: [9, 12, 15], occupiedAt: [27]}), Infinity);
  assert.equal(rule({against: [9, 12, 15]}), Infinity);
});

test('admission does not apply without a turn, once on the oncoming lane, or beyond its horizon', () => {
  assert.equal(rule({against: [9, 12, 15], occupiedAt: [18], turn: false}), Infinity);
  assert.equal(rule({against: [9, 12, 15], occupiedAt: [18], rowsNow: [{lane: {id: 'west'}, m: 1}]}), Infinity);
  const all = Array.from({length: 16}, (_, i) => 3 * (i + 1));
  assert.equal(rule({against: all, occupiedAt: [18]}), Infinity);
  assert.equal(rule({against: []}), Infinity);
});

test('a lane counts as oncoming only beyond 120 degrees from the body heading', () => {
  const lane = {id: 'l'}, at = (dx, dz) => () => ({dx, dz});
  assert.equal(rowAgainst({lane, m: 0}, {dx: 1, dz: 0}, at(-1, 0)), true);
  assert.equal(rowAgainst({lane, m: 0}, {dx: 1, dz: 0}, at(0, -1)), false);
  assert.equal(rowAgainst({lane, m: 0}, {dx: 1, dz: 0}, at(-.4, -Math.sqrt(1 - .16))), false);
  assert.equal(rowAgainst({lane, m: 0}, {dx: 1, dz: 0}, at(-.8, -.6)), true);
  assert.equal(rowAgainst({lane: null, m: 0}, {dx: 1, dz: 0}, at(-1, 0)), false);
});

// The rule inside the motion: a bus drives east, swings across a westbound lane and turns south into an exit.
const swing = 15 * Math.PI / 180, C = [20 * Math.cos(swing), -20 * Math.sin(swing)];
function poseAt(m) {
  if (m < 0) return {x: m, z: 0, dx: 1, dz: 0};
  if (m < 20) return {x: m * Math.cos(swing), z: -m * Math.sin(swing), dx: Math.cos(swing), dz: -Math.sin(swing)};
  return {x: C[0], z: C[1] - (m - 20), dx: 0, dz: -1};
}
const footprint = m => ({id: 'bus', part: 0, ...poseAt(m), length: 12, width: 2.55, speed: 4});
function schedule() {
  const meterAt = time => -40 + 4 * time;
  const rows = (id, time) => {
    if (time < 0 || time > 200) return [];
    const meter = meterAt(time), b = footprint(meter);
    return [{id: 'bus', busId: 'bus', lane: null, footprints: [b], speed: 4, pose: {xy: [b.x, b.z, 0], meter, speed: 4}}];
  };
  const s = time => rows('bus', time);
  s.forTrip = rows;
  s.pathAhead = (_id, time, horizon) => {
    const meter = meterAt(time), out = [];
    for (let aheadM = 3; aheadM <= horizon; aheadM += 3) out.push({...footprint(meter + aheadM), aheadM});
    return out;
  };
  return s;
}
const westbound = {id: 'west', parts: [{x: 80, z: -3.2, dx: -1, dz: 0, length: 160, at: 0}], offsetM: 0, length: 160};
const makeNet = limits => ({lanes: new Map([['west', westbound]]), profile: {models: []}, unproject: (x, z) => [x, z], limits});
const exitCar = {id: 'car', x: C[0], z: C[1] - 9, dx: 0, dz: -1, length: 4.5, width: 1.8};
const onOncoming = (net, b) => laneOccupancy(net, [b]).some(row => rowAgainst(row, b, (lane, m) => sampleLane(lane, m)));

function run(limits, withCar, seconds = 80) {
  const net = makeNet(limits), motion = createTransitMotion(schedule(), net), cars = collisionIndex();
  if (withCar) cars.add(exitCar);
  motion.seed(0);
  const frames = [];
  let entered = false, hidden = false;
  for (let t = .5; t <= seconds; t += .5) {
    motion.advance(t, cars);
    const [b] = motion.bodies();
    if (!b) { hidden = true; continue; }
    entered ||= onOncoming(net, b);
    frames.push(JSON.stringify(motion.frame()));
  }
  return {motion, frames, entered, hidden, last: motion.bodies()[0]};
}

test('without the flag the bus enters the oncoming lane and stops there against the car in its exit', () => {
  const off = run({}, true);
  assert.equal(off.entered, true);
  assert.ok(bodyOverlap(off.last, exitCar, 0) === 0);
});

test('with busAdmission the bus waits before the oncoming lane, visible and holding, and claims after 45 s', () => {
  const on = run({busAdmission: true}, true);
  assert.equal(on.entered, false);
  assert.equal(on.hidden, false);
  const state = on.motion.snapshot().get('bus');
  assert.equal(state.override.holding, true);
  assert.ok(state.admissionSince != null && 80 - state.admissionSince >= 45);
  assert.equal(on.motion.intent(80, 90).heads.get('bus').maneuverRoom, 90);
});

test('with busAdmission and a free exit the bus drives exactly as without the flag', () => {
  const off = run({}, false, 40), on = run({busAdmission: true}, false, 40);
  assert.equal(on.entered, true);
  assert.deepEqual(on.frames, off.frames);
});

test('busAdmission false equals no flag, step by step', () => {
  const a = run({}, true), b = run({busAdmission: false}, true);
  assert.deepEqual(a.frames, b.frames);
});

test('the bus moves on once the exit clears', () => {
  const net = makeNet({busAdmission: true}), motion = createTransitMotion(schedule(), net), cars = collisionIndex();
  cars.add(exitCar);
  motion.seed(0);
  for (let t = .5; t <= 40; t += .5) motion.advance(t, cars);
  const waiting = motion.bodies()[0];
  assert.equal(onOncoming(net, waiting), false);
  for (let t = 40.5; t <= 80; t += .5) motion.advance(t, collisionIndex());
  const after = motion.bodies()[0];
  assert.ok(after.z < -10, 'the bus has crossed and turned into the exit');
  assert.equal(motion.snapshot().get('bus').admissionSince, undefined);
});
