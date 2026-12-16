import test from 'node:test';
import assert from 'node:assert/strict';
import {createTrafficFrames} from '../src/traffic-frames.js';
import {CAR_FIELDS, TRANSIT_FIELDS} from '../src/traffic-drivers.js';

const lane = {id: 'l', length: 100, parts: [{x: 0, z: 0, dx: 1, dz: 0, length: 100, at: 0}], offsetM: 0};
const net = {lanes: new Map([['l', lane]])};
// A snapshot in a buffer with slack, as the worker's pool hands them out.
function snapshot(time, cars, generation = 1) {
  const buffer = new Float64Array(cars.length * CAR_FIELDS + 2 * CAR_FIELDS);
  cars.forEach(([n, x], i) => buffer.set([n, x, 0, 1, 0, 10, 0, 0, x, 4.5, 1.8], i * CAR_FIELDS));
  return {time, generation, cars: buffer, transit: new Float64Array(TRANSIT_FIELDS), carsLength: cars.length * CAR_FIELDS,
    transitLength: 0, names: cars.map(([n]) => [n, 'car' + n])};
}
function positions(order) {
  const frames = createTrafficFrames(net);
  frames.receive(snapshot(10, order(1)));
  frames.receive(snapshot(10.5, order(1.5)));
  frames.advance(10.25);
  return Object.fromEntries(frames.carsAt(10.25).map(c => [c.id, c.x]));
}

test('cars are interpolated by merging ascending snapshots, as with a lookup map', () => {
  // Ascending numbers (merge), with a car gone (2) and a new one (5) in the later snapshot.
  const merged = positions(t => t === 1 ? [[1, 10], [2, 20], [3, 30]] : [[1, 15], [3, 35], [5, 50]]);
  // The same cars out of order (lookup map).
  const mapped = positions(t => t === 1 ? [[3, 30], [1, 10], [2, 20]] : [[5, 50], [3, 35], [1, 15]]);
  assert.deepEqual(merged, {car1: 12.5, car3: 32.5, car5: 50});
  assert.deepEqual(mapped, merged);
});

test('snapshots that are no longer kept go back to the worker', () => {
  const returned = [];
  const frames = createTrafficFrames(net, {recycle: buffers => returned.push(...buffers)});
  for (let i = 0; i < 4; i++) { frames.receive(snapshot(10 + i / 2, [[1, i]])); frames.advance(10 + i / 2); }
  assert.ok(returned.length >= 4, 'the trimmed snapshots return their car and transit buffers');
  const before = returned.length;
  frames.seek(100);
  assert.ok(returned.length > before, 'a seek returns every kept snapshot');
  frames.receive(snapshot(50, [[1, 0]]));  // older than the seek: dropped and returned at once
  assert.ok(returned.length > before + 2);
});

test('a moving camera refill replaces the future endpoint without jumping to it',()=>{
  const frames=createTrafficFrames(net);
  frames.receive(snapshot(10,[[1,10]]));
  frames.receive(snapshot(10.5,[[1,15]]));
  frames.receive(snapshot(11,[[1,20]]));
  frames.advance(10.25);
  assert.equal(frames.carsAt(10.25)[0].x,12.5);
  frames.receive({...snapshot(11,[[1,20],[2,50]],2),refill:true},true);
  frames.advance(10.3);
  assert.equal(frames.displayTime(10.3),10.3);
  assert.ok(Math.abs(frames.carsAt(10.3)[0].x-13)<1e-6);
  frames.advance(10.75);
  assert.deepEqual(frames.carsAt(10.75).map(c=>c.x),[17.5,50]);
  // A paused camera must see the new neighbourhood without another clock tick.
  frames.receive({...snapshot(11,[[3,5]],3),refill:true},false);
  assert.deepEqual(frames.carsAt(10.75).map(c=>c.x),[5]);
  // A real generation change must still invalidate the old timeline.
  frames.receive(snapshot(11,[[4,60]],4),true);
  assert.deepEqual(frames.carsAt(10.75).map(c=>c.x),[60]);
});
