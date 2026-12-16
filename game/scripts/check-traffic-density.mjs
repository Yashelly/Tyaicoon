// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('traffic-density');
// Runs the lane simulation of a built scene in Node, as the traffic worker does, from a cold
// seed at --from to --to, and reports:
//  - by OSM highway class: cars per kilometre of lane, averaged over samples every 10 s after --warmup seconds, against
//    the density the model seeds (1000 / spacing, traffic-drivers.js) at the same demand level;
//    simulated flow across the middle of the attributed lanes, in vehicles per hour, against the detector's own
//    Friday count for that hour in the hold-out week and its normalisation count (95th percentile hour) times the
//    profile level used for that hour.
// The density by class shows whether port admission drains or crowds some street classes over time (a real
// imbalance) or the drawn picture only looked like packs. Fails when a class with at least 5 lane-km and a seeded
// density of at least 1 car/km ends outside 0.5–2 times it. Also reported, not asserted: the share of cars that
// stood still for 60 s or more and the lanes holding cars still for 120 s at the end.
//   [--warmup 300] [--out result.json]
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createTrafficState} from '../src/traffic-sim.js';
import {CAR_FIELDS, explainJunctions} from '../src/traffic-drivers.js';
import {parseArgs} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {scene: host.scene, from: '07:55', to: '08:55', warmup: '300'});
required(opts, 'scene');

const clockSeconds = text => { const [h, m] = text.split(':').map(Number); return h * 3600 + m * 60; };
const from = clockSeconds(opts.from), to = clockSeconds(opts.to), warmup = +opts.warmup;
const dir = opts.scene.replace(/\/$/, '');
const scene = JSON.parse(readFileSync(dir + '/scene.json', 'utf8'));
const raw = JSON.parse(readFileSync(dir + '/' + scene.trafficNetwork.file, 'utf8'));
const sim = createTrafficState(raw, scene.roadTraffic, scene.clock.date);
if (scene.liveTransit?.file) sim.attachService(JSON.parse(readFileSync(dir + '/' + scene.liveTransit.file, 'utf8')), scene.liveTransit.models);
const net = sim.net, lanes = [...net.lanes.values()], drivers = sim.drivers;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
// The seeded density of a lane at time t (traffic-drivers.js spacing()).
const seededPerKm = (lane, t) => 1000 / (clamp(112.5 / (.012 + net.laneDemand(lane, t)) / lane.load, 18, 4500) / lane.demandScale);
const classOf = lane => (lane.highway ?? 'unknown').replace(/_link$/, '') + (lane.transit ? ' (transit lane)' : '');
const eligible = lanes.filter(l => Number.isFinite(l.demandScale) && !l.transit);

const started = performance.now();
drivers.seekTo(from);
const classes = new Map(), detectors = new Map();
for (const lane of eligible) {
  const k = classOf(lane);
  if (!classes.has(k)) classes.set(k, {lanes: 0, km: 0, carSum: 0, seededSum: 0, samples: 0, speedSum: 0, speedN: 0});
  const c = classes.get(k); c.lanes++; c.km += lane.length / 1000;
}
for (const lane of lanes) if (lane.detector) {
  const d = lane.detector.measurementpoint;
  if (!detectors.has(d)) detectors.set(d, {name: lane.detector.name, lanes: [], crossings: 0, carsOnLanes: 0, samples: 0, detector: lane.detector});
  detectors.get(d).lanes.push(lane);
}
const laneIndex = new Map(lanes.map((l, i) => [l, i]));
const detectorOfLane = new Map();
for (const [d, entry] of detectors) for (const lane of entry.lanes) detectorOfLane.set(laneIndex.get(lane), d);
// Numeric ids for the packed arrays (as the worker's name table): a string id stored in a Float64Array is NaN.
const numbers = new Map();
const nameOf = id => { let n = numbers.get(id); if (n === undefined) numbers.set(id, n = numbers.size + 1); return n; };
let previous = new Map(), counted = 0, perSample = [];
// Seconds each car has stood still (below 0.5 m/s), and its lane, for the gridlock summary.
const still = new Map(), why = new Map();
for (let t = from + .5; t <= to + 1e-9; t += .5) {
  if (t > to - 20) explainJunctions(why);  // the admission reasons of the last 20 s, for the queue heads below
  drivers.stepToward(t, Infinity);
  const packed = drivers.pack(nameOf), cars = packed.cars, now = new Map();
  const measuring = t >= from + warmup;
  for (let k = 0; k < cars.length; k += CAR_FIELDS) {
    const id = cars[k], lane = cars[k + 7], m = cars[k + 8];
    now.set(id, [lane, m]);
    still.set(id, cars[k + 5] < .5 ? (still.get(id) ?? 0) + .5 : 0);
    const d = detectorOfLane.get(lane);
    if (!measuring || d === undefined) continue;
    const mid = lanes[lane].length / 2, before = previous.get(id);
    // Crossed the middle of a detector lane since the last tick (on the same lane, or entered past the middle).
    if (m >= mid && (before ? before[0] !== lane || before[1] < mid : false)) detectors.get(d).crossings++;
  }
  previous = now;
  if (measuring && Math.round(t * 2) % 20 === 0) {
    counted++;
    const onLane = new Map();
    for (let k = 0; k < cars.length; k += CAR_FIELDS) {
      const lane = lanes[cars[k + 7]];
      onLane.set(lane, (onLane.get(lane) ?? 0) + 1);
      const c = classes.get(classOf(lane));
      if (c) { c.speedSum += cars[k + 5]; c.speedN++; }
    }
    for (const lane of eligible) {
      const c = classes.get(classOf(lane));
      c.carSum += onLane.get(lane) ?? 0;
      c.seededSum += seededPerKm(lane, t) * lane.length / 1000;
      c.samples++;
    }
    for (const entry of detectors.values()) { entry.carsOnLanes += entry.lanes.reduce((n, l) => n + (onLane.get(l) ?? 0), 0); entry.samples++; }
    let stuck = 0;
    for (let k = 0; k < cars.length; k += CAR_FIELDS) if ((still.get(cars[k]) ?? 0) >= 60) stuck++;
    perSample.push({t, cars: cars.length / CAR_FIELDS, stuck});
  }
}
const measuredHours = (to - from - warmup) / 3600;
const calibration = opts.holdout ?? host.holdout;
const holdout = calibration ? JSON.parse(readFileSync(calibration, 'utf8')).detectorHoldout : null;
const hour = Math.floor((from + warmup) / 3600);
const firstDay = (new Date(scene.clock.date + 'T00:00:00Z').getUTCDay() + 6) % 7;
const byClass = [...classes].map(([name, c]) => {
  const perSampleSamples = c.samples / c.lanes;
  const perKm = c.carSum / perSampleSamples / c.km, seeded = c.seededSum / perSampleSamples / c.km;
  return {class: name, lanes: c.lanes, laneKm: +c.km.toFixed(1), carsPerKm: +perKm.toFixed(2), seededPerKm: +seeded.toFixed(2),
    ratio: +(perKm / seeded).toFixed(2), meanSpeedKmh: c.speedN ? +(c.speedSum / c.speedN * 3.6).toFixed(1) : null};
}).sort((a, b) => b.laneKm - a.laneKm);
const atDetectors = [...detectors].map(([d, e]) => {
  const level = e.detector.weekly[firstDay][hour];
  return {measurementpoint: d, name: e.name, lanes: e.lanes.length, laneKm: +(e.lanes.reduce((n, l) => n + l.length, 0) / 1000).toFixed(2),
    simulatedPerHour: Math.round(e.crossings / measuredHours), profilePerHour: Math.round(level * e.detector.normalizationCount),
    holdoutFridayPerHour: holdout?.fridayCountByHourAndMeasurementpoint[String(hour)]?.[String(d)] ?? null,
    carsPerKm: +(e.carsOnLanes / e.samples / (e.lanes.reduce((n, l) => n + l.length, 0) / 1000)).toFixed(1)};
}).sort((a, b) => a.measurementpoint - b.measurementpoint);
const population = perSample.map(s => s.cars);
// Lanes holding the cars that have stood still longest at the end.
const stuckLanes = new Map();
for (const [id, [lane]] of previous) if ((still.get(id) ?? 0) >= 120) stuckLanes.set(lane, (stuckLanes.get(lane) ?? 0) + 1);
// Heads of queues that have stood for 120 s or more at the end: the first car of a lane, near its end. Why it waits:
// no room downstream, the lamp, a sign or crossing, or the junction admission reason the drivers recorded.
const idOf = new Map([...numbers].map(([id, n]) => [n, id])), heads = {};
const occupied = new Map();
for (const [id, [lane, m]] of previous) { const list = occupied.get(lane) ?? []; list.push({id, m}); occupied.set(lane, list); }
const tailRoom = lane => { const list = occupied.get(lanes.indexOf(lane)); return list ? Math.min(...list.map(c => c.m - 2.5)) : lane.length; };
for (const [index, list] of occupied) {
  const lane = lanes[index], head = list.reduce((a, b) => a.m > b.m ? a : b);
  if ((still.get(head.id) ?? 0) < 120 || lane.length - head.m > 25) continue;
  const lamp = net.lamp(lane, to), room = Math.max(-1, ...lane.next.map(move => tailRoom(move.lane)));
  const reason = !lane.next.length ? 'end of the network' : room < 8 ? 'next lane full' : lamp && lamp !== 'green' ? 'signal ' + lamp
    : lane.crossings.length && !why.has(idOf.get(head.id)) ? 'pedestrian crossing' : 'junction: ' + (why.get(idOf.get(head.id)) ?? 'not a candidate');
  heads[reason] = (heads[reason] ?? 0) + 1;
}
const gridlock = {queueHeadsStill120s: Object.fromEntries(Object.entries(heads).sort((a, b) => b[1] - a[1])),stoodStill60sShare: +(perSample.reduce((n, s) => n + s.stuck, 0) / perSample.reduce((n, s) => n + s.cars, 0)).toFixed(3),
  lanesWithCarsStill120s: stuckLanes.size, carsStill120s: [...stuckLanes.values()].reduce((a, b) => a + b, 0),
  worst: [...stuckLanes].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([lane, n]) => ({lane: lanes[lane].id, highway: lanes[lane].highway, cars: n,
    signal: Boolean(lanes[lane].signal)}))};
const failures = byClass.filter(c => c.laneKm >= 5 && c.seededPerKm >= 1 && (c.ratio < .5 || c.ratio > 2));
const result = {scene: dir, date: scene.clock.date, from: opts.from, to: opts.to, warmupSeconds: warmup, samples: counted,
  population: {first: population[0], last: population.at(-1), min: Math.min(...population), max: Math.max(...population)},
  byClass, detectors: atDetectors, gridlock, failures: failures.map(c => c.class), seconds: +((performance.now() - started) / 1000).toFixed(1)};
if (opts.out) { mkdirSync(opts.out.replace(/\/[^/]*$/, ''), {recursive: true}); writeFileSync(opts.out, JSON.stringify(result, null, 1)); }
console.log(`${dir} ${opts.from}–${opts.to}: ${counted} samples, ${result.population.first}–${result.population.last} cars`);
console.log('class                  lane-km  cars/km  seeded/km  ratio  km/h');
for (const c of byClass) console.log(`${c.class.padEnd(22)} ${String(c.laneKm).padStart(7)} ${String(c.carsPerKm).padStart(8)} ${String(c.seededPerKm).padStart(10)} ${String(c.ratio).padStart(6)} ${String(c.meanSpeedKmh).padStart(5)}`);
console.log('detector  lanes  simulated/h  profile/h  hold-out Fri/h  cars/km');
for (const d of atDetectors) console.log(`${String(d.measurementpoint).padStart(8)} ${String(d.lanes).padStart(6)} ${String(d.simulatedPerHour).padStart(12)} ${String(d.profilePerHour).padStart(10)} ${String(d.holdoutFridayPerHour).padStart(15)} ${String(d.carsPerKm).padStart(8)}`);
console.log('queue heads still ≥ 120 s:', JSON.stringify(gridlock.queueHeadsStill120s));
console.log('stood still ≥ 60 s:', gridlock.stoodStill60sShare, '; cars still ≥ 120 s at the end:', gridlock.carsStill120s, 'on', gridlock.lanesWithCarsStill120s, 'lanes');
if (failures.length) { console.error('Out of 0.5–2 × seeded density:', failures.map(c => c.class).join(', ')); process.exit(1); }
