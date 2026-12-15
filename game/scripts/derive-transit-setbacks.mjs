// Transit hold setbacks of a scene as derived data (docs/evidence/ux-mobile/REPORT.md section 17). A setback is how far
// before its mapped stop line a car waits so that a bus or tram turning across its lane fits; it is a pure function
// of the lane network, the timetable's shapes and the vehicle models, and the game used to compute it for every
// junction lane in the traffic worker's first sample (several GB of short-lived allocation on phones). This script
// runs the same calculation (transit-stop-clearance.js) on the timetable part the worker receives and prints a JSON
// document for harness/transit_setbacks.py to store next to the scene.
// Usage: node game/scripts/derive-transit-setbacks.mjs <scene directory | spec.json> [--check]
//   A spec (written by the harness before scene.json exists) names {directory, trafficNetwork, liveTransit,
//   roadTraffic, date}: the two scene references, the road traffic profile and the clock date.
//   --check also computes the setbacks from the whole timetable (as Survey captures do) and fails if they differ.
import {readFileSync} from 'node:fs';
import {createTrafficState} from '../src/traffic-sim.js';
import {networkService} from '../src/traffic-transit-occupancy.js';
import {SETBACK_VERSION, setbackLanes} from '../src/transit-stop-clearance.js';

const [arg, flag] = process.argv.slice(2);
if (!arg) throw new Error('scene directory or spec required');
let dir = arg, scene;
if (arg.endsWith('.json')) {
  const spec = JSON.parse(readFileSync(arg, 'utf8'));
  dir = spec.directory;
  scene = {trafficNetwork: spec.trafficNetwork, liveTransit: spec.liveTransit, roadTraffic: spec.roadTraffic, clock: {date: spec.date}};
} else scene = JSON.parse(readFileSync(dir + '/scene.json', 'utf8'));
if (!scene.trafficNetwork || !scene.liveTransit) throw new Error('the scene has no lane network or timetable');
const raw = JSON.parse(readFileSync(dir + '/' + scene.trafficNetwork.file, 'utf8'));
const service = JSON.parse(readFileSync(dir + '/' + scene.liveTransit.file, 'utf8'));
function setbacks(fromWhole) {
  const sim = createTrafficState(raw, scene.roadTraffic, scene.clock.date);
  // The worker receives the part of the timetable for the lane network (traffic-sim.js attachService).
  sim.attachService(fromWhole ? service : networkService(service, sim.net), scene.liveTransit.models, null);
  const lanes = [];
  for (const lane of setbackLanes(sim.net)) {
    const metres = sim.leaders.holdSetback(lane);
    // Full precision: a setback rounded to 1 mm already changed which car wins a junction (bit-identical runs).
    if (metres > 0) lanes.push([lane.id, metres]);
  }
  return {lanes, asked: setbackLanes(sim.net).length};
}
const started = performance.now();
const part = setbacks(false);
if (flag === '--check') {
  const whole = setbacks(true);
  if (JSON.stringify(whole.lanes) !== JSON.stringify(part.lanes)) {
    console.error('setbacks differ between the network part and the whole timetable');
    process.exit(1);
  }
}
process.stdout.write(JSON.stringify({
  version: 1, algorithm: SETBACK_VERSION,
  status: 'Derived from the lane network, the timetable shapes and the transit vehicle models; no observation.',
  method: 'game/src/transit-stop-clearance.js staticTransitSetback on the timetable part of the lane network',
  inputs: {trafficNetwork: scene.trafficNetwork.sha256, liveTransit: scene.liveTransit.sha256},
  lanesAsked: part.asked, lanes: part.lanes,
}));
console.error(`${part.lanes.length} of ${part.asked} junction lanes with a setback, ${((performance.now() - started) / 1000).toFixed(1)} s`);
