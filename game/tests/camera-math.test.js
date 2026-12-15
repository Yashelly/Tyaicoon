import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approach, azimuthFromHeading, classifyWheel, groundHit, headingFromAzimuth, offsetFrom, planeHit, planFlight,
  rubberBand, shortestAngle, sphericalOf, tiltForDistance, zoomFactor,
} from '../src/camera-math.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} (eps ${eps})`);
const deg = rad => rad * 180 / Math.PI;

test('offsetFrom and sphericalOf round-trip', () => {
  for (const [distance, azimuth, polar] of [[10, 0.3, 0.5], [250, -2.1, 1.2], [6, 3, 0.1], [12000, -0.7, 1.5], [1, 1.57, 1.0]]) {
    const back = sphericalOf(offsetFrom(distance, azimuth, polar));
    close(back.distance, distance, 1e-6);
    close(back.azimuth, azimuth);
    close(back.polar, polar);
  }
});

test('azimuth 0 is an offset along +z; zero offset is safe', () => {
  const o = offsetFrom(100, 0, Math.PI / 2);
  close(o.x, 0); close(o.y, 0); close(o.z, 100);
  assert.deepEqual(sphericalOf({x: 0, y: 0, z: 0}), {distance: 0, azimuth: 0, polar: 0});
});

test('heading and azimuth convert both ways', () => {
  assert.equal(azimuthFromHeading(0) + 0, 0);
  close(azimuthFromHeading(90), -Math.PI / 2);
  for (const heading of [0, 15, 90, 180, 270, 359]) close(headingFromAzimuth(azimuthFromHeading(heading)), heading, 1e-9);
  close(headingFromAzimuth(0), 0);
});

test('tiltForDistance is non-increasing with zoom', () => {
  for (const strategic of [12000, 5000]) {
    let last = Infinity;
    for (let i = 0; i <= 200; i++) {
      const d = Math.exp(Math.log(50000) * i / 200);
      const tilt = tiltForDistance(d, strategic);
      assert.ok(tilt <= last + 1e-12, `tilt rose at ${d}`);
      last = tilt;
    }
  }
});

test('tiltForDistance anchors', () => {
  for (const d of [1, 3, 5.9]) {
    const t = deg(tiltForDistance(d));
    assert.ok(t >= 74 && t <= 80, `${d} m -> ${t}`);
  }
  for (const d of [40, 100, 300]) {
    const t = deg(tiltForDistance(d));
    assert.ok(t > 55 && t < 70, `${d} m -> ${t}`);
  }
  assert.equal(tiltForDistance(12000), 0);
  assert.equal(tiltForDistance(50000), 0);
  assert.equal(tiltForDistance(5000, 5000), 0);
  assert.equal(tiltForDistance(9000, 5000), 0);
});

test('classifyWheel', () => {
  assert.equal(classifyWheel({deltaY: 3, ctrlKey: true}), 'pinch');
  assert.equal(classifyWheel({deltaY: 3, ctrlKey: true}, 'move'), 'pinch');
  assert.equal(classifyWheel({deltaY: 3, deltaMode: 1}), 'wheel');
  assert.equal(classifyWheel({deltaX: 5, deltaY: 100}), 'scroll');
  assert.equal(classifyWheel({deltaY: 100}), 'wheel');
  assert.equal(classifyWheel({deltaY: -120}), 'wheel');
  assert.equal(classifyWheel({deltaY: 4.000244140625 * 3}), 'wheel');
  assert.equal(classifyWheel({deltaY: 3.7}), 'scroll');
  assert.equal(classifyWheel({deltaY: 3.7}, 'zoom'), 'wheel');
  assert.equal(classifyWheel({deltaY: 100}, 'move'), 'scroll');
  assert.equal(classifyWheel({deltaY: 0}, 'auto', 'wheel'), 'wheel');
  assert.equal(classifyWheel({deltaY: 0}), 'scroll');
});

test('zoomFactor', () => {
  for (const kind of ['wheel', 'pinch']) {
    assert.ok(zoomFactor(-50, kind) < 1);
    assert.ok(zoomFactor(50, kind) > 1);
    close(zoomFactor(37, kind) * zoomFactor(-37, kind), 1);
    assert.equal(zoomFactor(1e6, kind), zoomFactor(600, kind));
    assert.equal(zoomFactor(-1e6, kind), zoomFactor(-600, kind));
  }
  assert.ok(zoomFactor(10, 'pinch') > zoomFactor(10, 'wheel'));
});

test('approach', () => {
  assert.equal(approach(0), 0);
  close(approach(0.2, 0.2), 0.95);
  close(approach(0.5, 0.5), 0.95);
  assert.equal(approach(0.016, 0), 1);
  assert.equal(approach(0.016, -1), 1);
  assert.ok(approach(0.1) < approach(0.2));
});

test('shortestAngle wraps into (-pi, pi]', () => {
  close(shortestAngle(0, 3 * Math.PI / 2), -Math.PI / 2);
  close(shortestAngle(0, -3 * Math.PI / 2), Math.PI / 2);
  close(shortestAngle(3, -3), 2 * Math.PI - 6);
  close(shortestAngle(1, 1 + 10 * Math.PI), 0);
  for (let a = -20; a <= 20; a += 0.37) {
    const d = shortestAngle(0.4, a);
    assert.ok(d > -Math.PI - 1e-12 && d <= Math.PI + 1e-12);
  }
});

const pose = (x, z, distance, azimuth = 0, polar = 1) => ({target: {x, y: 0, z}, distance, azimuth, polar});

test('planFlight endpoints and duration', () => {
  const a = pose(0, 0, 300, 0.2, 1.0), b = pose(4000, -1500, 80, 2.5, 0.7);
  b.target.y = 12;
  const flight = planFlight(a, b);
  const start = flight.at(0), end = flight.at(1);
  close(start.target.x, 0); close(start.target.z, 0); close(start.distance, 300); close(start.azimuth, 0.2); close(start.polar, 1.0);
  close(end.target.x, 4000); close(end.target.y, 12); close(end.target.z, -1500);
  close(end.distance, 80); close(end.azimuth, 2.5); close(end.polar, 0.7);
  assert.ok(flight.duration >= 0.6 && flight.duration <= 1.5);
  const tiny = planFlight(pose(0, 0, 100), pose(0, 0, 100));
  close(tiny.duration, 0.6);
  assert.ok(planFlight(pose(0, 0, 5), pose(1e6, 0, 5000)).duration <= 1.5);
});

test('planFlight: long hops rise, short hops do not', () => {
  const long = planFlight(pose(0, 0, 300), pose(10000, 0, 300));
  const peak = Math.max(...Array.from({length: 101}, (_, i) => long.at(i / 100).distance));
  assert.ok(peak > 300 * 5, `peak ${peak}`);
  assert.ok(long.at(0.5).distance > 300);
  const short = planFlight(pose(0, 0, 300), pose(50, 0, 300));
  for (let i = 0; i <= 100; i++) assert.ok(short.at(i / 100).distance <= 300 * 1.01);
});

test('rubberBand', () => {
  for (const v of [-5, 0, 3, 10]) assert.equal(rubberBand(v, -5, 10, 100), v);
  let last = 10;
  for (let over = 1; over <= 1e6; over *= 3) {
    const v = rubberBand(10 + over, -5, 10, 100);
    assert.ok(v > last && v < 110, `over ${over} -> ${v}`);
    last = v;
  }
  last = -5;
  for (let over = 1; over <= 1e6; over *= 3) {
    const v = rubberBand(-5 - over, -5, 10, 100);
    assert.ok(v < last && v > -105);
    last = v;
  }
});

test('groundHit on flat ground is the exact plane intersection', () => {
  const origin = {x: 10, y: 100, z: -20};
  const s = Math.SQRT1_2;
  const hit = groundHit(origin, {x: s, y: -s, z: 0}, () => 0);
  close(hit.x, 110, 1e-6); close(hit.y, 0, 1e-6); close(hit.z, -20, 1e-6);
  assert.equal(hit.clamped, false);
  close(hit.distance, 100 / s, 1e-6);
  const raised = groundHit(origin, {x: 0, y: -1, z: 0}, () => 30);
  close(raised.y, 30); close(raised.distance, 70);
});

test('groundHit converges on a slope', () => {
  const height = x => 0.05 * x;
  const s = Math.SQRT1_2;
  const hit = groundHit({x: 0, y: 100, z: 0}, {x: s, y: -s, z: 0}, height);
  assert.ok(Math.abs(hit.y - height(hit.x)) < 0.05, `off by ${hit.y - height(hit.x)}`);
  close(hit.z, 0);
});

test('groundHit with rays that never reach the ground', () => {
  const up = {x: 0.6, y: 0.8, z: 0};
  const above = groundHit({x: 0, y: 10, z: 0}, up, () => 0, {maxDistance: 500});
  assert.equal(above.clamped, true);
  close(above.distance, 500);
  close(above.x, 300);
  close(above.y, 0);
  assert.equal(groundHit({x: 0, y: -5, z: 0}, up, () => 0), null);
});

test('planeHit', () => {
  const hit = planeHit({x: 0, y: 10, z: 0}, {x: 0, y: -0.5, z: 0.5}, 2);
  close(hit.distance, 16); close(hit.z, 8); close(hit.y, 2);
  assert.equal(planeHit({x: 0, y: 10, z: 0}, {x: 1, y: 0, z: 0}, 2), null);
  assert.equal(planeHit({x: 0, y: 10, z: 0}, {x: 0, y: 1, z: 0}, 2), null);
});
