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
  frames.seek();
  assert.ok(returned.length > before, 'a seek returns every kept snapshot');
  frames.receive(snapshot(50, [[1, 0]]));  // sent before the seek: dropped and returned at once
  assert.ok(returned.length > before + 2);
});

test('a backward seek rejects late snapshots but keeps their one-time vehicle names', () => {
  const returned = [];
  const frames = createTrafficFrames(net, {recycle: buffers => returned.push(...buffers)});
  frames.seek();
  const late = {...snapshot(101, [[7, 80]]), seekId: frames.seekId};
  frames.seek();
  const revision = frames.revision;
  frames.receive(late);
  assert.equal(frames.ready, false);
  assert.equal(frames.revision, revision);
  assert.equal(frames.displayTime(10), null);
  assert.deepEqual(returned, [late.cars.buffer, late.transit.buffer]);
  frames.receive({...snapshot(10, [[7, 5]]), seekId: frames.seekId, names: []});
  assert.equal(frames.carsAt(10)[0].id, 'car7');
  frames.receive({...snapshot(102, [[7, 90]]), seekId: late.seekId});
  assert.equal(frames.time, 10);
  assert.equal(frames.carsAt(10)[0].x, 5);
});

test('coalesced seeks republish the previous leading tick under the new request', async () => {
  const {createTrafficState} = await import('../src/traffic-sim.js');
  const raw = {bbox: [25, 54, 26, 55], movements: [], turnRestrictions: [], crossings: [], controls: [],
    lanes: [{id: 'l', way: 1, from: 1, to: 2, coordinates: [[25, 54], [25.001, 54]], speedKph: 50, highway: 'primary'}]};
  const profile = {weekly: Array.from({length: 7}, () => Array(24).fill(0))}, date = '2026-12-04';
  const previousSelf = globalThis.self, packets = [];
  globalThis.self = {postMessage: packet => packets.push(packet)};
  try {
    await import('../src/traffic-worker.js?seek-test');
    const worker = {postMessage: data => globalThis.self.onmessage({data})};
    const sim = createTrafficState(raw, profile, date, worker);
    worker.postMessage({type: 'init', raw, profile, date});
    sim.request(40, 0);
    await new Promise(resolve => setTimeout(resolve, 0));
    const old = packets.splice(0);
    assert.equal(old.at(-1).time, 41);
    sim.request(100, 0);
    sim.request(41, 0);
    for (const data of old) worker.onmessage({data});
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(sim.frames.ready, false);
    assert.equal(packets[0].time, 41);
    for (const data of packets) worker.onmessage({data});
    assert.equal(sim.frames.displayTime(41), 41);
  } finally {
    globalThis.self = previousSelf;
  }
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
