import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrafficState} from '../src/traffic-sim.js';
import {waitRings} from '../src/traffic-waits.js';
import {explainWaits} from '../src/traffic-drivers.js';
import {measureWaits} from '../scripts/lib/traffic-waits.mjs';

// Fictional streets around one node at the middle of the map, 300 m arms, in metres (x east, z south).
const xy = (x, z) => [x / 111320, -z / 111132], ARM = 300, date = '2026-12-04';
const at = degrees => [Math.cos(degrees * Math.PI / 180) * ARM, Math.sin(degrees * Math.PI / 180) * ARM];
const street = (id, way, from, to, s, e, offsetM, direction = 'forward') => ({id, way, from, to, coordinates: [xy(...s), xy(...e)],
  speedKph: 50, order: 0, direction, highway: 'secondary', offsetM});
const network = (lanes, movements) => ({version: 1, bbox: [-.01, -.01, .01, .01], lanes, movements: movements.map(([from, to, turn]) => ({from, to, turn})),
  crossings: [], turnRestrictions: [], platforms: [], controls: [], signalPlans: {}});

// Two ordinary two-way streets, one lane each way, crossing without signals or signs. Every turn is allowed.
function crossroads() {
  const lanes = [], movements = [], names = ['west', 'north', 'east', 'south'];
  names.forEach((name, i) => {
    const arm = at(180 + 90 * i), way = 1 + i % 2, outward = i < 2 ? ['forward', 'backward'] : ['backward', 'forward'];
    lanes.push(street('from-' + name, way, 1 + i, 9, arm, [0, 0], 1.6, outward[0]), street('to-' + name, way, 9, 1 + i, [0, 0], arm, 1.6, outward[1]));
    ['left', 'through', 'right'].forEach((turn, k) => movements.push(['from-' + name, 'to-' + names[(i + 1 + k) % 4], turn]));
  });
  return network(lanes, movements);
}
// A side street joins a one-way street at a right angle.
const sideStreet = () => network([street('main', 1, 1, 9, [-ARM, 0], [0, 0], 0), street('side', 2, 2, 9, at(-90), [0, 0], 0),
  street('on', 1, 9, 3, [0, 0], [ARM, 0], 0)], [['main', 'on', 'through'], ['side', 'on', 'left']]);

function simulate(raw, level) {
  const sim = createTrafficState(raw, {weekly: Array.from({length: 7}, () => Array(24).fill(level))}, date, null, null,
    {limits: {carBubble: true, transitFollow: true, carBubbleRadiusM: 360}});
  sim.attachService({version: 1, date, trips: [], stops: {}, shapes: {}, patterns: []}, []);
  sim.setBubble(xy(0, 0));
  return sim;
}
const MINUTES = 10, run = (raw, level) => measureWaits(simulate(raw, level), {start: 36000, seconds: MINUTES * 60});

// These two describe what happens today (#45). The fix turns them round: no ring, and cars get through.
for (const [name, raw] of [['a crossroads', crossroads], ['a side street', sideStreet]]) {
  test(`today ${name} without signals locks in daytime traffic: the cars at the node wait for one another`, () => {
    const {rings, entered, standing} = run(raw(), .75), [ring] = rings;
    assert.ok(ring.atEnd && ring.seconds > MINUTES * 60 - 60, `locked within a minute and never freed (${ring.seconds} s)`);
    const members = new Set(ring.cars.map(c => c.id));
    for (const car of ring.cars) {
      assert.ok(car.for.some(id => members.has(id)), 'each waits for another of them');
      assert.ok(ARM - car.m < 7, `each stands with its body over the node (${(ARM - car.m).toFixed(1)} m from it)`);
      assert.ok(['body', 'admission'].includes(car.why), car.why);
    }
    assert.equal(entered, 0, 'nobody gets through');
    assert.ok(standing >= 8, 'queues grow behind them');
  });
}

test('a ring is only the cars that wait for one another, not the queue behind them', () => {
  const rows = new Map(Object.entries({a: ['b'], b: ['c'], c: ['a'], queue: ['a'], tail: ['queue'], red: [], pair1: ['pair2', 'gone'], pair2: ['pair1']})
    .map(([id, ids]) => [id, {id, for: ids}]));
  assert.deepEqual(waitRings(rows), [['a', 'b', 'c'], ['pair1', 'pair2']]);
  // A queue longer than the call stack is deep.
  const long = new Map(Array.from({length: 20000}, (_, i) => ['q' + i, {id: 'q' + i, for: ['q' + (i + 1)]}]));
  assert.deepEqual(waitRings(long), []);
});

test('the diagnostic does not change the simulation', () => {
  const cars = on => {
    const sim = simulate(crossroads(), .75);
    if (on) measureWaits(sim, {start: 36000, seconds: 120}); else { explainWaits(null); sim.drivers.seekTo(36000); for (let t = .5; t <= 120; t += .5) sim.drivers.stepToward(36000 + t, Infinity); }
    return sim.carsAt(sim.drivers.tick).map(c => [c.id, c.lane, c.m, c.speed]);
  };
  assert.deepEqual(cars(true), cars(false));
});
