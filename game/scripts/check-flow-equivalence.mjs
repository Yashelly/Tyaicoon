// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('flow-equivalence');
// Equivalence of the estimated flow (road-flow.js) between two copies of game/src: a 12 x 12 grid of mapped roads
// (four classes, one-way streets, signals), a bus moving along one street, the camera circling, 400 ticks with
// queue history at peak, at night and in the evening. Every tick's cars must be identical; the time per tick of each
// Usage: node game/scripts/check-flow-equivalence.mjs --base <other game dir> [--game game]
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {parseArgs} from './lib/browser.mjs';
const opts = parseArgs(process.argv.slice(2), {game: 'game'});
if (!opts.base) throw new Error('--base is required');
const now = await import(join(resolve(opts.game), 'src/road-flow.js'));
const old = await import(join(resolve(opts.base), 'src/road-flow.js'));
const traffic = JSON.parse(readFileSync(required(opts, 'traffic'), 'utf8'));
const fleet = JSON.parse(readFileSync(required(opts, 'fleet'), 'utf8'));
const weekly = Array.from({length: 7}, (_, i) => Array.from({length: 24}, (_, h) => h < 5 ? .05 : i < 5 ? .9 : .45));
const profile = {...traffic, weekly, models: fleet.models.filter(m => traffic.mix[m.id] != null)};
const features = [];
const kinds = ['primary', 'secondary', 'tertiary', 'residential'];
let n = 0;
for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
  const x = i * 220, z = j * 220, kind = kinds[(i + j) % 4], oneway = (i * 7 + j) % 5 === 0;
  for (const [a, b] of [[[x, z], [x + 220, z]], [[x, z], [x, z + 220]]])
    features.push({id: 'w' + n++, geometry: {type: 'LineString', coordinates: [a, [(a[0] + b[0]) / 2 + 3, (a[1] + b[1]) / 2], b]},
      properties: {kind: 'road', highway: kind, lanes: kind === 'primary' ? 4 : kind === 'residential' ? 1 : 2,
        motorDirections: oneway ? [true, false] : [true, true], width: 10}});
  if ((i + j) % 3 === 0) features.push({id: 's' + n++, geometry: {type: 'Point', coordinates: [x, z]}, properties: {kind: 'signal'}});
}
const project = p => p;
for (const [label, start] of [['peak', 8 * 3600], ['night', 2 * 3600], ['evening', 17.5 * 3600]]) {
  const A = old.trafficLanes(features, project, profile.behaviour?.ambientDemand), B = now.trafficLanes(features, project, profile.behaviour?.ambientDemand);
  const clockA = old.trafficClock(profile, '2026-12-07'), clockB = now.trafficClock(profile, '2026-12-07');
  const hA = {}, hB = {};
  let cars = 0, ticks = 0, msA = 0, msB = 0;
  for (let k = 0; k < 400; k++) {
    const t = start + k * .4, ex = 1200 + 600 * Math.sin(k / 60), ez = 1300 + 500 * Math.cos(k / 80);
    const bodies = [{id: 'bus', x: 660 + (k * 3) % 1500, z: 660, dx: 1, dz: 0, length: 12, width: 2.55, speed: 6, ahead: 0}];
    const t0 = performance.now();
    const a = old.localTraffic(A, clockA(t), ex, ez, 1400, Infinity, {profile, history: hA, bodies});
    const t1 = performance.now();
    const b = now.localTraffic(B, clockB(t), ex, ez, 1400, Infinity, {profile, history: hB, bodies});
    msA += t1 - t0; msB += performance.now() - t1;
    const sa = JSON.stringify(a), sb = JSON.stringify(b);
    if (sa !== sb) { console.log(label, 'DIFFERENT at tick', k, a.length, b.length); process.exit(1); }
    cars += a.length; ticks++;
  }
  console.log(label, 'identical over', ticks, 'ticks,', Math.round(cars / ticks), 'cars a tick; ms a tick: base', (msA / ticks).toFixed(2), 'game', (msB / ticks).toFixed(2));
}
for (const id of ['w1/0/1:5', 'osm-way-1-road-0/2/0:-3', 'x']) if (now.trafficBody(profile, id) !== old.trafficBody(profile, id)) { console.log('body differs', id); process.exit(1); }
console.log('trafficBody identical');
