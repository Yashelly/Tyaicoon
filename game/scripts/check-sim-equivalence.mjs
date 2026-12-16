// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('sim-equivalence');
// Equivalence check: the same sample sequence against two copies of game/src must give identical outputs.
// Covers the lane simulation (cars, transit poses, walkers) as the worker and ?shots=1 run it, seeks back within the
// checkpoints, fast playback, a second area, display bodies (fleet yard), and the main thread's coupled service
// index (active trips and trip states, including after plans of ended trips are dropped and planned again).
// Run once per checkout and compare the hashes for each stage.
import {readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from './lib/browser.mjs';
const opts = parseArgs(process.argv.slice(2), {game: 'game', scene: host.scene});
required(opts, 'scene');

const gameDir = resolve(opts.game), scenePath = resolve(opts.scene);
const {createTrafficState} = await import(join(gameDir, 'src/traffic-sim.js'));
const {serviceIndex, transitStateWithTraffic} = await import(join(gameDir, 'src/transit-service.js'));
const scene = JSON.parse(await readFile(scenePath));
const sidecar = ref => readFile(join(dirname(scenePath), ref.file)).then(JSON.parse);
const stages = {};
let hash = createHash('sha1'), stage = null, count = 0;
const begin = name => { stage = name; hash = createHash('sha1'); count = 0; };
const end = () => { stages[stage] = hash.digest('hex').slice(0, 16) + ' n=' + count; console.log(stage, stages[stage]); };
const clean = v => JSON.stringify(v, (k, x) => typeof x === 'function' ? 'fn' : k === 'shape' && Array.isArray(x) ? 'shape:' + x.length : k === 'trip' && Array.isArray(x) ? 'trip:' + x[0] : x && typeof x === 'object' && x.parts && x.next ? 'lane:' + x.id : x instanceof Map ? [...x].sort((a, b) => String(a[0]).localeCompare(String(b[0]))) : x);
const put = v => { hash.update(clean(v)); count++; };
const home = [scene.experience.home.lon, scene.experience.home.lat];
const t0 = 50700;
// LIMITS='{...}': a device profile's traffic bounds (device-profile.js trafficLimits), to compare one bound alone.
const limits = JSON.parse(process.env.LIMITS ?? '{}');
const sim = createTrafficState(await sidecar(scene.trafficNetwork), scene.roadTraffic, scene.clock.date, null, null, {limits});
const service = await sidecar(scene.liveTransit);
sim.attachService(service, scene.liveTransit.models);
const sample = (center, t, fast = false) => {
  put(sim.carsForView(center, 300, t, 256, fast));
  put(sim.transitFrame);
};
begin('A home 60 s');
for (let t = t0; t <= t0 + 60; t += 0.25) sample(home, t);
put(sim.walkers(home, 300, t0 + 60, true));
end();
begin('B seek back');
for (let t = t0 + 35; t <= t0 + 45; t += 0.5) sample(home, t);
end();
begin('C fast playback');
sample(home, t0 + 100, true); sample(home, t0 + 130, true);
end();
const west = required(opts, 'second').split(',').map(Number);
begin('D west');
for (let t = t0 + 135; t <= t0 + 145; t += 0.5) sample(west, t);
end();
begin('E display bodies');
const [x, z] = sim.net.project(home);
sim.setDisplayBodies([[{x: x + 20, z, dx: 1, dz: 0, length: 12, width: 2.55, id: 'yard-1', speed: 0}]]);
for (let t = t0 + 150; t <= t0 + 156; t += 0.5) sample(home, t);
end();
begin('F main service index');
const index = serviceIndex(service, sim, scene.liveTransit.models);
for (const t of [t0, t0 + 30, t0 + 600, t0 + 30, t0 - 1800]) {
  const active = index.active(t);
  put(active.map(trip => trip[0]));
  for (const trip of active.slice(0, 60)) put(transitStateWithTraffic(index, trip, t, null));
}
end();
// G: what the worker receives since the change (the timetable part for the lane network) must give the same
// samples as the whole timetable (stage A). Skipped for sources without networkService.
const occupancy = await import(join(gameDir, 'src/traffic-transit-occupancy.js'));
begin('G worker timetable part = A');
const simG = createTrafficState(await sidecar(scene.trafficNetwork), scene.roadTraffic, scene.clock.date, null, null, {limits});
simG.attachService(occupancy.networkService ? occupancy.networkService(service, simG.net) : service, scene.liveTransit.models);
for (let t = t0; t <= t0 + 60; t += 0.25) { put(simG.carsForView(home, 300, t, 256, false)); put(simG.transitFrame); }
put(simG.walkers(home, 300, t0 + 60, true));
end();
console.log(JSON.stringify(stages));
