// SPDX-License-Identifier: GPL-3.0-or-later
import {checkProfile} from './lib/check-profile.mjs';
const {host, required} = checkProfile('plan-lateness');
// How late a trip's plan ends against its timetable, for every trip of the day. A device
// profile plans a trip after its scheduled end only within `trafficLateWindowMin`; this check fails when the latest
// plan comes within half of that window, so a new timetable or network cannot silently drop a late trip.
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createTrafficState} from '../src/traffic-sim.js';
import {serviceIndex} from '../src/transit-service.js';
import {PROFILES} from '../src/device-profile.js';
import {parseArgs} from './lib/browser.mjs';
const opts = parseArgs(process.argv.slice(2), {scene: host.scene, profile: 'low'});
required(opts, 'scene');

const dir = resolve(opts.scene), scene = JSON.parse(readFileSync(join(dir, 'scene.json'), 'utf8'));
const sim = createTrafficState(JSON.parse(readFileSync(join(dir, scene.trafficNetwork.file), 'utf8')), scene.roadTraffic, scene.clock.date, {postMessage() {}});
const service = JSON.parse(readFileSync(join(dir, scene.liveTransit.file), 'utf8'));
const index = serviceIndex(service, sim, scene.liveTransit.models);
const late = service.trips.map(trip => index.plan(trip).times.at(-1) - trip[5].at(-1)).sort((a, b) => a - b);
const windowSeconds = (PROFILES[opts.profile].trafficLateWindowMin ?? Infinity) * 60;
const q = f => Math.round(late[Math.floor(f * (late.length - 1))]);
const result = {trips: late.length, lateSeconds: {median: q(.5), p99: q(.99), max: q(1)}, profileLateWindowSeconds: windowSeconds,
  pass: late.at(-1) < windowSeconds / 2};
console.log(JSON.stringify(result));
if (!result.pass) process.exitCode = 1;
