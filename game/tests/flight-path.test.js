// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlightPath, flightSpeedStatus} from '../src/flight-path.js';

const rad = Math.PI / 180;
const near = (a, b, tol = 1e-5) => assert.ok(Math.abs(a-b) < tol, `${a} vs ${b}`);
const angle = (a, b) => Math.abs(Math.atan2(Math.sin(a-b), Math.cos(a-b)));
function fixture(reverse = false) {
  const ends = [
    {designator: '09', threshold: [100, 200], heading_deg: 90, elevation_m: 120},
    {designator: '27', threshold: [2700, 200], heading_deg: 270, elevation_m: 126}
  ];
  const runway = {length_m: 2600, width_m: 45, ends};
  const field = {nodes: reverse ? [[700, 160], [2640, 160]] : [[2100, 240], [160, 240]]};
  return {runway, end: ends[reverse ? 1 : 0], field, exit: {node: 0}, hold: {node: 1}};
}
function path(direction, reverse = false, bearing = null, type = 'A320') {
  const {field, ...records} = fixture(reverse);
  return createFlightPath({direction, time: 43200, type, otherBearing: bearing, ...records}, field);
}
function sample(p, t) {
  const out = {};
  assert.equal(p.sample(t, out), out);
  return out;
}
function distance(a, b) {
  return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
}

test('arrival touches down at the scheduled time and exits on the specified node', () => {
  for (const reverse of [false, true]) {
    const p = path('arrival', reverse, 30);
    const f = fixture(reverse);
    const touchdown = sample(p, 43200);
    near(touchdown.y, f.end.elevation_m + (reverse ? -1 : 1)*6*300/2600);
    near(touchdown.speed, 68);
    assert.equal(touchdown.gear, true);
    assert.equal(touchdown.landing, true);
    const end = sample(p, p.end);
    near(end.x, f.field.nodes[0][0]);
    near(end.z, f.field.nodes[0][1]);
    near(end.speed, 5);
    assert.equal(end.strobe, false);
    assert.deepEqual(sample(p, p.end+999), end);
    assert.deepEqual(sample(p, p.start-999), sample(p, p.start));
  }
});

test('departure starts at the hold and starts its takeoff roll at the scheduled time', () => {
  for (const reverse of [false, true]) {
    const p = path('departure', reverse, 240);
    const f = fixture(reverse), start = sample(p, p.start), roll = sample(p, 43200);
    near(start.x, f.field.nodes[1][0]);
    near(start.z, f.field.nodes[1][1]);
    near(start.speed, 4.5);
    near(roll.speed, 4.5);
    assert.ok(['lineup', 'takeoff-roll'].includes(roll.phase));
    assert.equal(sample(p, 43201).phase, 'takeoff-roll');
    const end = sample(p, p.end);
    assert.equal(end.phase, 'turn');
    assert.equal(end.gear, false);
    assert.equal(end.beacon, true);
    assert.equal(end.nav, true);
  }
});

test('3 degree final, speed estimates and type-dependent rotation', () => {
  const p = path('arrival');
  let last, first;
  for (let t = 43200-200; t < 43200; t += .1) {
    const s = sample(p, t);
    if (s.phase === 'final') {
      first ??= s;
      last = s;
    }
  }
  assert.ok(first && last);
  near((first.y-last.y)/(last.x-first.x), Math.tan(3*rad), 1e-7);
  assert.ok(first.y > 500);
  assert.equal(flightSpeedStatus, 'Estimated');
  const small = path('arrival', false, null, 'C172');
  assert.ok(sample(small, 43200).speed < sample(p, 43200).speed);
});

test('dense random-access sampling is finite and continuous in position, heading and speed', () => {
  for (const direction of ['arrival', 'departure']) {
    for (const reverse of [false, true]) {
      for (const bearing of [null, 0, 90, 180, 270]) {
        const p = path(direction, reverse, bearing);
        const dt = .025;
        let prev = sample(p, p.start);
        for (let t = p.start+dt; t <= p.end; t += dt) {
          const curr = sample(p, t);
          for (const key of ['x','y','z','heading','pitch','bank','speed']) assert.ok(Number.isFinite(curr[key]), key);
          assert.ok(distance(prev, curr) < 4, `${direction} position ${distance(prev,curr)} at ${t}`);
          assert.ok(angle(prev.heading, curr.heading) < .15, `${direction} heading at ${t}`);
          assert.ok(Math.abs(prev.speed-curr.speed) < .5, `${direction} speed at ${t}`);
          assert.ok(Math.abs(curr.bank) <= 25*rad);
          prev = curr;
        }
        const t = (p.start+p.end)/2;
        const expected = sample(p, t);
        sample(p, p.end);
        assert.deepEqual(sample(p, t), expected);
      }
    }
  }
});
