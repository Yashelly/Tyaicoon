// SPDX-License-Identifier: GPL-3.0-or-later
import {fileURLToPath} from 'node:url';
// seconds the cars that entered and left the lane simulation, the cars present, the share of cars stood >= 60 s, the
// buses held >= 60 s, bus<->bus rings, and buses held only by a crossing-priority reservation.
// Diagnostics, never shipping options: NO_ATTACH=1 runs without scheduled transit, NO_TRIPS=1 attaches it with no trips.
// LIMITS='{"cars":1500,...}' applies device-profile traffic limits (trafficLimits in device-profile.js).
// usage: node game/scripts/check-traffic-onset.mjs <scene dir> <from s> <minutes> [game src]
import {readFileSync} from 'node:fs';
const [dir, fromS, minutes, srcArg] = process.argv.slice(2);
const src = srcArg ?? fileURLToPath(new URL('../src', import.meta.url));
const {createTrafficState} = await import(src + '/traffic-sim.js');
const {explainTransit} = await import(src + '/traffic-transit-motion.js');
const {CAR_FIELDS} = await import(src + '/traffic-drivers.js');
const scene = JSON.parse(readFileSync(dir + '/scene.json', 'utf8'));
const sim = createTrafficState(JSON.parse(readFileSync(dir + '/' + scene.trafficNetwork.file, 'utf8')), scene.roadTraffic, scene.clock.date, null, null, {limits: JSON.parse(process.env.LIMITS ?? '{}')});
const service = JSON.parse(readFileSync(dir + '/' + scene.liveTransit.file, 'utf8')); if (process.env.NO_TRIPS) service.trips = [];
if (!process.env.NO_ATTACH) sim.attachService(service, scene.liveTransit.models,
  scene.transitSetbacks ? {lanes: JSON.parse(readFileSync(dir + '/' + scene.transitSetbacks.file, 'utf8')).lanes} : null);
const d = sim.drivers, from = +fromS, to = from + 60 * +minutes, since = new Map(), still = new Map();
const names = new Map(), nm = id => { let n = names.get(id); if (n === undefined) names.set(id, n = names.size + 1); return n; };
d.seekTo(from);
const rows = []; let prevIds = new Set(), entered = 0, left = 0;
for (let t = from + .5; t <= to; t += .5) {
  const sample = (t - from) % 60 === 0, why = sample ? new Map() : null;
  explainTransit(why);
  d.stepToward(t, Infinity);
  for (const [id, s] of d.transitStates()) { if (s.override?.holding && s.footprints.length) since.set(id, since.get(id) ?? t); else since.delete(id); }
  const p = d.pack(nm);
  { const ids = new Set(); for (let k = 0; k < p.carsLength; k += CAR_FIELDS) ids.add(p.cars[k]); for (const i of ids) if (!prevIds.has(i)) entered++; for (const i of prevIds) if (!ids.has(i)) left++; prevIds = ids; }
  for (let k = 0; k < p.carsLength; k += CAR_FIELDS) still.set(p.cars[k], p.cars[k + 5] < .5 ? (still.get(p.cars[k]) ?? 0) + .5 : 0);
  if (!sample) continue;
  const held = [...since].filter(([, s]) => t - s >= 60).map(([id]) => id), heldSet = new Set(held);
  const next = id => (why.get(id)?.blockers ?? []).map(b => b.id).find(b => heldSet.has(b) && b !== id);
  const ringKeys = new Set();
  for (const id of held) { const seen = [id]; let x = id; while (next(x) && !seen.includes(next(x)) && seen.length < 80) { x = next(x); seen.push(x); }
    if (next(x) && seen.includes(next(x))) ringKeys.add(seen.slice(seen.indexOf(next(x))).sort().join()); }
  const priorityOnly = held.filter(id => { const e = why.get(id); return e && !(e.blockers ?? []).length && e.priority < 1 && e.physical >= 1; }).length;
  let cars = 0, stood = 0; for (let k = 0; k < p.carsLength; k += CAR_FIELDS) { cars++; if ((still.get(p.cars[k]) ?? 0) >= 60) stood++; }
  let onLanes = 0, late10 = 0; for (const [, s] of d.transitStates()) if (s.footprints.length) { onLanes++; if ((s.override?.elapsedDelay ?? 0) > 600) late10++; }
  rows.push({min: (t - from) / 60, enteredPerMin: entered, leftPerMin: left, busesOnLanes: onLanes, held60: held.length, late10, rings: ringKeys.size, priorityOnly, carStood60: +(stood / cars).toFixed(3), cars});
  console.log(JSON.stringify(rows.at(-1))); entered = 0; left = 0;
}
