import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {serviceIndex, pointAlong} from '../src/transit-service.js';
import {createTransitFollow, followIndex, liveShiftedIndex} from '../src/transit-follow.js';
import {followStream, serveFollowPairs} from '../src/transit-follow-stream.js';

// A fictional line: a straight street east for 3 km with three stops, and the way back. Buses run every 40 s, some
// of them slower to start, so that later ones catch up and follow; one block runs out and back with a layover.
const LAT = 54.7, LON0 = 25.2, M_LON = 111320 * Math.cos(LAT * Math.PI / 180);
const line = (from, to) => Array.from({length: 31}, (_, i) => [LON0 + (from + (to - from) * i / 30) / M_LON, LAT, Math.abs(to - from) * i / 30]);
const stop = metre => ['stop', LON0 + metre / M_LON, LAT];
function timetable() {
  const trips = [];
  for (let i = 0; i < 24; i++) {
    const start = 36000 + i * 40, hold = i % 3 === 0 ? 25 : 8;
    trips.push([`out-${i}`, '1', 'bus', 'East', 0, [start, start + hold, start + 150, start + 150 + hold, start + 300, start + 300 + hold]]);
  }
  for (let i = 0; i < 12; i++) {
    const start = 36000 + 600 + i * 70;
    trips.push([`back-${i}`, '1', 'bus', 'West', 1, [start, start + 10, start + 150, start + 160, start + 300, start + 310], `block-${i}`]);
  }
  // The outward trips of the first twelve buses continue as the way back of the same vehicle.
  for (let i = 0; i < 12; i++) trips[i].push(`block-${i}`);
  return {version: 1, date: '2026-01-01', trips,
    stops: {A: stop(0), B: stop(1500), C: stop(3000), D: stop(3000), E: stop(1500), F: stop(0)},
    shapes: {east: line(0, 3000), west: line(3000, 0)},
    patterns: [{shape: 'east', stops: ['A', 'B', 'C'], matches: [[0, 0], [1500, 0], [3000, 0]]},
      {shape: 'west', stops: ['D', 'E', 'F'], matches: [[0, 0], [1500, 0], [3000, 0]]}]};
}
const create = options => createTransitFollow(serviceIndex(timetable(), null, []), {warmUp: false, ...options});

test('roster reuse preserves caller isolation, interpolation and clock seeks', () => {
  const first = create({catchUpMs: 0}), control = create({catchUpMs: 0});
  for (const t of [36700.1, 36700.6, 36701, 36810, 36700.3]) {
    const roster = first.active(t);
    assert.ok(roster.length);
    roster.length = 0;
    assert.deepEqual(snapshot(first, t), snapshot(control, t));
    assert.deepEqual(snapshot(first, t + .1), snapshot(control, t + .1));
  }
});

test('distance queries keep timetable, dwell, end and live-delay boundaries', () => {
  const data = timetable(), index = serviceIndex(data, null), trip = data.trips[0];
  const delays = new Map([[trip[0], 13]]);
  const shifted = liveShiftedIndex(index, delays);
  for (const time of [35999.9, 36000, 36024.9, 36025, 36090, 36150, 36299, 36324.99, 36325]) {
    const expected = index.state(trip, time)?.meter;
    assert.equal(index.state(trip, time, 'meter')?.meter, expected);
    assert.equal(shifted.state(trip, time + 13, 'meter')?.meter, expected);
  }
  const plan = index.plan(trip);
  plan.road = {xyAt() { assert.fail('a distance query should not sample lane geometry'); }};
  assert.ok(index.state(trip, 36090, 'meter').meter > 0);
});

test('offset normals cross repeated distances and endpoints on the correct segment', () => {
  const straight = line(0, 3000);
  const repeated = straight.slice();
  repeated.splice(1, 0, straight[0]);
  repeated.splice(12, 0, straight[11]);
  for (const metre of [-10, 0, .1, 1097, 1100, 1103, 2999, 3000, 3100]) {
    for (const offset of [-2, 0, 2]) {
      if (metre < 0) {
        assert.deepEqual(pointAlong(straight, metre, offset), pointAlong(straight, 0, offset));
      } else {
        assert.deepEqual(pointAlong(repeated, metre, offset), pointAlong(straight, metre, offset));
      }
    }
  }
});

// Everything the game reads of the follower at `time`: the roster and each trip's shown state.
function snapshot(follow, time) {
  return follow.active(time).map(trip => {
    const {xy, meter, offset, speed, stopped, layover} = follow.state(trip, time) ?? {};
    return [trip[0], xy, meter, offset, speed, stopped, layover];
  });
}
// Slices of a thousandth of a millisecond: every unit of work ends a slice.
const sliced = () => create({catchUpMs: .001});
function catchUp(follow, time) { let calls = 0; while (!follow.ready(time)) calls++; return calls; }

test('streamed lane pairs preserve the roster, interpolation and layovers through seeks', async () => {
  const options = {laneSequences: {pathFor: () => null}, warmUp: false, replay: 3, fastReplay: 3};
  const local = create({...options, catchUpMs: 0, sliceMs: 0});
  const view = serviceIndex(timetable(), null), worker = serviceIndex(timetable(), null);
  const {port1, port2} = new MessageChannel();
  const stop = serveFollowPairs(port2, createTransitFollow(worker, {...options, sliceMs: 0}), worker);
  const stream = followStream(port1, view, () => 1);
  const display = createTransitFollow(view, {...options, stream});
  const signal = AbortSignal.timeout(10000);
  const receive = () => once(port1, 'message', {signal});
  const between = follow => view.data.trips.filter(trip => follow.betweenTrips(trip)).map(trip => trip[0]);
  async function compare(time) {
    while (!display.ready(time)) await receive();
    assert.deepEqual(snapshot(display, time), snapshot(local, time));
    assert.deepEqual(between(display), between(local));
  }
  try {
    await compare(36700.1);
    assert.ok(between(display).length);
    while (stream.stats.received < 2) await receive();
    await compare(36700.85);
    assert.equal(display.ready(36701.2), true, 'the next second was prepared in advance');
    for (const time of [36701.2, 36810.4, 36700.3]) await compare(time);
    assert.equal(display.stats.ticks, 0);
    assert.equal(stream.stats.fallback, null);
    stream.close('worker failure');
    catchUp(display, 36810.4);
    assert.deepEqual(snapshot(display, 36810.4), snapshot(local, 36810.4));
    assert.ok(display.stats.ticks > 0);
  } finally {
    stream.close();
    stop();
  }
});

test('a partially prepared lane tick keeps the old roster visible through every slice and seek', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => ++now);
  const options = {laneSequences: {pathFor: () => null}, replay: 2, fastReplay: 2};
  const once = create({...options, sliceMs: 0, catchUpMs: 0});
  const slices = create({...options, sliceMs: 1, catchUpMs: 1});
  const time = 36700.4, expected = snapshot(once,time);
  assert.ok(catchUp(slices,time) > 1);
  const ticks = slices.stats.ticks;
  let frames = 0;
  while (slices.stats.ticks === ticks) {
    assert.deepEqual(snapshot(slices,time),expected);
    assert.ok(++frames < 1000, 'the pending tick must finish');
  }
  assert.ok(frames > expected.length);
  assert.equal(slices.stats.ticks,ticks+1);
  // Consume the prepared tick, force the next one to finish in the middle
  // of a slice and finally seek back while another preparation is pending.
  for (const at of [time+1,time+2,time-50,time-49.5]) {
    assert.deepEqual(snapshot(slices,at),snapshot(once,at));
  }
});

test('catching up in slices gives the state of the one-shot replay, and so do the seconds after it', () => {
  const time = 36000 + 700.4;
  const once = create({catchUpMs: 0}), slices = sliced();
  const calls = catchUp(slices, time);
  assert.ok(calls > 20, `the replay should take many slices, took ${calls + 1}`);
  assert.ok(slices.stats.catchUpSlices > 20);
  const reference = snapshot(once, time);
  assert.ok(reference.length >= 8, 'the fixture should have vehicles on the street');
  assert.ok(reference.some(row => row[6]), 'and one in a layover');
  assert.deepEqual(snapshot(slices, time), reference);
  for (let t = time + .25; t < time + 12; t += .25) assert.deepEqual(snapshot(slices, t), snapshot(once, t));
  assert.equal(slices.stats.resets, 1);
  assert.equal(once.stats.resets, 1);
});

test('the first roster does not synchronously simulate the seconds spent seeking', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => ++now);
  const options = {replay: 3, sliceMs: 0};
  const once = create({...options, catchUpMs: 0}), slices = create({...options, catchUpMs: 1});
  const start = 36690.4, end = start + 12;
  assert.equal(slices.ready(start), false);
  snapshot(once, start);
  assert.ok(catchUp(slices, end) > 1);
  const expected = snapshot(once, end);
  assert.equal(slices.stats.ticks, once.stats.ticks);
  assert.deepEqual(snapshot(slices, end), expected);
  assert.equal(slices.stats.syncMs, 0);
  assert.equal(slices.stats.resets, 1);
});

test('browser replay keeps only one task queued and closes both ports when finished', t => {
  let now = 0, closed = 0;
  t.mock.method(performance, 'now', () => ++now);
  const tasks = [], original = globalThis.MessageChannel;
  t.after(() => { delete globalThis.window; globalThis.MessageChannel = original; });
  globalThis.window = {};
  globalThis.MessageChannel = class {
    port1 = {close() { closed++; }};
    port2 = {close() { closed++; }, postMessage: () => tasks.push(this.port1.onmessage)};
  };
  const options = {replay: 3, sliceMs: 0};
  const once = create({...options, catchUpMs: 0}), slices = create({...options, catchUpMs: 1});
  for (const time of [36690, 36698]) {
    assert.equal(slices.ready(time), false);
    assert.equal(slices.ready(time), false);
    for (let count = 0; tasks.length; count++) {
      assert.equal(tasks.length, 1);
      assert.ok(count < 10000);
      tasks.shift()();
    }
    snapshot(once, time);
  }
  assert.equal(closed, 4);
  assert.equal(slices.ready(36698), true);
  assert.deepEqual(snapshot(slices, 36698), snapshot(once, 36698));
});

test('timer catch-up follows a moving clock and releases a clock that outruns it', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => ++now);
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', fn => timers.push(fn));
  const drain = () => {
    let runs = 0;
    while (timers.length) {
      assert.ok(++runs < 10000, 'the timer must finish its target');
      timers.shift()();
    }
    assert.ok(runs > 1);
  };
  for (const drift of [0, 3]) {
    const options = {replay: 3, sliceMs: 0};
    const once = create({...options, catchUpMs: 0}), slices = create({...options, catchUpMs: 1});
    for (const time of [36690, 36698, 36700]) {
      assert.equal(slices.ready(time), false);
      drain();
      snapshot(once, time);
    }
    const time = 36700 + drift;
    assert.equal(slices.ready(time), true);
    assert.deepEqual(snapshot(slices, time), snapshot(once, time));
    assert.equal(slices.stats.resets, 1);
    if (!drift) assert.equal(slices.stats.syncMs, 0);
  }
});

test('a seek after a jump of the clock is caught up the same way, with the shorter replay after a first one', () => {
  const once = create({catchUpMs: 0}), slices = sliced();
  for (const time of [36000 + 300.2, 36000 + 1500.7, 36000 + 200.9]) {
    assert.ok(catchUp(slices, time) > 0);
    assert.deepEqual(snapshot(slices, time), snapshot(once, time), `at ${time}`);
  }
  assert.equal(slices.stats.resets, 3);
});

test('asking for the roster in the middle of a catch-up finishes it at once, with the same result', () => {
  const time = 36000 + 700.4, once = create({catchUpMs: 0}), slices = sliced();
  for (let i = 0; i < 5; i++) assert.equal(slices.ready(time), false);
  assert.deepEqual(snapshot(slices, time), snapshot(once, time));
  assert.equal(slices.ready(time + 1), true);
});

test('with the follower in an index, ready holds the vehicles back until it has caught up', () => {
  const index = followIndex(serviceIndex(timetable(), null, []), {warmUp: false, catchUpMs: .001});
  assert.equal(index.ready(36000 + 700), false);
  let calls = 1; while (!index.ready(36000 + 700)) calls++;
  assert.ok(calls > 20);
  assert.ok(index.active(36000 + 700).length >= 8);
  assert.equal(index.ready(36000 + 701), true);
});

test('catchUpMs 0 never holds the caller', () => {
  assert.equal(create({catchUpMs: 0}).ready(36000 + 700), true);
});

test('a layover leaves the first boarding position free for another departure', () => {
  const data=timetable();
  data.shapes.onward=line(3000,6000);
  data.patterns.push({shape:'onward',stops:['C','G'],matches:[[0,0],[3000,0]]});
  data.stops.G=stop(6000);
  data.trips=[data.trips[0],['local','2','bus','Port',2,[36420,36440,36800,36800]],data.trips[24]];
  const follow=createTransitFollow(serviceIndex(data,null,[]),{
    warmUp:false,catchUpMs:0,laneSequences:{pathFor:()=>null},
  });
  const rows=snapshot(follow,36430);
  const bay=rows.find(([id])=>id==='out-0');
  const leaving=rows.find(([id])=>id==='local');
  assert.equal(bay?.[6],'slot');
  assert.ok(leaving);
  assert.ok((leaving[1][0]-bay[1][0])*M_LON>=12);
});

test('a direct change waits on its arrival lane until the first merge clears',()=>{
  const data=timetable();
  for(const [id,x] of [['exit',3040],['through',3058]]){
    data.shapes[id]=line(x,x+3000);
    data.stops[id]=stop(x);
    data.stops[id+'End']=stop(x+3000);
    data.patterns.push({shape:id,stops:[id,id+'End'],matches:[[0,0],[3000,0]]});
  }
  const incoming=data.trips[0];
  incoming[5][5]=36300;
  const outgoing=['next','1','bus','East',2,[36300,36300,36600,36600],incoming[6]];
  data.trips=[incoming,['local','2','bus','Port',3,[36290,36310,36610,36610]],outgoing];
  const follow=createTransitFollow(serviceIndex(data,null,[]),{
    warmUp:false,catchUpMs:0,laneSequences:{pathFor:id=>({
      xyAt:m=>[data.shapes[id][0][0]+m/M_LON,LAT,0],
    })},
  });
  let released=false;
  for(let t=36299;t<=36330;t+=.5){
    follow.active(t);
    const a=follow.state(incoming,t),b=follow.state(outgoing,t);
    assert.equal(Number(!!a)+Number(!!b),1,'one vehicle at '+t);
    if(t===36305){
      assert.ok(a?.stopped);
      assert.equal(a.nextTrip,outgoing[0]);
      assert.ok(follow.betweenTrips(incoming));
    }
    if(b?.meter>10)released=true;
  }
  assert.ok(released);
});

test('a late block finishes its connection on one visible body before joining the new lane',()=>{
  const data=timetable();
  data.shapes.west=line(3100,100);
  data.stops.D=stop(3100);
  data.trips=[
    ['in','1','bus','East',0,[0,0,150,150,300,300],'service'],
    ['out','1','bus','West',1,[300,300,450,450,600,600],'service'],
  ];
  const index=serviceIndex(data,null,[{length:12,width:2.55}]);
  const follow=createTransitFollow(index,{warmUp:false,catchUpMs:0,laneSequences:{pathFor:()=>null}});
  let last,switched=false,connection=false;
  for(let t=298;t<=330;t+=.25){
    const visible=follow.active(t).map(trip=>follow.state(trip,t)).filter(Boolean);
    assert.equal(visible.length,1,'one vehicle at '+t);
    const [state]=visible;
    if(last)assert.ok(Math.abs(last.xy[0]-state.xy[0])*M_LON<5,'bounded advance at '+t);
    if(state.transfer)connection=true;
    if(state.trip[0]==='out')switched=true;
    last=state;
  }
  assert.ok(connection && switched && last.meter>10);
});
