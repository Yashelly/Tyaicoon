// SPDX-License-Identifier: GPL-3.0-or-later
import {fileURLToPath} from 'node:url';
// How the traffic worker's step time and retained memory grow. One scene, several
// times of day: cars and trips in the lane network vary, the network does not. Retained heap after a full GC at
// each stage: network only, with the timetable part, after the first sample, after --seconds of steps.
// GAME_SRC=<another game/src> compares a tree. usage: node --expose-gc game/scripts/check-worker-scale.mjs <scene dir> [seconds=120] [times=03:05,14:05,08:05]
import {readFileSync} from 'node:fs';
const src = process.env.GAME_SRC ?? fileURLToPath(new URL('../src', import.meta.url));
const [dir, secondsArg = '120', timesArg = '03:05,14:05,08:05'] = process.argv.slice(2);
const {createTrafficState} = await import(src + '/traffic-sim.js');
const {networkService} = await import(src + '/traffic-transit-occupancy.js');
const MB = 1048576, heap = () => { gc(); gc(); return process.memoryUsage().heapUsed / MB; };
const scene = JSON.parse(readFileSync(dir + '/scene.json', 'utf8'));
const rawText = readFileSync(dir + '/' + scene.trafficNetwork.file, 'utf8');
const serviceText = readFileSync(dir + '/' + scene.liveTransit.file, 'utf8');
const setbacks = scene.transitSetbacks ? {lanes: JSON.parse(readFileSync(dir + '/' + scene.transitSetbacks.file, 'utf8')).lanes} : null;
const base = heap();
const raw = JSON.parse(rawText);
const lanesKm = raw.lanes.reduce((a, l) => a + l.lengthM, 0) / 1000;
const sim = createTrafficState(raw, scene.roadTraffic, scene.clock.date);
const afterNetwork = heap();
const service = JSON.parse(serviceText);
const part = networkService(service, sim.net);
const tripsAll = service.trips.length, tripsPart = part.trips.length;
sim.attachService(part, scene.liveTransit.models, setbacks);
const afterService = heap();
const d = sim.drivers;
const out = {lanes: sim.net.lanes.size, laneKm: +lanesKm.toFixed(1), signals: new Set([...sim.net.lanes.values()].map(l => l.signal).filter(Boolean)).size,
  timetableTrips: tripsAll, networkTrips: tripsPart, heapMb: {network: +(afterNetwork - base).toFixed(1), timetablePart: +(afterService - afterNetwork).toFixed(1)}, times: []};
const names = new Map(), nm = id => { let n = names.get(id); if (n === undefined) names.set(id, n = names.size + 1); return n; };
for (const hhmm of timesArg.split(',')) {
  const [h, m] = hhmm.split(':').map(Number), t0 = h * 3600 + m * 60;
  let started = performance.now();
  d.seekTo(t0);
  const seekMs = performance.now() - started;
  for (let t = t0 + .5; t <= t0 + 30; t += .5) d.stepToward(t, Infinity);
  const times = [];
  let cars = 0, transit = 0, k = 0;
  for (let t = t0 + 30.5; t <= t0 + 30 + +secondsArg; t += .5) {
    started = performance.now();
    d.stepToward(t, Infinity);
    const p = d.pack(nm);
    times.push(performance.now() - started);
    cars += p.carsLength / 11; transit += [...d.transitStates().values()].filter(s => s.footprints.length).length; k++;
  }
  times.sort((a, b) => a - b);
  out.times.push({at: hhmm, cars: Math.round(cars / k), transitInNetwork: Math.round(transit / k), seekMs: Math.round(seekMs),
    stepMs: {median: +times[times.length >> 1].toFixed(1), p95: +times[Math.floor(times.length * .95)].toFixed(1)},
    retainedHeapMb: +(heap() - base).toFixed(1)});
}
console.log(JSON.stringify(out, null, 1));
