// SPDX-License-Identifier: GPL-3.0-or-later
import {fileURLToPath} from 'node:url';
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('signal-greens');
// For each signal controller of the lane network and each approach whose lanes are primary or secondary roads, the
// share of time its lamp is green over --minutes from each --at time. Fails when an arterial approach is below
// --min (default 0.25) at a busy hour. The controllers are synthetic where the scene supplies no plan.
//   [--minutes 20] [--min 0.25] [--src game/src] [--out result.json]
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseArgs} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {scene: host.scene, at: '08:00,03:00', minutes: '20', min: '0.25',
  src: fileURLToPath(new URL('../src', import.meta.url)), busy: '08:00'});
required(opts, 'scene');

const {buildNetwork} = await import(resolve(opts.src, 'traffic-network.js'));
const dir = opts.scene.replace(/\/$/, '');
const scene = JSON.parse(readFileSync(dir + '/scene.json', 'utf8'));
const raw = JSON.parse(readFileSync(dir + '/' + scene.trafficNetwork.file, 'utf8'));
const net = buildNetwork(raw, scene.roadTraffic, scene.clock.date);
const seconds = text => { const [h, m] = text.split(':').map(Number); return h * 3600 + m * 60; };
const arterial = lane => /^(primary|secondary)/.test(lane.highway ?? '');
const controllers = [...new Set([...net.lanes.values()].map(lane => lane.signal).filter(Boolean))];
const result = {scene: dir, src: opts.src, controllers: controllers.length, minimum: +opts.min, times: {}};
let failed = false;
for (const at of String(opts.at).split(',')) {
  const from = seconds(at), shares = [];
  for (const controller of controllers) for (const approach of controller.approaches) {
    const lane = approach.lanes[0];
    if (!approach.lanes.some(arterial)) continue;
    let green = 0, longest = 0, run = 0;
    for (let t = from; t < from + +opts.minutes * 60; t += .5) {
      if (net.lamp(lane, t) === 'green') { green++; run = 0; } else { run += .5; longest = Math.max(longest, run); }
    }
    shares.push({controller: controller.id, approach: approach.id, highway: lane.highway,
      green: +(green / (+opts.minutes * 120)).toFixed(3), longestWithoutGreen: longest});
  }
  shares.sort((a, b) => a.green - b.green);
  const values = shares.map(s => s.green);
  const below = shares.filter(s => s.green < +opts.min);
  result.times[at] = {approaches: shares.length, min: values[0], median: values[values.length >> 1], max: values.at(-1),
    below: below.length, lowest: shares.slice(0, 8)};
  if (at === opts.busy && below.length) failed = true;
  console.log(`${at}: ${shares.length} arterial approaches, green share min ${values[0]}, median ${values[values.length >> 1]}, ` +
    `max ${values.at(-1)}; ${below.length} below ${opts.min}; longest without green ${Math.max(...shares.map(s => s.longestWithoutGreen))} s`);
}
if (opts.out) { mkdirSync(opts.out.replace(/\/[^/]*$/, ''), {recursive: true}); writeFileSync(opts.out, JSON.stringify(result, null, 1)); }
if (failed) process.exit(1);
