// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {flightNetwork} from '../src/flight-frame.js';
import {journeyPath} from '../src/journey-path.js';
import {flightAirframe} from '../src/flight-speeds.js';

const rad = Math.PI / 180;
const near = (a, b, tolerance = .001) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
const heading = (a, degrees) => near(Math.atan2(Math.sin(a - degrees * rad), Math.cos(a - degrees * rad)), 0);
const bounds = [-3200, -3150, 5650, 3950];
const edgeDistance = ({x, z}) => Math.min(Math.abs(x - bounds[0]), Math.abs(x - bounds[2]),
  Math.abs(z - bounds[1]), Math.abs(z - bounds[3]));
const model = flightAirframe('A320');
const mainAxle = (model.mainGear - .5) * model.length;

function airfield() {
  const ends = [
    {designator: '09', threshold: [0, 10], elevation_m: 25, heading_deg: 90},
    {designator: '27', threshold: [2400, 10], elevation_m: 27, heading_deg: 270}
  ];
  return {runways: [{ends, length_m: 2400, width_m: 45}]};
}

test('departure rolls along the runway before climbing to the map edge on the onward bearing', () => {
  const path = journeyPath(airfield(), 'departure', 145, {bounds});
  const t = path.timeline, start = path.sample(0), roll = path.sample(t['takeoff-roll']);
  const rotate = path.sample(t.rotation), lift = path.sample(t.climb), end = path.sample(path.duration);
  assert.equal(path.runway, '09');
  assert.equal(start.phase, 'lineup');
  assert.ok(start.x < roll.x && roll.x < rotate.x && rotate.x < lift.x && lift.x < 2400);
  assert.ok(roll.speed < rotate.speed);
  near(start.y, start.ground);
  near(roll.z, 10);
  near(rotate.z, 10);
  assert.ok(lift.pitch > 0);
  assert.ok(lift.gear > end.gear);
  assert.ok(end.y > lift.y + 100);
  heading(end.heading, 145);
  near(edgeDistance(end), 0, 1);
});

test('arrival approaches from the other airport, lowers gear, flares and slows on the runway', () => {
  const path = journeyPath(airfield(), 'arrival', 145, {bounds});
  const t = path.timeline, approach = path.sample(0), final = path.sample(t.final + .01);
  const flare = path.sample(t.flare + .2), touch = path.sample(t.rollout), stop = path.sample(path.duration);
  assert.equal(path.runway, '27');
  assert.equal(approach.phase, 'inbound');
  heading(approach.heading, 325);
  near(edgeDistance(approach), 0, 1);
  heading(final.heading, 270);
  assert.equal(final.gear, 1);
  assert.ok(approach.gear < final.gear);
  assert.ok(approach.y > final.y && final.y > flare.y);
  assert.ok(touch.pitch > flare.pitch);
  assert.ok(stop.speed < touch.speed / 4);
  assert.ok(touch.x > stop.x && stop.x > 0);
  near(stop.z, 10);
  near(stop.y, stop.ground);
});

test('right-angle and reciprocal journeys sample continuously in either direction', () => {
  const field = airfield();
  // Only 09 has the usable distance, so a reciprocal course needs a full turn.
  field.runways[0].ends[1].displaced_m = 700;
  for (const bearing of [0, 90, 180, 270]) {
    for (const direction of ['departure', 'arrival']) {
      const path = journeyPath(field, direction, bearing, {bounds});
      assert.equal(path.runway, '09');
      const edge = path.sample(direction === 'departure' ? path.duration : 0);
      heading(edge.heading, direction === 'arrival' ? bearing + 180 : bearing);
      assert.deepEqual(path.sample(-1), path.sample(0));
      assert.deepEqual(path.sample(path.duration + 1), path.sample(path.duration));
      for (let t = .001; t < path.duration; t += .001) {
        const a = path.sample(t), b = path.sample(t - .001);
        assert.ok(Math.abs(a.bank) <= 19 * rad);
        assert.ok(a.y - mainAxle * Math.sin(a.pitch) >= a.ground - .001);
        assert.ok(a.x >= bounds[0] - 1 && a.x <= bounds[2] + 1);
        assert.ok(a.z >= bounds[1] - 1 && a.z <= bounds[3] + 1);
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 10);
        assert.ok(Math.abs(Math.atan2(Math.sin(a.heading - b.heading), Math.cos(a.heading - b.heading))) < .03);
      }
    }
  }
});

test('mapped line-up starts on the hold and joins the runway centerline', () => {
  const {block} = JSON.parse(readFileSync(new URL('../../tests/fixtures/airfield-network-vectors.json', import.meta.url)));
  const network = flightNetwork(block, block.airfields[0].id);
  const path = journeyPath(network, 'departure', 270);
  const end = network.runways[0].ends.find(row => row.designator === '27');
  const hold = network.holdFor(network.runways[0].id, end.designator);
  const out = {};
  assert.equal(path.sample(0, out), out);
  near(out.x, network.nodes[hold.node][0]);
  near(out.z, network.nodes[hold.node][1]);
  heading(path.sample(path.timeline['takeoff-roll']).heading, 270);
});

test('requires a valid A320 runway end and bearing', () => {
  const field = airfield();
  field.runways[0].width_m = 29;
  assert.throws(() => journeyPath(field, 'departure', 0), /usable runway/);
  assert.throws(() => journeyPath(airfield(), 'arrival', NaN), /bearing/);
});
