// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('traffic-liveness');
import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {createTrafficState} from '../src/traffic-sim.js';
import {parseArgs} from './lib/browser.mjs';

// Follow identities in an uncapped, fixed-radius view. A vehicle that disappears
// ends its observation. Slow creeping is measured against a two-metre anchor.
const options = parseArgs(process.argv.slice(2), {
  scene: host.scene, center: host.center,
  radius: 300, start: 28800, seconds: 360,
});
required(options, 'scene');
required(options, 'center');

for (const key of ['maxLongStops','minTransitions']) {
  if (options[key] != null && (options[key] === true || !Number.isInteger(Number(options[key])) || Number(options[key]) < 0))
    throw Error('Expected a non-negative integer for ' + key);
}
const center = options.center.split(',').map(Number);
const start = Number(options.start), duration = Number(options.seconds), radius = Number(options.radius);
if (center.length !== 2 || ![...center,start,duration,radius].every(Number.isFinite) || !(duration > 0 && radius > 0))
  throw Error('Provide --center longitude,latitude and positive --radius and --seconds.');
const scene = JSON.parse(await readFile(options.scene));
const sidecar = ref => readFile(join(dirname(options.scene), ref.file)).then(JSON.parse);
const simulation = createTrafficState(await sidecar(scene.trafficNetwork), scene.roadTraffic, scene.clock.date);
if (scene.liveTransit) simulation.attachService(await sidecar(scene.liveTransit), scene.liveTransit.models);
if (!simulation.covered(center)) throw Error('The requested center is outside this lane network.');
const seen = new Set(), longStops = new Set();
let anchors = new Map(), longest = 0, serviceSamples = 0, total = 0, laneChanges = 0;
for (let t = start; t <= start + duration; t += 2) {
  const current = new Map();
  for (const car of simulation.carsForView(center, radius, t, Infinity)) {
    const [x,z] = simulation.net.project(car.xy);
    const prev = anchors.get(car.id);
    seen.add(car.id);
    total++;
    if (simulation.net.lanes.get(car.lane).highway === 'service') serviceSamples++;
    if (prev && prev.lane !== car.lane) laneChanges++;
    let anchor = prev;
    if (!prev || Math.hypot(x-prev.x,z-prev.z) >= 2) anchor = {x,z,t};
    current.set(car.id, {...anchor, lane:car.lane});
    const wait = t-anchor.t;
    longest = Math.max(longest, wait);
    if (wait >= 180) longStops.add(car.id);
  }
  anchors = current;
}
console.log(JSON.stringify({scene:options.scene, center, radius, start, duration, network:scene.trafficNetwork.sha256,
  scheduledTransit:Boolean(scene.liveTransit), distinctCars:seen.size, poses:total, serviceRoadPoses:serviceSamples,
  observedLaneTransitions:laneChanges, carsStationary180s:longStops.size, longestObservedStopSeconds:longest}, null, 2));

if (options.maxLongStops != null && longStops.size > Number(options.maxLongStops))
  throw Error('Long stops exceed the configured limit of ' + options.maxLongStops);
if (options.minTransitions != null && laneChanges < Number(options.minTransitions))
  throw Error('Observed lane transitions fall below ' + options.minTransitions);
