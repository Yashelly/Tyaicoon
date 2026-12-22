import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrafficState} from '../src/traffic-sim.js';
import {waitRings} from '../src/traffic-waits.js';
import {buildNetwork} from '../src/traffic-network.js';
import {clearOfMovements} from '../src/traffic-collisions.js';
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

// Both locked for good within ten seconds: cars waited at the node itself, across each other's way (#45).
for (const [name, raw, least] of [['a crossroads', crossroads, 150], ['a side street', sideStreet, 80]]) {
  for (const level of [.3, .75]) test(`${name} without signals keeps moving (demand ${level})`, () => {
    const {rings, entered, standing, overlapSeconds} = run(raw(), level);
    assert.deepEqual(rings.map(r => r.cars.map(c => c.lane)), []);
    assert.equal(standing, 0);
    assert.ok(entered >= (level > .5 ? least : 40), `cars get through (${entered})`);
    assert.equal(overlapSeconds, 0, 'and not through one another');
  });
}

test('a car waits where no turn of the others sweeps over it, and no further back', () => {
  const net = buildNetwork(crossroads(), {weekly: Array.from({length: 7}, () => Array(24).fill(.5))}, date);
  const lanes = [...net.lanes.values()], lane = net.lanes.get('from-west');
  const movements = lanes.flatMap(l => l.to === 9 ? l.next.map(m => [l, m.lane]) : []);
  assert.equal(movements.length, 12);
  const clear = clearOfMovements(lane, movements);
  assert.ok(clear > 3 && clear < 7, `behind the edge of the crossing street (${clear} m)`);
  // Nothing but its own way on: it may drive up to the end.
  assert.equal(clearOfMovements(lane, movements.filter(([from]) => from === lane)), 0);
});

test('two cars pass on a street mapped narrower than two cars', () => {
  const narrow = network([street('there', 1, 1, 2, [-ARM, 0], [ARM, 0], .8), street('back', 1, 2, 1, [ARM, 0], [-ARM, 0], .8, 'backward')], []);
  const {rings, standing, overlapSeconds} = run(narrow, .75);
  assert.deepEqual([rings.length, standing, overlapSeconds], [0, 0, 0]);
});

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
