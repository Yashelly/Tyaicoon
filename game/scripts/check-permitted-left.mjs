// SPDX-License-Identifier: GPL-3.0-or-later
// Before opposing approaches share a signal stage, a left-turner must yield to oncoming through traffic on its own.
// A single signalised junction with both approaches on a flashing signal: the lamps are dark for the drivers, so the
// priority rules decide as on a shared green, and the stop lines keep the mapped junction setback of a controlled
// approach. Every car from the north turns left across a stream of through cars from the south. Runs --seconds of simulation and reports:
//  - overlaps: two car bodies overlapping at any tick (must be 0);
//  - the gap a left-turner accepts: time until the nearest moving oncoming car reaches the stop line when the
//    turner leaves its lane, and whether an oncoming car was inside the junction;
//  - left turns per hour and through cars per hour (a turner must not be starved, nor block the junction for good);
//  - hard braking of oncoming cars near the junction (below -4 m/s² while a turner crosses).
// Usage: node game/scripts/check-permitted-left.mjs [--seconds 900] [--level 0.75] [--out result.json]
import {mkdirSync, writeFileSync} from 'node:fs';
import {createTrafficState} from '../src/traffic-sim.js';
import {CAR_FIELDS} from '../src/traffic-drivers.js';
import {bodyOverlap} from '../src/traffic-collisions.js';
import {parseArgs} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {seconds: '900', level: '0.75'});
const xy = (x, z) => [x / 111320, -z / 111132];
const lane = (id, way, from, to, start, end) => ({id, way, from, to, coordinates: [xy(...start), xy(...end)], speedKph: 50,
  order: 0, direction: 'forward', highway: 'primary', offsetM: 1.6});
// z grows to the south. North arm: from z = -200 to the junction at 0, heading south; its left is east.
const raw = {version: 1, bbox: [-.004, -.004, .004, .004], crossings: [], turnRestrictions: [], platforms: [],
  controls: [{id: 'reg', kind: 'signal', lanes: ['northIn', 'southIn'], xy: xy(0, 0)}],
  signalPlans: {'2': {mode: 'flashing'}}, lanes: [
    lane('northIn', 1, 1, 2, [0, -200], [0, 0]), lane('southIn', 2, 3, 2, [0, 200], [0, 0]),
    lane('eastOut', 3, 2, 4, [0, 0], [200, 0]), lane('northOut', 4, 2, 5, [0, 0], [0, -200])],
  movements: [{from: 'northIn', to: 'eastOut', turn: 'left'}, {from: 'southIn', to: 'northOut', turn: 'through'}]};
const level = +opts.level;
const sim = createTrafficState(raw, {weekly: Array.from({length: 7}, () => Array(24).fill(level))}, '2026-12-04');
const lanes = [...sim.net.lanes.values()], index = Object.fromEntries(lanes.map((l, i) => [l.id, i]));
const names = new Map(), nameOf = id => { let n = names.get(id); if (n === undefined) names.set(id, n = names.size + 1); return n; };
const drivers = sim.drivers, start = 8 * 3600, end = start + +opts.seconds;
drivers.seekTo(start);
let overlaps = 0, turns = 0, through = 0, hardBrakes = 0;
const accepted = [], previous = new Map();
const oncomingLength = sim.net.lanes.get('southIn').length;
for (let t = start + .5; t <= end; t += .5) {
  drivers.stepToward(t, Infinity);
  const p = drivers.pack(nameOf), cars = [];
  for (let k = 0; k < p.carsLength; k += CAR_FIELDS)
    cars.push({n: p.cars[k], x: p.cars[k + 1], z: p.cars[k + 2], dx: p.cars[k + 3], dz: p.cars[k + 4], speed: p.cars[k + 5],
      lane: p.cars[k + 7], m: p.cars[k + 8], length: p.cars[k + 9], width: p.cars[k + 10]});
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++)
    if (bodyOverlap(cars[i], cars[j], 0) > .05) overlaps++;
  const crossing = cars.some(c => c.lane === index.eastOut && c.m < 20);
  for (const c of cars) {
    const before = previous.get(c.n);
    if (before?.lane === index.northIn && c.lane === index.eastOut) {
      turns++;
      // The nearest oncoming car still before its stop line and moving, and any oncoming car in the junction.
      let gap = Infinity;
      for (const o of cars) if (o.lane === index.southIn && o.speed > .5) gap = Math.min(gap, (oncomingLength - o.m) / o.speed);
      const inJunction = cars.some(o => o.lane === index.northOut && o.m < 12);
      accepted.push({t: t - start, gap: Number.isFinite(gap) ? +gap.toFixed(2) : null, inJunction});
    }
    if (before?.lane === index.southIn && c.lane === index.northOut) through++;
    if (crossing && c.lane === index.southIn && oncomingLength - c.m < 40 && before && (c.speed - before.speed) / .5 < -4) hardBrakes++;
  }
  previous.clear();
  for (const c of cars) previous.set(c.n, c);
}
const hours = +opts.seconds / 3600, gaps = accepted.map(a => a.gap).filter(g => g !== null).sort((a, b) => a - b);
const result = {level, seconds: +opts.seconds, overlaps, leftTurnsPerHour: Math.round(turns / hours), throughPerHour: Math.round(through / hours),
  acceptedGapSeconds: gaps.length ? {min: gaps[0], p10: gaps[Math.floor(gaps.length * .1)], median: gaps[gaps.length >> 1]} : null,
  turnsWithoutOncomingCar: accepted.filter(a => a.gap === null).length, turnsWithOncomingInJunction: accepted.filter(a => a.inJunction).length,
  turnsAcceptingUnder2s: gaps.filter(g => g < 2).length, oncomingHardBrakes: hardBrakes};
if (opts.out) { mkdirSync(opts.out.replace(/\/[^/]*$/, ''), {recursive: true}); writeFileSync(opts.out, JSON.stringify(result, null, 1)); }
console.log(JSON.stringify(result));
if (overlaps || !turns) process.exit(1);
