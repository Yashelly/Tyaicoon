// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {airframeStations} from '../src/airframe-service.js';
import {airframes} from '../src/airframes.js';
import {
  CHOCKS_ON_S, HOME_MARGIN_S, MARSHAL_LEAD_S, PUSHBACK_DEFAULT_S, TURNAROUND, VEHICLE_MAX_SPEED_MPS, footprintsOverlap, planTurnaround,
  sampleTurnaround, turnaroundStatus, vehicleFootprint
} from '../src/flight-turnaround.js';

// A fictional apron. The stand is far from the origin and heading 30 degrees so that no axis hides a sign error.
// Frame (flight-ground.js): x east, z south, headings are clockwise bearings from north; ahead = (sin h, -cos h),
// left = (-cos h, -sin h); the nose wheel stands on `stop`.
const STOP = [1000, 2000];
let HEADING_DEG = 30;        // the sweep tests change it and put it back
const START = 36000;
const rad = d => d * Math.PI / 180;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

function world(f, l, stop = STOP, headingDeg = HEADING_DEG) {
  const h = rad(headingDeg);
  return [stop[0] + f * Math.sin(h) - l * Math.cos(h), stop[1] - f * Math.cos(h) - l * Math.sin(h)];
}
function local(x, z, stop = STOP, headingDeg = HEADING_DEG) {
  const h = rad(headingDeg);
  const dx = x - stop[0], dz = z - stop[1];
  return [dx * Math.sin(h) - dz * Math.cos(h), -dx * Math.cos(h) - dz * Math.sin(h)];
}

// Home slots in the head and flank areas the harness uses (outside the aircraft's envelope), given in the stand frame.
function homeRecords(st, {stairs = true} = {}) {
  const nose = st.nose, half = st.fuselage / 2;
  const at = (f, l, yaw, extra = {}) => {
    const [x, z] = world(f, l);
    return {x, z, heading: (HEADING_DEG + yaw + 360) % 360, ...extra};
  };
  const home = {
    gpu: at(nose + 4, -(half + 3.2 + 1.2), 180),
    beltloader: at(nose + 14, -(half + 3.2 + 3), 180),
    baggage: at(nose + 32, half + 7, 0, {carts: 2}),
    tug: at(nose + 4 + 2.5, 0, 180)
  };
  if (stairs) home.stairs = at(nose + 14, half + 4.4, 180);
  return home;
}

// The bridge: rotunda and cab as mapped, in the stand frame, converted to the world.
function bridgeRecord(kind) {
  const rotunda = kind === 'far' ? [14, 60] : [14, 24], cab = kind === 'far' ? [14, 40] : [1.5, 6.5];
  return {object: 'jetbridge-1', rotunda: world(...rotunda), cab: world(...cab)};
}

function makeInput({type = 'A320', bridge = null, start = START, seconds = 3000, arrives = true, departs = true,
  sizeClass = 'C', stairs = true, seed = 7, pushSeconds = 26} = {}) {
  const st = airframeStations(type);
  return {
    start, end: start + seconds, arrives, departs, pushback: {seconds: pushSeconds}, type, sizeClass, seed,
    stand: {id: 'n12', stop: STOP, heading_deg: HEADING_DEG, bridge: !!bridge},
    service: {home: homeRecords(st, {stairs}), bridge: bridge ? bridgeRecord(bridge) : null}
  };
}

// The aircraft's own pose: parked at the nose-wheel stop until `end`, then pushed straight back 40 m at 1.6 m/s.
function pushingAircraft(input) {
  const st = airframeStations(input.type), h = rad(HEADING_DEG);
  const parked = world(-st.noseOffset, 0);
  return (t, pose) => {
    const back = Math.max(0, Math.min(40, 1.6 * (t - input.end)));
    pose.x = parked[0] - Math.sin(h) * back; pose.z = parked[1] + Math.cos(h) * back; pose.heading = h;
    return pose;
  };
}

// Rectangles of the parked aircraft, built here from the airframe numbers and the harness planform fractions.
function envelope(type) {
  const st = airframeStations(type), half = st.fuselage / 2;
  return {
    fuselage: {f0: st.nose - st.length, f1: st.nose, half},
    wing: {f0: st.nose - 0.58 * st.length, f1: st.nose - 0.35 * st.length, half: st.span / 2},
    st
  };
}
const inRect = (p, r, margin = 0) => p[0] > r.f0 - margin && p[0] < r.f1 + margin && Math.abs(p[1]) < r.half + margin;
const behindTail = (p, env) => p[0] < env.fuselage.f0 && Math.abs(p[1]) < env.fuselage.half;
function rectPolygon(r) {
  return [[r.f0, -r.half], [r.f0, r.half], [r.f1, r.half], [r.f1, -r.half]].map(p => world(p[0], p[1]));
}

function run(input, {aircraft = null, from = input.start - 120, to = input.end, step = 1} = {}) {
  const plan = planTurnaround(input), out = [], frames = [];
  for (let t = from; t <= to; t += step) {
    sampleTurnaround(plan, t, out, aircraft);
    frames.push({t, poses: out.map(p => ({...p})), bridge: out.bridge ? {...out.bridge} : null});
  }
  return {plan, frames};
}
const actorOf = (frames, kind) => frames.map(f => ({t: f.t, ...f.poses.find(p => p.kind === kind)}));
const kindsOf = plan => plan.actors.map(a => a.kind).sort();
const footprint = p => vehicleFootprint(p.kind, p.x, p.z, p.heading, p.carts);

// The invariants every parked-aircraft case must hold, sampled once a second from before the aircraft stops until the
// pushback starts.
function assertParkedInvariants(input, label, aircraft = null) {
  const {plan, frames} = run(input, {aircraft});
  const env = envelope(input.type);
  const polygons = [rectPolygon(env.fuselage), rectPolygon(env.wing)];
  // The tug's body is low and stands under the nose cone: for it only the part of the fuselage behind the nose wheel is in the way.
  const underNose = {...env.fuselage, f1: Math.min(env.fuselage.f1, 0)};
  const previous = new Map();
  for (const f of frames) {
    for (const p of f.poses) {
      const loc = local(p.x, p.z);
      const body = p.kind === 'tug' ? underNose : env.fuselage;
      assert.ok(!inRect(loc, body) && !inRect(loc, env.wing), `${label}: ${p.kind} centre inside the aircraft at ${f.t}`);
      assert.ok(!behindTail(loc, env), `${label}: ${p.kind} behind the tail at ${f.t}`);
      const fp = footprint(p);
      for (const poly of p.kind === 'tug' ? [rectPolygon(underNose), polygons[1]] : polygons) assert.ok(!footprintsOverlap(fp, poly), `${label}: ${p.kind} footprint overlaps the aircraft at ${f.t}`);
      const before = previous.get(p.kind);
      if (before) {
        const step = Math.hypot(p.x - before.x, p.z - before.z) / (f.t - before.t);
        assert.ok(step <= VEHICLE_MAX_SPEED_MPS + 1e-6, `${label}: ${p.kind} drives ${step.toFixed(2)} m/s at ${f.t}`);
        assert.ok(Math.abs(wrap(p.heading - before.heading)) < 1.2, `${label}: ${p.kind} heading jumps at ${f.t}`);
      }
      previous.set(p.kind, {x: p.x, z: p.z, heading: p.heading, t: f.t});
    }
    for (let i = 0; i < f.poses.length; i++) for (let j = i + 1; j < f.poses.length; j++) {
      assert.ok(!footprintsOverlap(footprint(f.poses[i]), footprint(f.poses[j])),
        `${label}: ${f.poses[i].kind} and ${f.poses[j].kind} overlap at ${f.t}`);
    }
  }
  return {plan, frames};
}

// Everything except the tug is at its home and the bridge as mapped from `end - HOME_MARGIN_S` on.
function assertHomeBeforeEnd(input, plan, frames, label) {
  const homes = input.service.home;
  for (const f of frames.filter(f => f.t >= input.end - HOME_MARGIN_S && f.t <= input.end)) {
    for (const p of f.poses) {
      if (p.kind === 'tug') continue;
      const home = homes[p.kind];
      assert.ok(Math.hypot(p.x - home.x, p.z - home.z) < 1e-6, `${label}: ${p.kind} not home at ${f.t}`);
      assert.ok(Math.abs(wrap(p.heading - rad(home.heading))) < 1e-6, `${label}: ${p.kind} heading not home at ${f.t}`);
      assert.equal(p.raise, 0, `${label}: ${p.kind} still raised at ${f.t}`);
      assert.equal(p.moving, false);
    }
    if (f.bridge) {
      const b = input.service.bridge, mapped = {length: Math.hypot(b.cab[0] - b.rotunda[0], b.cab[1] - b.rotunda[1]),
        yaw: Math.atan2(b.cab[0] - b.rotunda[0], -(b.cab[1] - b.rotunda[1]))};
      assert.ok(Math.abs(f.bridge.length - mapped.length) < 1e-6 && Math.abs(wrap(f.bridge.yaw - mapped.yaw)) < 1e-6, `${label}: bridge not retracted at ${f.t}`);
      assert.equal(f.bridge.docked, false);
    }
  }
}

test('stand frame: the planned stations follow the way flight-ground poses the parked aircraft', () => {
  const st = airframeStations('A320');
  // flight-ground: centre = stop - noseOffset * (sin h, -cos h), noseOffset = (0.5 - noseGear) * length.
  assert.ok(Math.abs(st.noseOffset - (0.5 - 5.07 / 37.57) * 37.57) < 1e-9);
  assert.ok(Math.abs(st.nose - 5.07) < 1e-9, 'the nose tip is noseGear * length ahead of the nose wheel');
  assert.ok(st.door1.f < st.nose && st.door1.f > st.wing.f1, 'L1 is ahead of the wing');
  assert.ok(st.door1.l > 0 && st.holdAft.l < 0, 'doors on the left, holds on the right');
});

test('remote stand, A320: the full cycle with no collision and nothing in the aircraft', () => {
  const input = makeInput();
  const aircraft = pushingAircraft(input);
  const {plan, frames} = assertParkedInvariants(input, 'remote', aircraft);
  assert.deepEqual(kindsOf(plan), ['baggage', 'beltloader', 'gpu', 'stairs', 'tug']);
  assert.equal(plan.bridge, null);
  assertHomeBeforeEnd(input, plan, frames, 'remote');
  // Every actor leaves its home and works at the aircraft.
  for (const kind of ['gpu', 'stairs', 'beltloader', 'baggage', 'tug']) {
    const track = actorOf(frames, kind), home = input.service.home[kind];
    assert.ok(track.some(p => Math.hypot(p.x - home.x, p.z - home.z) > 2.5), `${kind} never leaves home`);
  }
  // Stairs reach L1: the raised stairs stand at the door's station, beside the fuselage.
  const st = airframeStations('A320'), door = st.door1;
  const raised = actorOf(frames, 'stairs').filter(p => p.raise > 0.999);
  assert.ok(raised.length > 60);
  for (const p of raised) {
    const [f, l] = local(p.x, p.z);
    assert.ok(Math.abs(f - door.f) < 0.3, `stairs at f=${f} for door ${door.f}`);
    assert.ok(l > st.fuselage / 2 && l < st.fuselage / 2 + 6, `stairs beside the left of the fuselage, l=${l}`);
    assert.ok(Math.abs(wrap(p.heading - rad(HEADING_DEG + 90))) < 1e-6, 'facing the fuselage');
  }
  // The belt loader works the aft hold from the right; the train waits beside it.
  const belt = actorOf(frames, 'beltloader').filter(p => p.raise > 0.999);
  assert.ok(belt.length > 60);
  for (const p of belt) {
    const [f, l] = local(p.x, p.z);
    assert.ok(Math.abs(f - st.holdAft.f) < 0.3 && l < -st.fuselage / 2, `belt at ${f}, ${l}`);
  }
  // The train unloads, drives out of sight and comes back: it goes beyond the wingtip while away.
  const far = Math.max(...actorOf(frames, 'baggage').map(p => Math.abs(local(p.x, p.z)[1])));
  assert.ok(far > st.span / 2 + 40, `train reaches the hall, ${far}`);
});

test('the tug is carried by the aircraft during pushback and drives home afterwards', () => {
  const input = makeInput();
  const aircraft = pushingAircraft(input);
  const st = airframeStations('A320');
  const plan = planTurnaround(input), out = [];
  const tugAt = t => { sampleTurnaround(plan, t, out, aircraft); return out.find(p => p.kind === 'tug'); };
  const home = input.service.home.tug;
  const ready = tugAt(input.end - 1);
  const [f, l] = local(ready.x, ready.z);
  // The tug's body (5.0 m) starts a tow bar's length ahead of the nose wheel: under the nose cone, not out in front of it.
  assert.ok(Math.abs(f - (TURNAROUND.TOW_BAR_M + TURNAROUND.SIZE.tug[0] / 2)) < 1e-6 && Math.abs(l) < 1e-6, 'a tow bar ahead of the nose wheel, on the stand axis');
  assert.ok(TURNAROUND.TOW_BAR_M >= 3 && TURNAROUND.TOW_BAR_M <= 3.5 && f - TURNAROUND.SIZE.tug[0] / 2 < st.nose, 'the front of the tug is under the nose');
  assert.ok(Math.abs(wrap(ready.heading - rad(HEADING_DEG + 180))) < 1e-6, 'facing the aircraft');
  const pose = {};
  let offset = null;
  for (let t = input.end; t < input.end + 26; t += 1) {
    const p = tugAt(t);
    aircraft(t, pose);
    const gear = [pose.x + Math.sin(pose.heading) * st.noseOffset, pose.z - Math.cos(pose.heading) * st.noseOffset];
    const d = Math.hypot(p.x - gear[0], p.z - gear[1]);
    offset ??= d;
    assert.ok(Math.abs(d - offset) < 1e-9, 'constant distance from the nose gear');
    assert.ok(Math.abs(offset - (f - 0)) < 1e-6, 'the same standoff as when waiting');
    assert.ok(Math.abs(wrap(p.heading - (pose.heading + Math.PI))) < 1e-9);
  }
  // The tow bar is out while the tug waits at the nose and pushes, and in while it drives in and out.
  assert.equal(tugAt(input.end - 1).tow, 1, 'bar out while it waits at the nose');
  assert.equal(tugAt(input.end + 10).tow, 1, 'bar out during the pushback');
  assert.equal(tugAt(input.start + 5).tow, 0, 'no bar while the tug is at home');
  assert.equal(tugAt(input.end + 26 + 20).tow, 0, 'no bar once it has let go and drives home');
  assert.ok(tugAt(input.end - 1).tow >= 0 && out.every(p => p.kind === 'tug' || p.tow === 0), 'only the tug has a bar');
  // Continuous at the moment the pushback starts, home at the end.
  const a = tugAt(input.end - 0.001), b = tugAt(input.end);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-2);
  const last = tugAt(input.end + 26 + 240);
  assert.ok(Math.hypot(last.x - home.x, last.z - home.z) < 1e-6);
  assert.ok(Math.abs(wrap(last.heading - rad(home.heading))) < 1e-6);
  for (let t = input.end + 26; t < input.end + 26 + 240; t += 1) {
    const p = tugAt(t), q = tugAt(t + 1);
    assert.ok(Math.hypot(q.x - p.x, q.z - p.z) <= VEHICLE_MAX_SPEED_MPS + 1e-6);
  }
});

test('contact stand with a reachable bridge: the bridge docks at L1, no stairs are used', () => {
  const input = makeInput({bridge: 'reach', stairs: true});
  const {plan, frames} = assertParkedInvariants(input, 'contact', pushingAircraft(input));
  assert.ok(plan.bridge.docks);
  assertHomeBeforeEnd(input, plan, frames, 'contact');
  const st = airframeStations('A320'), door = world(st.door1.f, st.door1.l);
  const docked = frames.filter(f => f.bridge.docked);
  assert.ok(docked.length > 100);
  const R = input.service.bridge.rotunda;
  for (const f of docked) {
    const end = [R[0] + f.bridge.length * Math.sin(f.bridge.yaw), R[1] - f.bridge.length * Math.cos(f.bridge.yaw)];
    assert.ok(Math.hypot(end[0] - door[0], end[1] - door[1]) < 0.3, `cab ${end} vs door ${door}`);
  }
  // Never docked early or late: it goes from the mapped pose to the door smoothly.
  const lengths = frames.map(f => f.bridge.length);
  for (let i = 1; i < lengths.length; i++) assert.ok(Math.abs(lengths[i] - lengths[i - 1]) < 2, 'telescopes smoothly');
  const stairs = actorOf(frames, 'stairs');
  assert.ok(stairs.every(p => p.raise === 0 && Math.hypot(p.x - input.service.home.stairs.x, p.z - input.service.home.stairs.z) < 1e-9), 'the stairs stay where they wait');
  // The sweep keeps clear of the fuselage until it arrives.
  const env = envelope('A320');
  for (const f of frames) {
    const mid = [R[0] + f.bridge.length * .5 * Math.sin(f.bridge.yaw), R[1] - f.bridge.length * .5 * Math.cos(f.bridge.yaw)];
    assert.ok(!inRect(local(...mid), env.fuselage), 'the tunnel is not inside the fuselage');
  }
});

test('contact stand whose bridge cannot reach: it stays as mapped and stairs serve the door', () => {
  const input = makeInput({bridge: 'far'});
  const {plan, frames} = assertParkedInvariants(input, 'far bridge', pushingAircraft(input));
  assert.equal(plan.bridge.docks, false);
  assert.ok(plan.bridge.reason);
  const b = input.service.bridge, length = Math.hypot(b.cab[0] - b.rotunda[0], b.cab[1] - b.rotunda[1]);
  for (const f of frames) {
    assert.ok(Math.abs(f.bridge.length - length) < 1e-9 && f.bridge.docked === false);
  }
  assert.ok(actorOf(frames, 'stairs').some(p => p.raise > 0.999));
  assertHomeBeforeEnd(input, plan, frames, 'far bridge');
});

test('a turboprop with integral stairs gets no stairs vehicle and no bridge docking', () => {
  const input = makeInput({type: 'AT76', bridge: 'reach'});
  const {plan, frames} = assertParkedInvariants(input, 'turboprop', pushingAircraft(input));
  assert.ok(airframeStations('AT76').integralStairs);
  assert.ok(!kindsOf(plan).includes('stairs'));
  assert.deepEqual(plan.suppressed, ['stairs']);
  assert.equal(plan.bridge.docks, false);
  assert.ok(frames.every(f => !f.bridge.docked));
  assert.ok(actorOf(frames, 'beltloader').some(p => p.raise > 0.999), 'the belt still works the hold');
});

test('class A stands and missing service records give an empty plan', () => {
  const a = planTurnaround({...makeInput({type: 'C172', sizeClass: 'A'})});
  assert.equal(a.actors.length, 0);
  assert.equal(a.bridge, null);
  const out = [{}];
  sampleTurnaround(a, START + 100, out);
  assert.equal(out.length, 0);
  assert.equal(out.bridge, null);
  const none = planTurnaround({...makeInput(), service: null});
  assert.equal(none.actors.length, 0);
  // A missing home leaves just that actor out.
  const input = makeInput();
  delete input.service.home.gpu;
  assert.deepEqual(kindsOf(planTurnaround(input)), ['baggage', 'beltloader', 'stairs', 'tug']);
});

test('a short unpaired arrival: 12 minutes, only the arrival half, all home before the end', () => {
  const input = makeInput({seconds: 720, departs: false});
  const {plan, frames} = assertParkedInvariants(input, 'short');
  assert.ok(!kindsOf(plan).includes('tug') || actorOf(frames, 'tug').every(p => p.moving === false && p.raise === 0));
  const tug = actorOf(frames, 'tug');
  assert.ok(tug.every(p => Math.hypot(p.x - input.service.home.tug.x, p.z - input.service.home.tug.z) < 1e-9), 'no departure shown: the tug stays');
  assertHomeBeforeEnd(input, plan, frames, 'short');
  assert.ok(actorOf(frames, 'stairs').some(p => p.raise > 0.999), 'the stairs still come');
  assert.ok(actorOf(frames, 'gpu').some(p => Math.hypot(p.x - input.service.home.gpu.x, p.z - input.service.home.gpu.z) > 3));
});

test('a short unpaired departure and a very short stay skip what does not fit', () => {
  const departure = makeInput({seconds: 720, arrives: false});
  const {plan, frames} = assertParkedInvariants(departure, 'departure only', pushingAircraft(departure));
  assertHomeBeforeEnd(departure, plan, frames, 'departure only');
  assert.ok(actorOf(frames, 'stairs').some(p => p.raise > 0.999));
  const tiny = makeInput({seconds: 150});
  const result = assertParkedInvariants(tiny, 'tiny');
  assertHomeBeforeEnd(tiny, result.plan, result.frames, 'tiny');
});

test('sampling is a pure function of time', () => {
  const input = makeInput({bridge: 'reach'});
  const aircraft = pushingAircraft(input);
  const plan = planTurnaround(input);
  const times = [];
  for (let t = input.start - 50; t < input.end + 400; t += 7) times.push(t);
  const snapshot = t => { const out = []; sampleTurnaround(plan, t, out, aircraft); return JSON.stringify([out, out.bridge]); };
  const forward = times.map(snapshot);
  const backward = times.slice().reverse().map(snapshot).reverse();
  assert.deepEqual(forward, backward);
  // A fresh plan from the same input and a reused output array agree as well.
  const again = planTurnaround(makeInput({bridge: 'reach'})), reused = [];
  times.forEach((t, i) => { sampleTurnaround(again, t, reused, aircraft); assert.equal(JSON.stringify([reused, reused.bridge]), forward[i]); });
  // The seed varies the timing and nothing else.
  const other = planTurnaround(makeInput({bridge: 'reach', seed: 8}));
  const mid = input.start + 70, a = [], b = [];
  sampleTurnaround(plan, mid, a); sampleTurnaround(other, mid, b);
  assert.notEqual(JSON.stringify(a), JSON.stringify(b));
});

test('an idle stand draws every vehicle at its home and the bridge as mapped', () => {
  const input = {...makeInput({bridge: 'reach'}), start: null, end: null};
  const plan = planTurnaround(input), out = [];
  sampleTurnaround(plan, 12345, out);
  assert.equal(plan.active, false);
  assert.deepEqual(out.map(p => p.kind).sort(), ['baggage', 'beltloader', 'gpu', 'stairs', 'tug']);
  for (const p of out) {
    const home = input.service.home[p.kind];
    assert.ok(Math.hypot(p.x - home.x, p.z - home.z) < 1e-9 && !p.moving && p.raise === 0);
    assert.equal(p.carts, p.kind === 'baggage' ? 2 : 0);
  }
  assert.equal(out.bridge.docked, false);
});

// Other types and other headings: the same invariants, so a sign error in one quadrant or a table entry that puts a station
// inside the wing cannot hide.
test('the invariants hold for every airframe with a service layout, at several headings', () => {
  const kept = HEADING_DEG;
  try {
    for (const type of ['A319', 'A321', 'B738', 'BCS3', 'E190', 'A333', 'DH8D', 'CRJ9']) {
      for (const heading of [30, 135, 250, 355]) {
        HEADING_DEG = heading;
        const input = makeInput({type, seconds: 2400});
        const {plan, frames} = assertParkedInvariants(input, `${type} at ${heading}`, pushingAircraft(input));
        assert.ok(!plan.notes.some(n => /conflict|overlaps the aircraft|no station/.test(n)), `${type}: ${plan.notes}`);
        assertHomeBeforeEnd(input, plan, frames, `${type} at ${heading}`);
      }
    }
  } finally { HEADING_DEG = kept; }
});

test('constants are exported for the layer', () => {
  assert.equal(TURNAROUND.HOME_MARGIN_S, HOME_MARGIN_S);
  assert.ok(PUSHBACK_DEFAULT_S > 0 && VEHICLE_MAX_SPEED_MPS > 0);
});

// ---------------------------------------------------------------------------------------------- props, status, people
const insidePolygon = (p, poly) => {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
};
const propsOf = (plan, kind) => plan.props.filter(p => p.kind === kind);

// No vehicle footprint covers a prop at any 0.5 s sample while the prop stands.
function assertNoVehicleOverProps(plan, label) {
  const out = [];
  for (const prop of plan.props) {
    for (let t = prop.from; t <= prop.to; t += 0.5) {
      sampleTurnaround(plan, t, out, null);
      for (const v of out) assert.ok(!insidePolygon([prop.x, prop.z], vehicleFootprint(v.kind, v.x, v.z, v.heading, v.carts)),
        `${label}: ${v.kind} drives over a ${prop.kind} at ${t}`);
    }
  }
}

test('props: chocks at every gear, cones around the aircraft, all removed before the vehicles go', () => {
  const input = makeInput(), plan = planTurnaround(input), st = airframeStations('A320'), af = airframes.A320;
  const chocks = propsOf(plan, 'chock'), cones = propsOf(plan, 'cone');
  assert.equal(chocks.length, 6, 'a pair at the nose gear and a pair at each main gear');
  assert.equal(cones.length, 5, 'class C: wingtips, nose, tailplane tips');
  const mainF = st.nose - af.mainGear * st.length;
  const gears = [[0, 0], [mainF, af.track / 2], [mainF, -af.track / 2]];
  for (const [f, l] of gears) {
    const near = chocks.filter(c => { const [cf, cl] = local(c.x, c.z); return Math.hypot(cf - f, cl - l) < 1; });
    assert.equal(near.length, 2, `a pair at the gear ${f}, ${l}`);
    const [a, b] = near.map(c => local(c.x, c.z)[0]).sort((x, y) => x - y);
    assert.ok(a < f && b > f, 'one chock behind the wheel and one ahead');
  }
  for (const c of chocks) {
    assert.ok(c.from >= input.start + CHOCKS_ON_S - 1e-9 && c.from <= input.start + CHOCKS_ON_S + 1e-9);
    assert.ok(c.to < input.end - 20, 'out before the tug connects');
    assert.ok(Number.isFinite(c.heading));
  }
  const env = envelope('A320');
  for (const c of cones) {
    const loc = local(c.x, c.z);
    assert.ok(!inRect(loc, env.fuselage) && !inRect(loc, env.wing), 'a cone outside the aircraft');
    assert.ok(c.from > input.start && c.to < input.end - HOME_MARGIN_S, 'cones are removed before the vehicles leave');
    assert.ok(c.to > c.from + 60);
  }
  // Wingtips: two cones just outside the span; the nose cone ahead of the nose tip.
  const tips = cones.filter(c => Math.abs(local(c.x, c.z)[1]) > st.span / 2);
  assert.equal(tips.length, 2);
  assert.ok(cones.some(c => local(c.x, c.z)[0] > st.nose));
  assertNoVehicleOverProps(plan, 'remote');
  // The pushback is after the chocks are out: there is no prop at the moment the tug connects.
  assert.ok(plan.props.every(p => p.to < input.end - 20));
});

test('props: cone count follows the size class, and none for class A or an empty plan', () => {
  assert.equal(propsOf(planTurnaround(makeInput({type: 'E190', sizeClass: 'B'})), 'cone').length, 4);
  assert.equal(propsOf(planTurnaround(makeInput({sizeClass: 'C'})), 'cone').length, 5);
  const big = planTurnaround(makeInput({type: 'A333', sizeClass: 'E'}));
  assert.equal(propsOf(big, 'cone').length, 6, 'class E adds the two engine cones');
  assertNoVehicleOverProps(big, 'A333');
  assert.deepEqual(planTurnaround(makeInput({type: 'C172', sizeClass: 'A'})).props, []);
  assert.deepEqual(planTurnaround({...makeInput(), service: null}).props, []);
  assert.deepEqual(planTurnaround({...makeInput(), start: null, end: null}).props, [], 'an idle stand has no props');
});

test('props: arrival-only keeps the chocks until the aircraft leaves; a cone a vehicle would cross is dropped', () => {
  const arrival = makeInput({seconds: 1500, departs: false}), plan = planTurnaround(arrival);
  const chocks = propsOf(plan, 'chock');
  assert.equal(chocks.length, 6);
  assert.ok(chocks.every(c => c.to === arrival.end));
  assertNoVehicleOverProps(plan, 'arrival only');
  // Force a vehicle onto the wingtip cone's spot: the stairs' home slot sits where one of the cones would stand.
  const st = airframeStations('A320'), tipF = st.nose - 0.55 * st.length, wing = st.span / 2 + 1.5;
  const blocked = makeInput();
  blocked.service.home.baggage = {...blocked.service.home.baggage, x: world(tipF, wing)[0], z: world(tipF, wing)[1]};
  const result = planTurnaround(blocked);
  assertNoVehicleOverProps(result, 'blocked');
  assert.ok(propsOf(result, 'cone').every(c => Math.hypot(...local(c.x, c.z).map((v, i) => v - [tipF, wing][i])) > 0.1), 'the covered cone is gone');
});

test('props: the invariant holds for every airframe at several headings', () => {
  const kept = HEADING_DEG;
  try {
    for (const type of ['A319', 'A321', 'B738', 'BCS3', 'E190', 'A333', 'DH8D', 'CRJ9']) {
      for (const heading of [30, 135, 250, 355]) {
        HEADING_DEG = heading;
        const plan = planTurnaround(makeInput({type, seconds: 2400, sizeClass: type === 'A333' ? 'E' : 'C'}));
        assert.ok(propsOf(plan, 'chock').length === 6 && propsOf(plan, 'cone').length >= 4, `${type} at ${heading}`);
        assertNoVehicleOverProps(plan, `${type} at ${heading}`);
      }
    }
  } finally { HEADING_DEG = kept; }
});

// The distinct labels in order, once a second from before the stop until after the pushback.
function statusRun(input, plan = planTurnaround(input)) {
  const labels = [];
  let last;
  for (let t = input.start - 100; t <= input.end + plan.pushSeconds + 60; t += 1) {
    const label = turnaroundStatus(plan, t);
    if (label !== last) labels.push(label);
    last = label;
  }
  return labels;
}

test('status: remote stand, a full turnaround', () => {
  const input = makeInput(), plan = planTurnaround(input);
  const labels = statusRun(input, plan);
  assert.deepEqual(labels[0], null);
  assert.equal(labels.at(-1), null);
  const inside = labels.filter(Boolean);
  const order = ['On stand', 'Deplaning', 'Servicing', 'Boarding', 'Ready for pushback', 'Pushback'];
  let at = -1;
  for (const label of order) { const i = inside.indexOf(label, at + 1); assert.ok(i > at, `${label} in order, got ${inside}`); at = i; }
  assert.equal(inside[0], 'On stand');
  assert.equal(inside.at(-1), 'Pushback');
  assert.ok(inside.every(l => [...order, 'Unloading bags', 'Loading bags'].includes(l)));
  assert.equal(turnaroundStatus(plan, input.start - 1), null);
  assert.equal(turnaroundStatus(plan, input.end + plan.pushSeconds + 0.01), null);
  assert.equal(turnaroundStatus(plan, input.end + 1), 'Pushback');
  assert.equal(turnaroundStatus(plan, input.end - 1), 'Ready for pushback');
  assert.equal(turnaroundStatus(plan, input.start + 1), 'On stand');
});

test('status: contact stand, the docked bridge drives deplaning and boarding', () => {
  const input = makeInput({bridge: 'reach'}), plan = planTurnaround(input), b = plan.bridge;
  assert.ok(b.docks);
  assert.notEqual(turnaroundStatus(plan, b.dockStart + 10), 'Deplaning', 'the bridge is still swinging in');
  assert.equal(turnaroundStatus(plan, b.dockStart + 31), 'Deplaning');
  assert.equal(turnaroundStatus(plan, b.undockStart - 1), 'Boarding');
  const inside = statusRun(input, plan).filter(Boolean);
  assert.ok(inside.indexOf('Deplaning') < inside.indexOf('Boarding') && inside.includes('Servicing'));
});

test('status: only the relevant labels for an arrival-only or a departure-only occupancy', () => {
  const arrival = makeInput({seconds: 900, departs: false});
  const a = statusRun(arrival).filter(Boolean);
  assert.ok(a.includes('Deplaning'));
  assert.ok(a.every(l => ['On stand', 'Deplaning', 'Unloading bags', 'Servicing'].includes(l)), a.join());
  assert.equal(turnaroundStatus(planTurnaround(arrival), arrival.end), null, 'nothing is shown after an arrival-only stay');
  const departure = makeInput({seconds: 900, arrives: false});
  const d = statusRun(departure, planTurnaround(departure)).filter(Boolean);
  assert.ok(d.includes('Boarding') && d.includes('Ready for pushback') && d.at(-1) === 'Pushback');
  assert.ok(d.every(l => ['On stand', 'Servicing', 'Boarding', 'Loading bags', 'Ready for pushback', 'Pushback'].includes(l)), d.join());
  assert.equal(turnaroundStatus(planTurnaround({...makeInput(), service: null}), START + 10), null);
  assert.equal(turnaroundStatus(planTurnaround({...makeInput(), start: null, end: null}), START + 10), null);
});

test('people: marshal, crew spots and passenger paths are plain data inside sane bounds', () => {
  const input = makeInput(), plan = planTurnaround(input), st = airframeStations('A320'), people = plan.people;
  const near = (x, z, limit = 70) => { const [f, l] = local(x, z); return Math.abs(f - st.nose / 2) < limit && Math.abs(l) < limit; };
  const m = people.marshal;
  assert.ok(m && m.from === input.start - MARSHAL_LEAD_S && m.to === input.start + CHOCKS_ON_S);
  const [mf, ml] = local(m.x, m.z);
  assert.ok(mf > st.nose && Math.abs(ml) < 1e-6, 'ahead of the nose on the stand axis');
  assert.ok(Math.abs(wrap(m.heading - rad(HEADING_DEG + 180))) < 1e-9, 'facing the aircraft');
  const kinds = new Set(people.crew.map(c => c.at));
  for (const k of ['gpu', 'stairs', 'beltloader', 'tug']) assert.ok(kinds.has(k), `crew at the ${k}`);
  assert.ok(!kinds.has('baggage'));
  const env = envelope('A320');
  for (const c of people.crew) {
    assert.ok(near(c.x, c.z) && c.to > c.from && c.from >= input.start && c.to <= input.end + 1, JSON.stringify(c));
    assert.ok(!inRect(local(c.x, c.z), env.fuselage), 'not inside the fuselage');
    assert.ok(Number.isFinite(c.heading));
  }
  assert.deepEqual(people.passengers.map(p => p.direction), ['off', 'on']);
  const door = airframeStations('A320').door1;
  const [off, on] = people.passengers;
  assert.ok(off.from < off.to && off.to <= on.from && on.to <= input.end);
  for (const p of people.passengers) {
    assert.ok(p.path.length >= 3 && p.path.every(q => near(q[0], q[1], 30)));
  }
  const first = local(...off.path[0]), lastOff = local(...off.path.at(-1));
  assert.ok(Math.abs(first[0] - door.f) < 0.5 && Math.abs(first[1] - st.fuselage / 2) < 0.5, 'starts at door 1');
  assert.ok(lastOff[1] > st.fuselage / 2 + 7, 'ends beside the stairs foot');
  assert.deepEqual(on.path, off.path.slice().reverse());
  // No marshal at a contact stand or without an arrival; no passengers on foot where the bridge docks.
  const contact = planTurnaround(makeInput({bridge: 'reach'}));
  assert.equal(contact.people.marshal, null);
  assert.deepEqual(contact.people.passengers, []);
  assert.equal(planTurnaround(makeInput({arrives: false})).people.marshal, null);
  assert.equal(planTurnaround(makeInput({type: 'AT76', sizeClass: 'C'})).people.passengers.length, 0, 'integral stairs: no vehicle stairs');
  assert.deepEqual(planTurnaround({...makeInput(), service: null}).people, {marshal: null, crew: [], passengers: []});
  assert.deepEqual(planTurnaround({...makeInput(), start: null, end: null}).people, {marshal: null, crew: [], passengers: []});
});

test('sampling allocates no new pose objects after the first call', () => {
  const input = makeInput({bridge: 'reach'}), aircraft = pushingAircraft(input), plan = planTurnaround(input), out = [];
  sampleTurnaround(plan, input.start + 100, out, aircraft);
  const poses = out.slice(), bridge = out.bridge;
  for (const t of [input.start + 200, input.end - 10, input.end + 5, input.end + 40, input.end + 90]) {
    sampleTurnaround(plan, t, out, aircraft);
    assert.equal(out.length, poses.length);
    out.forEach((p, i) => assert.equal(p, poses[i], 'the same pose object'));
    assert.equal(out.bridge, bridge);
  }
  // The tug's way home is built once per plan and sampler, not per sample.
  const tug = plan.actors.find(a => a.kind === 'tug');
  sampleTurnaround(plan, input.end + 60, out, aircraft);
  const built = tug.outPieces;
  assert.ok(Array.isArray(built));
  for (let t = input.end + 60; t < input.end + 200; t += 3) sampleTurnaround(plan, t, out, aircraft);
  assert.equal(tug.outPieces, built);
  // A different sampler rebuilds it.
  sampleTurnaround(plan, input.end + 60, out, null);
  assert.notEqual(tug.outPieces, built);
});
