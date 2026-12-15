import test from 'node:test';
import assert from 'node:assert/strict';
import {approachConflict,bodyOverlap,clearAdvance,collisionIndex,junctionBodies,junctionBlocked,privateBody,sweptBusIndex} from '../src/traffic-collisions.js';
import {createTransitMotion} from '../src/traffic-transit-motion.js';

const straight = (id, x, z, dx = 1, dz = 0) => ({id, offsetM: 0, length: 64, parts: [{x, z, dx, dz, length: 64, at: 0}]});
const box = (x, z, dx = 1, dz = 0, length = 12, width = 2.55, id = 'bus') => ({id, part: 0, x, z, dx, dz, length, width});

// (a) knotSlide. A crawling car beside a bus that converges on it by `angle` (radians), with a real gap of `gap`
// metres to the bus's flank at the start.
function touching(angle, gap) {
  const car = {id: 'driver', lane: straight('east', -20, 0), m: 20, length: 4.6, width: 1.8, wait: 10, speed: 0, crawling: true};
  const start = privateBody(car, car.m, 0);
  const at = z => ({...box(start.x + 4, z, Math.cos(angle), -Math.sin(angle))});
  // Place the bus so that its padded overlap at clearance 2 mm equals 2 mm - gap.
  let lo = 0, hi = 4;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (bodyOverlap(start, at(mid), .002) > .002 - gap) lo = mid; else hi = mid; }
  const bus = at(hi);
  assert.equal(bodyOverlap(start, bus, 0), 0);
  assert.ok(bodyOverlap(start, bus, .001) === 0 && bodyOverlap(start, bus, .002) > 0);
  return {car, bus, index: sweptBusIndex([bus], [bus])};
}

test('knotSlide: a car exactly touching a bus flank slides forward without real overlap', () => {
  const today = touching(.0024, .00101), slide = touching(.0024, .00101);
  const held = clearAdvance(today.car, 3, .5, today.index, collisionIndex());
  const moved = clearAdvance(slide.car, 3, .5, slide.index, collisionIndex(), true);
  assert.ok(held < .01, 'today the 1 mm creep padding holds it');
  assert.ok(moved > .24, 'with the slide it crawls its full quarter metre');
  assert.equal(bodyOverlap(privateBody(slide.car, slide.car.m + moved, .5), slide.bus, 0), 0);
});

test('knotSlide: a slide that would cut the corner into the bus stays held', () => {
  const {car, bus, index} = touching(.5, .00101);
  const moved = clearAdvance(car, 3, .5, index, collisionIndex(), true);
  assert.ok(moved < .01);
  assert.equal(bodyOverlap(privateBody(car, car.m + moved, .5), bus, 0), 0);
});

test('knotSlide: the slide never applies to forecast bodies or outside crawl mode', () => {
  const crawl = touching(.0024, .00101);
  const forecast = sweptBusIndex([], [], [crawl.bus]);
  const notCrawling = {...crawl.car, crawling: false, wait: 0};
  assert.ok(clearAdvance(notCrawling, 3, .5, crawl.index, collisionIndex(), true) < 3);
  assert.equal(clearAdvance({...crawl.car}, 3, .5, forecast, collisionIndex(), true),
    clearAdvance({...crawl.car}, 3, .5, forecast, collisionIndex(), false));
});

// (b) knotUnyield, collision helpers: the ignore set removes only the named bus.
function crossing() {
  const approach = {...straight('road', -64, 0), way: 1}, exit = {...straight('down', 0, 0, 0, 1), way: 2};
  const car = {id: 'private', lane: approach, next: {lane: exit, turn: 'right'}, m: 61, length: 4.6, width: 1.8};
  const old = box(12, 6, -1, 0), next = box(5, 6, -1, 0);
  return {car, pending: sweptBusIndex([old], [old], [next])};
}

test('knotUnyield: a car does not yield to the bus whose step it blocked, and still yields to any other bus', () => {
  const {car, pending} = crossing();
  assert.equal(junctionBlocked(car, 0, pending), true);
  assert.equal(junctionBlocked(car, 0, pending, new Set(['bus'])), false);
  assert.equal(junctionBlocked(car, 0, pending, new Set(['another bus'])), true);
  const other = crossing(), both = sweptBusIndex([box(12, 6, -1, 0), box(12, 6, -1, 0, 12, 2.55, 'second')],
    [box(12, 6, -1, 0), box(12, 6, -1, 0, 12, 2.55, 'second')], [box(5, 6, -1, 0), box(5, 6, -1, 0, 12, 2.55, 'second')]);
  assert.equal(junctionBlocked(other.car, 0, both, new Set(['bus'])), true, 'in the way of bus A, still yields to bus B');
});

test('knotUnyield: an approaching car ignores only the named bus intent', () => {
  const entry = {...straight('entry', -12, 0), length: 12}, link = straight('link', 0, 0);
  const car = {id: 'driver', lane: entry, m: 3, next: {lane: link, turn: 'through'}, length: 4.6, width: 1.8};
  const move = c => ({...c, lane: link, m: 0, next: null, connector: {old: entry, turn: 'through'}});
  const intents = collisionIndex();
  intents.add(box(8, 0, 0, 1));
  assert.ok(approachConflict(car, 0, move, 25, intents, new Map()) > 10);
  assert.ok(Number.isFinite(approachConflict(car, 0, move, 25, intents, new Map(), true, new Set(['someone else']))));
  assert.equal(approachConflict(car, 0, move, 25, intents, new Map(), true, new Set(['bus'])), Infinity);
});

// (b) knotUnyield, transit side: the blocked vehicle names the cars its proposed step overlaps, for one step.
function busTowards(limits) {
  const body = m => ({id: 'bus', part: 0, x: m, z: 0, dx: 1, dz: 0, length: 12, width: 2.55, speed: 5});
  const rows = time => [{id: 'bus', busId: 'bus', lane: null, footprints: [body(time * 5)], speed: 5,
    pose: {meter: time * 5, xy: [time * 5, 0, 0], speed: 5}}];
  rows.forTrip = (_id, time) => rows(time);
  return createTransitMotion(rows, {limits});
}

test('knotUnyield: a bus blocked by a car in its way names that car, not a car beside it, and the mark lapses', () => {
  const motion = busTowards({knotUnyield: true}), cars = collisionIndex();
  cars.add(box(8.4, 0, 1, 0, 4.6, 1.8, 'in the way'));
  cars.add(box(2, 4, 1, 0, 4.6, 1.8, 'beside'));
  motion.seed(0);
  motion.advance(.5, cars);
  assert.deepEqual([...motion.blockingCars().get('bus') ?? []], ['in the way']);
  motion.advance(1, collisionIndex());
  assert.equal(motion.blockingCars().size, 0);
  const off = busTowards({});
  off.seed(0);
  off.advance(.5, cars);
  assert.equal(off.blockingCars().size, 0, 'flag off records nothing');
});

test('knotCorrections switches both on; flags off leave junction helpers unchanged', () => {
  const motion = busTowards({knotCorrections: true}), cars = collisionIndex();
  cars.add(box(8.4, 0, 1, 0, 4.6, 1.8, 'in the way'));
  motion.seed(0);
  motion.advance(.5, cars);
  assert.equal(motion.blockingCars().get('bus')?.has('in the way'), true);
  const {car, pending} = crossing();
  assert.equal(junctionBlocked(car, 0, pending, null), junctionBlocked(car, 0, pending));
  assert.ok([...junctionBodies(car, 0)].length > 0);
});
