// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceIndex} from '../src/transit-service.js';
import {createTransitFollow} from '../src/transit-follow.js';
import {packFollowPair, unpackFollowPair} from '../src/transit-follow-snapshot.js';

function timetable() {
  const a = [25.2, 54.7], b = [25.21, 54.7];
  return serviceIndex({
    version: 1, date: '2026-01-01', stops: {a: ['Pier', ...a], b: ['Park', ...b]},
    shapes: {east: [[...a, 0], [...b, 640]], west: [[...b, 0], [...a, 640]]},
    patterns: [{shape: 'east', stops: ['a', 'b'], matches: [[0, 0], [640, 0]]},
      {shape: 'west', stops: ['b', 'a'], matches: [[0, 0], [640, 0]]}],
    trips: [['in', '1', 'bus', 'Park', 0, [0, 0, 100, 100], 'block'],
      ['out', '1', 'bus', 'Pier', 1, [150, 150, 250, 250], 'block']],
  }, null);
}

const tick = (t, entry) => ({t, shown: new Map([[entry.trip[0], entry]])});
const send = (pair, worker, view) => unpackFollowPair(structuredClone(packFollowPair(pair, worker)), view);

test('moving trips resolve to the display timetable without sending its geometry or trip arrays', () => {
  const worker = timetable(), view = timetable();
  const follow = createTransitFollow(worker, {warmUp: false});
  const pair = {a: follow.tick(50), b: follow.tick(51)};
  // If a packet includes either original array, structuredClone will fail.
  worker.byId.get('in').debug = () => {};
  worker.data.shapes.east.debug = () => {};
  const received = send(pair, worker, view);
  for (const key of ['a', 'b']) {
    const source = pair[key].shown.get('in'), entry = received[key].shown.get('in');
    assert.equal(received[key].t, pair[key].t);
    assert.equal(entry.trip, view.byId.get('in'));
    assert.equal(entry.shape, view.data.shapes.east);
    for (const field of ['kind', 'metre', 'length', 'lateral', 'floor', 'floorBudget']) {
      assert.equal(entry[field], source[field]);
    }
  }
});

test('a terminal loop keeps one path across the pair and drops reservation internals', () => {
  const worker = timetable(), view = timetable();
  const loop = [[25.21, 54.7, 0], [25.211, 54.701, 125], [25.21, 54.7, 250]];
  const drive = {trip: worker.byId.get('in'), kind: 'drive', shape: loop, loop, access: [40, 210],
    metre: 60, length: 18, lateral: -1, layover: {to: worker.byId.get('out')},
    reservation: {loop, metre: 175, lateral: -1, route: {pathFor() {}}}};
  const result = send({a: tick(110, drive), b: tick(111, {...drive, metre: 65})}, worker, view);
  const a = result.a.shown.get('in'), b = result.b.shown.get('in');
  assert.equal(a.shape, b.shape);
  assert.equal(a.loop, a.shape);
  assert.notEqual(a.shape, loop);
  assert.deepEqual(a.shape, loop);
  assert.deepEqual(a.access, [40, 210]);
  assert.deepEqual(a.reservation, {loop: true, metre: 175, lateral: -1});
  assert.equal(b.layover.to, view.byId.get('out'));
  const other = send({a: tick(110, drive), b: tick(111, {...drive, shape: loop.slice()})}, worker, view);
  assert.notEqual(other.a.shown.get('in').shape, other.b.shown.get('in').shape);
});

test('a late transfer keeps the incoming trip and pose while the next run owns the vehicle', () => {
  const worker = timetable(), view = timetable();
  const incoming = {trip: worker.byId.get('in'), kind: 'drive', entering: true, metre: 594,
    shape: worker.data.shapes.east, length: 18, heldFor: 'out', xyAt() {}};
  const xy = [25.2095, 54.7, 0, .15];
  const outgoing = {trip: worker.byId.get('out'), kind: 'move', shape: worker.data.shapes.west,
    metre: 10, length: 18, blend: xy, transfer: {incoming, cursor: 610, xy}};
  const result = send({a: tick(150, incoming), b: tick(151, outgoing)}, worker, view);
  assert.equal(result.a.shown.get('in').entering, true);
  assert.equal(result.a.shown.get('in').heldFor, 'out');
  const b = result.b.shown.get('out');
  assert.equal(b.transfer.incoming.trip, view.byId.get('in'));
  assert.equal(b.transfer.incoming.shape, view.data.shapes.east);
  assert.equal(b.transfer.cursor, 610);
  assert.deepEqual(b.transfer.xy, xy);
  assert.equal(b.blend, b.transfer.xy);
});
