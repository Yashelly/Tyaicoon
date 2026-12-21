// SPDX-License-Identifier: GPL-3.0-or-later
// The ground turnaround of a parked aircraft as a pure function of clock time: ground power, stairs or a
// jet bridge, a belt loader and a baggage train, then a pushback tug. No three.js, no DOM, no Math.random,
// no Date. planTurnaround() builds a plan once; sampleTurnaround() evaluates it at any second in any order,
// so scrubbing the clock needs no replay (the principle of flight-ground.js).
//
// CONVENTIONS (verified in flight-ground.js `mappedGround`, `parked`, and flight-service.js `journey`):
// - World frame: x east, z south, north is -Z. A heading is a clockwise bearing from north: the forward
//   vector is (sin h, -cos h), the left vector (-cos h, -sin h).
// - Input headings of the stand (`stand.heading_deg`) and of the service records (`home.*.heading`, the
//   decoded harness `heading` column) are DEGREES. Output poses carry `heading` in RADIANS, like the
//   `heading` flight-ground.js writes.
// - The parked aircraft stands with its nose wheel on `stand.stop` and its fuselage centre noseOffset =
//   (0.5 - noseGear) * length behind the stop along the heading, exactly as flight-ground.js poses it. The
//   `aircraft` sampler of sampleTurnaround returns that fuselage-centre pose ({x, z, heading} radians).
// - The aircraft frame is {f ahead of the nose-wheel stop, l left of the heading}; see airframe-service.js.
//
// Everything below is an ESTIMATE of how a turnaround looks, not data: durations, speeds, service poses,
// clearances. Each number is a named constant. Nothing here is fetched from a source.
import {airframeStations, resolveAirframe} from './airframe-service.js';

// ---------------------------------------------------------------------------------------------- constants
// Vehicle motion.
export const VEHICLE_MAX_SPEED_MPS = 4.5;     // the speed no vehicle exceeds
const TRAIN_SPEED_MPS = 3.5, REVERSE_SPEED_MPS = 2.0, ACCELERATION_MPS2 = 1.2;
const LATERAL_ACCELERATION_MPS2 = 1.2;        // caps the speed through a corner
const TURN_RATE_RAD_S = 1.0;                  // peak yaw rate of a turn in place (smoothstep: 1.5 x the mean)
const FILLET_RADIUS_M = 4.0;                  // corner rounding of a route
const MIN_CORNER_SPEED_MPS = 0.5;
const SHARP_TURN_RAD = 80 * Math.PI / 180;     // a sharper corner is a stop, a turn in place and a new start
const HOME_EPSILON_M = 1.0;                   // a home this near its service pose never leaves it

// Timeline, seconds. Delays are measured from `start` (the aircraft stopped); holds are the nominal time an
// actor works at the aircraft, compressed in proportion when the occupancy is short.
export const HOME_MARGIN_S = 60;              // vehicles are home and the bridge is retracted this long before `end`
const LEAVE_SLACK_S = 3;                      // a vehicle is home this much earlier than the margin requires
const DELAY_S = {gpu: 25, stairs: 45, beltloader: 75, baggage: 60, bridge: 40};
const RISE_S = {stairs: 14, beltloader: 10};  // stairs / belt up to the door, and down again
const HOLD_S = {stairs: [480, 720], beltloader: [420, 480], baggage: [420, 480]};   // [arrival work, departure work]
const BRIDGE_DOCK_S = 30;                     // the bridge swings and telescopes this long
const TUG_READY_S = 30;                       // the tug waits at the nose this long before pushback
const MIN_HOLD_S = 8, MIN_SCALE = 0.25;       // below this scale two work periods merge into one
const SESSION_GAP_S = 10, HALL_MIN_S = 30;
const JITTER = 0.25;                          // delays vary by this fraction either way, per stand and actor
const HOLD_JITTER = 0.08;
export const PUSHBACK_DEFAULT_S = 90;         // used when the caller gives no pushback duration

// Vehicle footprints, metres [length along the front, width]: harness/airfield_objects.py VEHICLES, and for
// the pushback tug harness/airfield_service.py TUG_FOOTPRINT_M. A baggage train is a tug and carts.
const SIZE = {stairs: [6.8, 2.4], beltloader: [6.6, 2.2], gpu: [2.6, 1.3], tug: [5.0, 2.4], trainTug: [2.8, 1.5], cart: [3.0, 1.9]};
const CART_GAP_M = 0.7, DEFAULT_CARTS = 2;

// Service poses, metres in the aircraft frame.
const STAIRS_GAP_M = 0.15, BELT_GAP_M = 0.45, GPU_GAP_M = 0.8;
// The pushback tug stands on the stand axis with the front of its body TOW_BAR_M ahead of the nose wheel: the length of the tow bar
// that joins them (about 3 m in life), so its bonnet is under the nose cone, which is high. The bar is drawn by the layer while
// the tug is attached (`tow` of the sampled pose, 0 to 1, grows out of the tug in TOW_BAR_S seconds).
const TOW_BAR_M = 3.2, TOW_BAR_S = 2.5;
const TRAIN_BELT_GAP_M = 1.0, TRAIN_WING_MARGIN_M = 1.5;
const APPROACH_M = 7, TRAIN_APPROACH_M = 12;
const HALL_DISTANCE_M = 70;                   // the baggage hall point: beyond the wingtip, out of sight
const ROUTE_CLEAR_M = 1.0, CORRIDOR_LENGTH_M = 250, CORRIDOR_MARGIN_M = 2.0;

// A jet bridge reaches a door only inside these limits (telescoping and swing from the mapped position).
export const BRIDGE_LENGTH_TOLERANCE_M = 12, BRIDGE_ANGLE_TOLERANCE_RAD = 30 * Math.PI / 180;
const BRIDGE_MIN_M = 6, BRIDGE_MAX_M = 60, BRIDGE_GUARD_M = 0.5;

// Props and people (ESTIMATES like everything here). Seconds are measured from `start` unless noted.
export const CHOCKS_ON_S = 12;                // the chocks are in place this long after the aircraft stops
export const MARSHAL_LEAD_S = 45;             // the marshal is on the stand this long before the aircraft stops
const CHOCKS_OFF_BEFORE_TUG_S = 8;            // the chocks come out this long before the tug is at the nose
const CONES_ON_S = 8, CONES_OFF_BEFORE_LEAVE_S = 4, MIN_PROP_S = 20;
const CHOCK_NOSE_OFFSET_M = 0.55, CHOCK_MAIN_OFFSET_M = 0.75;       // fore and aft of the wheel centre
const CONE_WINGTIP_M = 1.5, CONE_TAIL_BACK_M = 2.5, CONE_NOSE_AHEAD_M = 2.5, CONE_NOSE_SIDE_M = 2.6;
const CONE_TAILPLANE_M = 1.2, CONE_ENGINE_BEHIND_M = 1.5, ENGINE_LENGTH_PER_DIAMETER = 1.45, CONE_CLEAR_M = 0.4;
const TIP_CHORD_FRACTION = 0.55;              // the wingtip's mid chord, as a fraction of the length from the nose
const MARSHAL_AHEAD_M = 14;                   // ahead of the nose tip, on the stand axis
const CREW_SIDE_M = 0.9, STAIRS_FOOT_BESIDE_M = 2.5, STAIRS_FOOT_OUT_M = 0.6;

export const TURNAROUND = Object.freeze({
  VEHICLE_MAX_SPEED_MPS, HOME_MARGIN_S, BRIDGE_DOCK_S, TUG_READY_S, PUSHBACK_DEFAULT_S, TOW_BAR_M, TOW_BAR_S,
  BRIDGE_LENGTH_TOLERANCE_M, BRIDGE_ANGLE_TOLERANCE_RAD, SIZE, DELAY_S, HOLD_S, RISE_S,
  CHOCKS_ON_S, MARSHAL_LEAD_S
});

// ---------------------------------------------------------------------------------------------- utilities
const radians = Math.PI / 180;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
const ease = x => { x = clamp01(x); return x * x * (3 - 2 * x); };
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const finite = (...v) => v.every(Number.isFinite);

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 2246822507) >>> 0; h ^= h >>> 13; h = Math.imul(h, 3266489909) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
// A deterministic number in [-1, 1) for a seed and a label.
const noise = (seed, ...parts) => hashString([seed, ...parts].join('|')) * 2 - 1;

function makeFrame(x, z, h) {
  const s = Math.sin(h), c = Math.cos(h);
  return {x, z, h,
    world: (f, l) => [x + f * s - l * c, z - f * c - l * s],
    local: (px, pz) => { const dx = px - x, dz = pz - z; return [dx * s - dz * c, -dx * c - dz * s]; }};
}
const bearing = (dx, dz) => Math.atan2(dx, -dz);

// ---------------------------------------------------------------------------------------------- footprints
function sizeOf(kind, carts) {
  if (kind === 'baggage') {
    const [tl] = SIZE.trainTug, [cl, cw] = SIZE.cart, tail = carts * (cl + CART_GAP_M);
    return {length: tl + tail, width: cw, shift: -tail / 2};   // the row is the tug's place; carts follow behind it
  }
  const [length, width] = SIZE[kind];
  return {length, width, shift: 0};
}
export function vehicleFootprint(kind, x, z, heading, carts = DEFAULT_CARTS) {
  const {length, width, shift} = sizeOf(kind, carts), s = Math.sin(heading), c = Math.cos(heading);
  const cx = x + s * shift, cz = z - c * shift;
  const corner = (a, b) => [cx + s * a + c * b, cz - c * a + s * b];
  return [corner(length / 2, width / 2), corner(length / 2, -width / 2), corner(-length / 2, -width / 2), corner(-length / 2, width / 2)];
}
export function footprintsOverlap(a, b) {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length], nx = q[1] - p[1], nz = p[0] - q[0];
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const v of a) { const d = v[0] * nx + v[1] * nz; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
      for (const v of b) { const d = v[0] * nx + v[1] * nz; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
      const eps = 1e-9 * Math.hypot(nx, nz);
      if (a1 <= b0 + eps || b1 <= a0 + eps) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------- obstacles and routes
// Axis-aligned rectangles in the aircraft frame {f0, f1, l0, l1} (f0 < f1, l0 < l1): fuselage, wing, tailplane
// and the corridor behind the tail that the pushback uses. A route never enters their clearance.
function obstacleRects(st) {
  const half = st.fuselage / 2, th = st.tailplane.half, w = st.wing;
  return [
    {name: 'fuselage', f0: st.tail, f1: st.nose, l0: -half, l1: half},
    {name: 'wing', f0: w.f0, f1: w.f1, l0: -w.half, l1: w.half},
    {name: 'tailplane', f0: st.tailplane.f0, f1: st.tailplane.f1, l0: -th, l1: th},
    {name: 'corridor', f0: st.tail - CORRIDOR_LENGTH_M, f1: st.tail, l0: -(half + CORRIDOR_MARGIN_M), l1: half + CORRIDOR_MARGIN_M}
  ];
}
const inside = (r, p) => p[0] > r.f0 && p[0] < r.f1 && p[1] > r.l0 && p[1] < r.l1;
function gapTo(r, p) {
  const df = Math.max(r.f0 - p[0], 0, p[0] - r.f1), dl = Math.max(r.l0 - p[1], 0, p[1] - r.l1);
  return Math.hypot(df, dl);
}
const inflate = (r, m) => ({f0: r.f0 - m, f1: r.f1 + m, l0: r.l0 - m, l1: r.l1 + m});
function segmentHitsRect(p, q, r) {   // the open interior of the rectangle
  const e = 1e-6;
  let t0 = 0, t1 = 1;
  for (const [d, lo, hi, s] of [[q[0] - p[0], r.f0 + e, r.f1 - e, p[0]], [q[1] - p[1], r.l0 + e, r.l1 - e, p[1]]]) {
    if (Math.abs(d) < 1e-12) { if (s <= lo || s >= hi) return false; continue; }
    let a = (lo - s) / d, b = (hi - s) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 >= t1) return false;
  }
  return t1 - t0 > 1e-9;
}

// The shortest path from one point to another that keeps `clear` metres from every obstacle (a visibility
// graph over the corners of the inflated rectangles). An end point already nearer than `clear` shrinks that
// obstacle's margin to what it has; an end point inside an obstacle drops it (bad data, nothing to route by).
function routeAround(st, from, to, clear) {
  const rects = [];
  for (const raw of obstacleRects(st)) {
    let margin = clear, keep = true;
    for (const p of [from, to]) {
      if (inside(raw, p)) { keep = false; break; }
      margin = Math.min(margin, Math.max(0.02, gapTo(raw, p) - 0.05));
    }
    if (keep) rects.push(inflate(raw, margin));
  }
  const free = (p, q) => !rects.some(r => segmentHitsRect(p, q, r));
  if (free(from, to)) return [from, to];
  const nodes = [from, to];
  for (const r of rects) {
    for (const p of [[r.f0, r.l0], [r.f0, r.l1], [r.f1, r.l0], [r.f1, r.l1]]) {
      if (!rects.some(o => inside(inflate(o, -1e-6), p))) nodes.push(p);
    }
  }
  const n = nodes.length, best = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n);
  best[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && best[i] < Infinity && (u < 0 || best[i] < best[u])) u = i;
    if (u < 0 || u === 1) break;
    done[u] = 1;
    for (let v = 0; v < n; v++) {
      if (done[v]) continue;
      const d = best[u] + dist(nodes[u], nodes[v]);
      if (d < best[v] && free(nodes[u], nodes[v])) { best[v] = d; prev[v] = u; }
    }
  }
  if (prev[1] < 0) return [from, to];
  const path = [];
  for (let i = 1; i >= 0; i = prev[i]) path.push(nodes[i]);
  return path.reverse();
}

// ---------------------------------------------------------------------------------------------- paths and motion
// Round the corners of a world polyline with quadratic fillets and tabulate it. `minRadius` caps the speed.
function buildPath(points) {
  const pts = [];
  for (const p of points) if (!pts.length || dist(pts.at(-1), p) > 1e-6) pts.push([p[0], p[1]]);
  if (pts.length < 2) return null;
  const out = [pts[0]];
  let minRadius = Infinity;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const ab = dist(a, b), bc = dist(b, c);
    const u = [(b[0] - a[0]) / ab, (b[1] - a[1]) / ab], v = [(c[0] - b[0]) / bc, (c[1] - b[1]) / bc];
    const turn = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    if (turn < 0.03) { out.push(b); continue; }
    const cut = Math.min(FILLET_RADIUS_M * Math.tan(turn / 2), 0.45 * ab, 0.45 * bc);
    const p = [b[0] - u[0] * cut, b[1] - u[1] * cut], q = [b[0] + v[0] * cut, b[1] + v[1] * cut];
    minRadius = Math.min(minRadius, cut * Math.cos(turn / 2) ** 2 / Math.tan(turn / 2));
    out.push(p);
    for (let j = 1; j < 12; j++) {
      const t = j / 12, w = 1 - t;
      out.push([w * w * p[0] + 2 * w * t * b[0] + t * t * q[0], w * w * p[1] + 2 * w * t * b[1] + t * t * q[1]]);
    }
    out.push(q);
  }
  out.push(pts.at(-1));
  const n = out.length, cum = new Float64Array(n), hs = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + dist(out[i - 1], out[i]);
  for (let i = 0; i < n; i++) {
    const a = out[Math.max(0, i - 1)], b = out[Math.min(n - 1, i + 1)];
    hs[i] = bearing(b[0] - a[0], b[1] - a[1]);
  }
  return {pts: out, cum, hs, length: cum[n - 1], minRadius};
}

function pathAt(path, s, out) {
  const {cum, pts, hs} = path;
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
  const span = cum[hi] - cum[lo], u = span > 0 ? clamp01((s - cum[lo]) / span) : 0;
  out.x = pts[lo][0] + (pts[hi][0] - pts[lo][0]) * u;
  out.z = pts[lo][1] + (pts[hi][1] - pts[lo][1]) * u;
  out.heading = hs[lo] + wrap(hs[hi] - hs[lo]) * u;
}

// A trapezoid (triangle when short) speed profile: zero speed at both ends, `vmax` at most.
function speedProfile(length, vmax, accel) {
  const cruise = length >= vmax * vmax / accel;
  const peak = cruise ? vmax : Math.sqrt(length * accel);
  return {length, accel, peak, cruise, duration: cruise ? length / vmax + vmax / accel : 2 * peak / accel};
}
function profileDistance(p, tau) {
  if (tau <= 0) return 0;
  if (tau >= p.duration) return p.length;
  if (p.cruise) {
    const ramp = p.peak / p.accel;
    if (tau < ramp) return .5 * p.accel * tau * tau;
    if (tau < p.duration - ramp) return p.peak * p.peak / (2 * p.accel) + p.peak * (tau - ramp);
    return p.length - .5 * p.accel * (p.duration - tau) ** 2;
  }
  return tau < p.duration / 2 ? .5 * p.accel * tau * tau : p.length - .5 * p.accel * (p.duration - tau) ** 2;
}

// One leg is a list of pieces with relative durations: `drive` along a path (forward or reversing), `turn` in place.
function drivePiece(world, reverse, vmax) {
  const path = buildPath(world);
  if (!path || path.length < 0.05) return null;
  const corner = Number.isFinite(path.minRadius) ? Math.sqrt(LATERAL_ACCELERATION_MPS2 * path.minRadius) : vmax;
  const speed = Math.max(MIN_CORNER_SPEED_MPS, Math.min(vmax, reverse ? Math.min(vmax, REVERSE_SPEED_MPS) : vmax, corner));
  const profile = speedProfile(path.length, speed, ACCELERATION_MPS2);
  const h0 = reverse ? wrap(path.hs[0] + Math.PI) : path.hs[0];
  const h1 = reverse ? wrap(path.hs.at(-1) + Math.PI) : path.hs.at(-1);
  return {type: 'drive', path, reverse, profile, dur: profile.duration, h0, h1, x0: path.pts[0][0], z0: path.pts[0][1],
    x1: path.pts.at(-1)[0], z1: path.pts.at(-1)[1]};
}
function turnPiece(x, z, h0, h1) {
  const delta = wrap(h1 - h0);
  if (Math.abs(delta) < 0.02) return null;
  return {type: 'turn', dur: 1.5 * Math.abs(delta) / TURN_RATE_RAD_S, h0, h1: h0 + delta, x0: x, z0: z, x1: x, z1: z};
}

// ops: [{points, reverse}] in driving order. Turns in place are added wherever the heading does not meet.
function splitSharp(op) {
  const pts = [], parts = [];
  for (const p of op.points) if (!pts.length || dist(pts.at(-1), p) > 1e-6) pts.push(p);
  let from = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = bearing(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]), b = bearing(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (Math.abs(wrap(b - a)) > SHARP_TURN_RAD) { parts.push({points: pts.slice(from, i + 1), reverse: op.reverse}); from = i; }
  }
  parts.push({points: pts.slice(from), reverse: op.reverse});
  return parts;
}

function makeLeg(startHeading, operations, endHeading, vmax) {
  const pieces = [];
  let h = startHeading, x = null, z = null;
  for (const op of operations.flatMap(splitSharp)) {
    const drive = drivePiece(op.points, op.reverse, vmax);
    if (!drive) continue;
    const turn = turnPiece(drive.x0, drive.z0, h, drive.h0);
    if (turn) pieces.push(turn);
    pieces.push(drive);
    h = drive.h1; x = drive.x1; z = drive.z1;
  }
  if (x !== null) {
    const turn = turnPiece(x, z, h, endHeading);
    if (turn) pieces.push(turn);
  }
  return {pieces, duration: pieces.reduce((a, p) => a + p.dur, 0)};
}

// Place a leg's pieces on the clock from `t0`.
function place(leg, t0) {
  const result = [];
  let t = t0;
  for (const p of leg.pieces) { result.push({...p, t0: t, t1: t + p.dur}); t += p.dur; }
  return result;
}

function pieceEnd(piece) { return {x: piece.x1, z: piece.z1, heading: piece.h1}; }
function pieceState(piece, t, o) {
  const tau = Math.max(0, Math.min(piece.dur, t - piece.t0));
  if (piece.type === 'rest') {
    o.x = piece.x0; o.z = piece.z0; o.heading = piece.h0; o.moving = false; o.beacon = false;
  } else if (piece.type === 'turn') {
    o.x = piece.x0; o.z = piece.z0; o.heading = piece.h0 + wrap(piece.h1 - piece.h0) * ease(piece.dur ? tau / piece.dur : 1);
    o.moving = false; o.beacon = true;
  } else {
    pathAt(piece.path, profileDistance(piece.profile, tau), o);
    if (piece.reverse) o.heading = o.heading + Math.PI;
    o.moving = tau > 0 && tau < piece.dur; o.beacon = true;
  }
}

// Fill the gaps of an actor's pieces with rests so that one binary search finds the pose at any time.
function withRests(pieces, home) {
  pieces.sort((a, b) => a.t0 - b.t0);
  const all = [];
  let end = {x: home.x, z: home.z, heading: home.heading}, t = -Infinity;
  for (const p of pieces) {
    all.push({type: 'rest', t0: t, t1: p.t0, dur: p.t0 - t, x0: end.x, z0: end.z, h0: end.heading, x1: end.x, z1: end.z, h1: end.heading});
    all.push(p);
    end = pieceEnd(p); t = p.t1;
  }
  all.push({type: 'rest', t0: t, t1: Infinity, dur: Infinity, x0: end.x, z0: end.z, h0: end.heading, x1: end.x, z1: end.z, h1: end.heading});
  return all;
}
function findPiece(pieces, t) {
  let lo = 0, hi = pieces.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pieces[mid].t0 <= t) lo = mid; else hi = mid - 1; }
  return pieces[lo];
}

// ---------------------------------------------------------------------------------------------- service poses
// The pose a vehicle works from, in the aircraft frame: its centre T, the yaw of its front relative to the heading
// (clockwise), whether it arrives driving forward ('forward': the front faces the aircraft and it backs out) or backs
// in ('reverse': it arrives forward past the slot and backs in, leaving forward), and the approach distance.
function servicePose(kind, st, carts) {
  const half = st.fuselage / 2;
  const [vl, vw] = kind === 'baggage' ? [0, SIZE.cart[1]] : SIZE[kind];
  switch (kind) {
    case 'stairs':
      return {T: [st.door1.f, half + STAIRS_GAP_M + vl / 2], yaw: Math.PI / 2, docking: 'forward', approach: APPROACH_M};
    case 'beltloader':
      if (!st.holdAft) return null;
      return {T: [st.holdAft.f, -(half + BELT_GAP_M + vl / 2)], yaw: -Math.PI / 2, docking: 'forward', approach: APPROACH_M};
    case 'gpu':
      if (!st.gpu) return null;
      return {T: [st.gpu.f, -(half + GPU_GAP_M + vw / 2)], yaw: Math.PI, docking: 'forward', approach: APPROACH_M};
    case 'tug':
      return {T: [TOW_BAR_M + vl / 2, 0], yaw: Math.PI, docking: 'forward', approach: APPROACH_M};
    case 'baggage': {
      if (!st.holdAft) return null;
      const {length, width} = sizeOf('baggage', carts), [tl] = SIZE.trainTug;
      const beltLength = SIZE.beltloader[0];
      // Parallel to the fuselage beyond the belt's outer end, facing aft, its forward-most cart clear of the wing.
      const front = st.wing.f0 - TRAIN_WING_MARGIN_M;
      return {T: [front - length + tl / 2, -(half + BELT_GAP_M + beltLength + TRAIN_BELT_GAP_M + width / 2)],
        yaw: Math.PI, docking: 'reverse', approach: TRAIN_APPROACH_M};
    }
    default: return null;
  }
}

// Does a vehicle of `kind` at local pose (T, yaw) overlap the fuselage or the wing?
function clearOfAircraft(kind, frame, st, pose, carts) {
  const [x, z] = frame.world(pose.T[0], pose.T[1]);
  const fp = vehicleFootprint(kind, x, z, frame.h + pose.yaw, carts);
  for (const r0 of obstacleRects(st).slice(0, 2)) {
    // The tug's body is low: it stands under the nose cone, ahead of the nose wheel, where only the radome overhangs.
    const r = kind === 'tug' && r0.name === 'fuselage' ? {...r0, f1: Math.min(r0.f1, 0)} : r0;
    const box = [[r.f0, r.l0], [r.f0, r.l1], [r.f1, r.l1], [r.f1, r.l0]].map(p => frame.world(p[0], p[1]));
    if (footprintsOverlap(fp, box)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------- actors
function directionLocal(yaw) { return [Math.cos(yaw), -Math.sin(yaw)]; }

// How far any part of a vehicle is from its pose point.
function reachOf(kind, carts) {
  const {length, width, shift} = sizeOf(kind, carts);
  return Math.hypot(length / 2 + Math.abs(shift), width / 2);
}
const TURN_CLEAR_M = 0.3, MAX_EXTRA_APPROACH_M = 30;

// Leg builder for one vehicle between a base (home or hall) and its service pose.
function legsFor(kind, frame, st, pose, base, carts) {
  const T = frame.world(pose.T[0], pose.T[1]);
  const d = directionLocal(pose.yaw);
  const sign = pose.docking === 'forward' ? -1 : 1;
  // The approach point is where the vehicle turns in place, so it lies far enough out that nothing it sweeps
  // while turning (a circle of `reach` about its pose point) touches the aircraft.
  const rects = obstacleRects(st), reach = reachOf(kind, carts) + TURN_CLEAR_M;
  let approach = pose.approach, Al;
  do {
    Al = [pose.T[0] + sign * d[0] * approach, pose.T[1] + sign * d[1] * approach];
    approach += 1;
  } while (approach < pose.approach + MAX_EXTRA_APPROACH_M && rects.some(r => gapTo(r, Al) < reach));
  const A = frame.world(Al[0], Al[1]);
  const size = sizeOf(kind, carts);
  const clear = ROUTE_CLEAR_M + size.width / 2;
  const baseLocal = frame.local(base.x, base.z);
  const local = routeAround(st, baseLocal, Al, clear);
  const toBase = local.map(p => frame.world(p[0], p[1]));            // base ... A
  toBase[0] = [base.x, base.z];
  const heading = frame.h + pose.yaw;
  const vmax = kind === 'baggage' ? TRAIN_SPEED_MPS : VEHICLE_MAX_SPEED_MPS;
  const back = toBase.slice().reverse();                               // A ... base
  let into, out;
  if (pose.docking === 'forward') {
    into = makeLeg(base.heading, [{points: [...toBase, T], reverse: false}], heading, vmax);
    out = makeLeg(heading, [{points: [T, A], reverse: true}, {points: back, reverse: false}], base.heading, vmax);
  } else {
    into = makeLeg(base.heading, [{points: toBase, reverse: false}, {points: [A, T], reverse: true}], heading, vmax);
    out = makeLeg(heading, [{points: [T, ...back], reverse: false}], base.heading, vmax);
  }
  return {into, out, T, A, heading, distance: dist(T, [base.x, base.z])};
}

// Work periods of an actor between the earliest it can be at its pose and the latest it must leave. Two periods
// (one for the arrival, one for the departure) while the occupancy allows, else one; either alone when only one half
// of the turnaround is shown.
function layout({aStart, bEnd, arrives, departs, holdA, holdB, rise, gapNeed}) {
  if (bEnd - aStart < 2 * rise + MIN_HOLD_S) return [];
  if (arrives && departs) {
    const free = bEnd - aStart - gapNeed - 4 * rise, k = Math.min(1, free / (holdA + holdB));
    if (k >= MIN_SCALE) return [[aStart, aStart + 2 * rise + k * holdA], [bEnd - 2 * rise - k * holdB, bEnd]];
    return [[aStart, bEnd]];
  }
  if (arrives) return [[aStart, Math.min(bEnd, aStart + 2 * rise + holdA)]];
  return [[Math.max(aStart, bEnd - 2 * rise - holdB), bEnd]];
}

function homeOf(record) {
  if (!record || !finite(record.x, record.z)) return null;
  return {x: record.x, z: record.z, heading: wrap((Number.isFinite(record.heading) ? record.heading : 0) * radians),
    carts: Number.isFinite(record.carts) ? Math.max(1, Math.round(record.carts)) : DEFAULT_CARTS};
}

function staticActor(kind, home, note) {
  return {kind, carts: home.carts, home, events: [], windows: [], pieces: withRests([], home), raise: [], rise: 0, sill: 0,
    note: note ?? null, priority: PRIORITY[kind]};
}

// Rebuild an actor's pieces and raise windows from its events. An event is a leg placed on the clock: an `into` leg ends
// at `t` (the vehicle is at its pose), an `out` leg starts at `t`. `shift` (seconds, negative: earlier) is what the
// conflict pass adds; an event tied to a work window (`ref` [index, edge]) moves that window's edge with it.
function assemble(actor) {
  const pieces = [];
  actor.raise = actor.windows.map(w => w.slice());
  actor.events.forEach((e, index) => {
    const t = e.t + e.shift;
    for (const p of place(e.leg, e.into ? t - e.leg.duration : t)) { p.event = index; pieces.push(p); }
    if (e.ref) actor.raise[e.ref[0]][e.ref[1]] += e.shift;
  });
  actor.pieces = withRests(pieces, actor.home);
  return actor;
}

// An assembled actor is acceptable when its legs do not overlap, none starts before the aircraft stops, and every
// work window is still long enough for the lift.
function acceptable(actor) {
  let end = -Infinity;
  for (const p of actor.pieces) {
    if (p.type === 'rest') continue;
    if (p.t0 < end - 1e-9 || p.t0 < actor.earliest || p.t1 > actor.latest) return false;
    end = p.t1;
  }
  return actor.raise.every(w => w[1] - w[0] >= 2 * actor.rise + 2);
}

function planActor(kind, ctx, record) {
  const home = homeOf(record);
  if (!home) return null;
  const {frame, st, S, hi, arrives, departs, seed, id} = ctx;
  const carts = home.carts;
  const pose = servicePose(kind, st, carts);
  const stay = note => staticActor(kind, home, note);
  if (!pose) return stay('no station');
  if (!clearOfAircraft(kind, frame, st, pose, carts)) return stay('service pose overlaps the aircraft');
  const legs = legsFor(kind, frame, st, pose, home, carts);
  const delay = DELAY_S[kind] * (1 + JITTER * noise(seed, id, kind, 'delay'));
  const scale = noise(seed, id, kind, 'hold') * HOLD_JITTER + 1;
  const [holdA, holdB] = (HOLD_S[kind] ?? [0, 0]).map(h => h * scale);
  const rise = RISE_S[kind] ?? 0;
  const atPose = legs.distance < HOME_EPSILON_M;
  const tIn = atPose ? 0 : legs.into.duration, tOut = atPose ? 0 : legs.out.duration;
  const aStart = S + delay + tIn, bEnd = hi - tOut - LEAVE_SLACK_S;
  const actor = staticActor(kind, home, null);
  actor.rise = rise;
  actor.sill = kind === 'stairs' ? st.door1.sill : kind === 'beltloader' ? st.holdAft?.sill ?? 0 : 0;
  actor.earliest = S + 2; actor.latest = hi;
  const go = (leg, t, into, ref = null) => actor.events.push({leg, t, into, ref, shift: 0});
  if (kind === 'gpu') {
    if (bEnd - aStart < MIN_HOLD_S) return stay('occupancy too short');
    if (!atPose) { go(legs.into, aStart, true); go(legs.out, bEnd, false); }
  } else if (kind === 'stairs') {
    const windows = layout({aStart, bEnd, arrives, departs, holdA, holdB, rise, gapNeed: tIn + tOut + SESSION_GAP_S});
    if (!windows.length) return stay('occupancy too short');
    actor.windows = windows;
    windows.forEach((w, i) => { if (!atPose) { go(legs.into, w[0], true, [i, 0]); go(legs.out, w[1], false, [i, 1]); } });
  } else if (kind === 'beltloader') {
    const windows = layout({aStart, bEnd, arrives, departs, holdA, holdB, rise, gapNeed: 2 * rise + SESSION_GAP_S});
    if (!windows.length) return stay('occupancy too short');
    actor.windows = windows;
    if (!atPose) { go(legs.into, aStart, true, [0, 0]); go(legs.out, bEnd, false, [windows.length - 1, 1]); }
  } else if (kind === 'baggage') {
    if (atPose) return stay('home at the service pose');
    // Between the unloading and the loading the train drives to the baggage hall and back.
    const hallLocal = [pose.T[0] - pose.approach, Math.sign(pose.T[1]) * (st.span / 2 + HALL_DISTANCE_M)];
    const hallWorld = frame.world(hallLocal[0], hallLocal[1]);
    const hall = {x: hallWorld[0], z: hallWorld[1], heading: bearing(hallWorld[0] - legs.A[0], hallWorld[1] - legs.A[1]), carts};
    const trip = legsFor(kind, frame, st, pose, hall, carts);
    const windows = layout({aStart, bEnd, arrives, departs, holdA, holdB, rise: 0,
      gapNeed: trip.into.duration + trip.out.duration + HALL_MIN_S});
    if (!windows.length) return stay('occupancy too short');
    go(legs.into, windows[0][0], true);
    if (windows.length === 2) {
      go(trip.out, windows[0][1], false);
      go(trip.into, windows[1][0], true);
    }
    go(legs.out, windows.at(-1)[1], false);
  }
  return assemble(actor);
}

// The pushback tug: it drives to the nose before `end`, is carried by the aircraft's own pose during the pushback,
// then drives home from wherever the aircraft left it.
function planTug(ctx, record, pushback) {
  const home = homeOf(record);
  if (!home) return null;
  const {frame, st, E, seed, id} = ctx;
  const pose = servicePose('tug', st, 0);
  const actor = staticActor('tug', home, null);
  if (!clearOfAircraft('tug', frame, st, pose, 0)) { actor.note = 'service pose overlaps the aircraft'; return actor; }
  const legs = legsFor('tug', frame, st, pose, home, 0);
  const ready = TUG_READY_S * (1 + 0.2 * noise(seed, id, 'tug', 'ready'));
  if (E - ready - legs.into.duration < ctx.S + 2) { actor.note = 'occupancy too short'; return actor; }
  Object.assign(actor, {pose, towFront: pose.T[0], pushStart: E, pushEnd: E + pushback, attached: true,
    outReady: false, outFor: null, outPieces: null, earliest: ctx.S + 2, latest: Infinity});
  actor.events.push({leg: legs.into, t: E - ready, into: true, ref: null, shift: 0});
  return assemble(actor);
}

// The tug's way home from the aircraft pose at the end of the pushback, built once for that pose.
// The aircraft pose at `pushEnd` is constant for a plan and a sampler, so it is built once (cached by a flag and the
// sampler's identity, no key string per sample).
function tugOut(plan, actor, aircraft) {
  if (actor.outReady && actor.outFor === aircraft) return actor.outPieces;
  const craft = aircraftPose(plan, aircraft, actor.pushEnd, craftScratch);
  const frame = makeFrame(...noseGearWorld(plan.st, craft), craft.heading);
  const legs = legsFor('tug', frame, plan.st, actor.pose, actor.home, 0);
  actor.outReady = true; actor.outFor = aircraft;
  actor.outPieces = withRests(place(legs.out, actor.pushEnd), {x: legs.T[0], z: legs.T[1], heading: legs.heading});
  return actor.outPieces;
}
function noseGearWorld(st, craft) {
  return [craft.x + Math.sin(craft.heading) * st.noseOffset, craft.z - Math.cos(craft.heading) * st.noseOffset];
}

// ---------------------------------------------------------------------------------------------- conflicts
// Vehicles of one stand must never overlap. The home slots are clear of each other and the service poses are clear
// of each other, but two vehicles can meet on the way. The pass samples the plan every CHECK_STEP_S, and for the first
// conflict tries to move the lower-priority mover's leg earlier or later in steps (within the earliest start and the
// home deadline), keeping a shift only if it lowers the number of conflicting samples. A mover that cannot be separated stays at home.
const CHECK_STEP_S = 0.5;
const PRIORITY = {baggage: 0, beltloader: 1, stairs: 2, gpu: 3, tug: 4};
const SHIFTS_S = [2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96];
const MAX_PASSES = 40;

function boundOf(p, out) {
  const {length, width, shift} = sizeOf(p.kind, p.carts);
  out[0] = p.x + Math.sin(p.heading) * shift; out[1] = p.z - Math.cos(p.heading) * shift;
  out[2] = Math.hypot(length, width) / 2;
}
// {count, time, a, b}: the number of conflicting samples and the first conflict, sampled while some vehicle is moving.
function scanConflicts(plan, limit) {
  const result = {count: 0, time: NaN, a: -1, b: -1};
  if (plan.actors.length < 2) return result;
  const spans = [];
  for (const a of plan.actors) for (const p of a.pieces) if (p.type !== 'rest') spans.push([p.t0, Math.min(p.t1, limit)]);
  spans.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const s of spans) {
    if (s[1] <= s[0]) continue;
    if (merged.length && s[0] <= merged.at(-1)[1]) merged.at(-1)[1] = Math.max(merged.at(-1)[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  const out = [], bounds = plan.actors.map(() => [0, 0, 0]);
  for (const [lo, hi] of merged) {
    for (let t = lo; t <= hi; t += CHECK_STEP_S) {
      sampleTurnaround(plan, t, out, null);
      for (let i = 0; i < out.length; i++) boundOf(out[i], bounds[i]);
      let hit = false;
      for (let i = 0; i < out.length && !hit; i++) {
        for (let j = i + 1; j < out.length; j++) {
          const dx = bounds[i][0] - bounds[j][0], dz = bounds[i][1] - bounds[j][1], r = bounds[i][2] + bounds[j][2];
          if (dx * dx + dz * dz >= r * r || !footprintsOverlap(footprintOf(out[i]), footprintOf(out[j]))) continue;
          hit = true;
          if (result.count === 0) { result.time = t; result.a = i; result.b = j; }
          break;
        }
      }
      if (hit) result.count++;
    }
  }
  return result;
}
const footprintOf = p => vehicleFootprint(p.kind, p.x, p.z, p.heading, p.carts);

function settle(plan) {
  const movers = plan.actors.filter(a => a.events.length);
  if (movers.length < 1 || plan.actors.length < 2) return;
  let state = scanConflicts(plan, plan.end);
  for (let pass = 0; pass < MAX_PASSES && state.count > 0; pass++) {
    const involved = [plan.actors[state.a], plan.actors[state.b]].filter(a => a.events.length)
      .sort((a, b) => a.priority - b.priority);
    let improved = false;
    for (const actor of involved) {
      const piece = findPiece(actor.pieces, state.time);
      if (piece.type === 'rest' || piece.event === undefined) continue;
      const event = actor.events[piece.event];
      const kept = event.shift;
      for (const step of SHIFTS_S.flatMap(s => [-s, s])) {
        event.shift = kept + step;
        assemble(actor);
        if (acceptable(actor)) {
          const next = scanConflicts(plan, plan.end);
          if (next.count < state.count) { state = next; improved = true; break; }
        }
      }
      if (!improved) { event.shift = kept; assemble(actor); }
      if (improved) break;
    }
    if (!improved) {
      // Nothing separates them: the mover that gives way stays at its home.
      const give = involved.find(a => a.events.length && a.kind !== 'tug') ?? involved[0];
      if (!give) break;
      give.events.length = 0; give.windows = [];
      give.note = 'conflict: stays at home';
      assemble(give);
      state = scanConflicts(plan, plan.end);
    }
  }
}

// ---------------------------------------------------------------------------------------------- jet bridge
function planBridge(ctx, record) {
  const {frame, st, S, hi, seed, id} = ctx;
  if (!record || !Array.isArray(record.rotunda) || !Array.isArray(record.cab) || !finite(...record.rotunda, ...record.cab)) return null;
  const R = record.rotunda, C = record.cab;
  const mapped = {yaw: bearing(C[0] - R[0], C[1] - R[1]), length: dist(R, C)};
  const bridge = {object: record.object ?? null, rotunda: R, mapped, docks: false, dockStart: NaN, undockStart: NaN,
    dock: null, sill: st.door1.sill, reason: null};
  if (st.integralStairs) { bridge.reason = 'integral stairs'; return bridge; }
  const door = frame.world(st.door1.f, st.door1.l);
  const target = {yaw: bearing(door[0] - R[0], door[1] - R[1]), length: dist(R, door)};
  if (target.length < BRIDGE_MIN_M || target.length > BRIDGE_MAX_M) { bridge.reason = 'door out of range'; return bridge; }
  if (Math.abs(target.length - mapped.length) > BRIDGE_LENGTH_TOLERANCE_M) { bridge.reason = 'length tolerance'; return bridge; }
  if (Math.abs(wrap(target.yaw - mapped.yaw)) > BRIDGE_ANGLE_TOLERANCE_RAD) { bridge.reason = 'angle tolerance'; return bridge; }
  bridge.dock = target;
  // The sweep must not enter the aircraft before the docking itself.
  const rects = obstacleRects(st).slice(0, 3).map(r => inflate(r, BRIDGE_GUARD_M));
  for (let i = 0; i <= 60; i++) {
    const g = bridgeGeometry(bridge, i / 60);
    const tip = [R[0] + g.length * Math.sin(g.yaw), R[1] - g.length * Math.cos(g.yaw)];
    if (dist(tip, door) < 3 * BRIDGE_GUARD_M) continue;      // the last metre is the docking itself
    const end = frame.local(tip[0], tip[1]);
    const mid = frame.local(R[0] + g.length * .5 * Math.sin(g.yaw), R[1] - g.length * .5 * Math.cos(g.yaw));
    if (rects.some(r => inside(r, end) || inside(r, mid))) { bridge.dock = null; bridge.reason = 'sweep enters the aircraft'; return bridge; }
  }
  const delay = DELAY_S.bridge * (1 + JITTER * noise(seed, id, 'bridge', 'delay'));
  const dockStart = S + delay, undockStart = hi - BRIDGE_DOCK_S;
  if (undockStart - (dockStart + BRIDGE_DOCK_S) < MIN_HOLD_S) { bridge.dock = null; bridge.reason = 'occupancy too short'; return bridge; }
  bridge.docks = true; bridge.dockStart = dockStart; bridge.undockStart = undockStart;
  return bridge;
}

// Yaw and length for the dock progress p in 0..1: telescope to the shorter of the two lengths, swing, telescope out.
function bridgeGeometry(bridge, p, out = {}) {
  const {mapped, dock} = bridge;
  if (!dock) { out.yaw = mapped.yaw; out.length = mapped.length; return out; }
  const short = Math.min(mapped.length, dock.length);
  const a = ease(p * 3), b = ease(p * 3 - 1), c = ease(p * 3 - 2);
  out.yaw = mapped.yaw + wrap(dock.yaw - mapped.yaw) * b;
  out.length = p < 1 / 3 ? mapped.length + (short - mapped.length) * a
    : p < 2 / 3 ? short : short + (dock.length - short) * c;
  return out;
}
function bridgeProgress(bridge, t) {
  if (!bridge.docks) return 0;
  return ease((t - bridge.dockStart) / BRIDGE_DOCK_S) * (1 - ease((t - bridge.undockStart) / BRIDGE_DOCK_S));
}

// ---------------------------------------------------------------------------------------------- props, people, status
// Everything below is built once per plan, after the conflict pass, and only read while sampling.
const emptyPeople = () => ({marshal: null, crew: [], passengers: []});

// A prop is {kind: 'chock'|'cone', x, z, heading, from, to} in world metres, radians and seconds of the day. A chock's
// heading is the way its sloped face points: towards the wheel it holds (the chock ahead of a wheel faces aft).
function planChocks(plan, af, from, to) {
  const {frame, st} = plan, props = [];
  const add = (f, l, off) => {
    for (const sign of [1, -1]) {
      const [x, z] = frame.world(f + sign * off, l);
      props.push({kind: 'chock', x, z, heading: wrap(frame.h + (sign > 0 ? Math.PI : 0)), from, to});
    }
  };
  add(0, 0, CHOCK_NOSE_OFFSET_M);
  if (Number.isFinite(af.mainGear) && Number.isFinite(af.track)) {
    const f = st.nose - af.mainGear * st.length;
    for (const l of [af.track / 2, -af.track / 2]) add(f, l, CHOCK_MAIN_OFFSET_M);
  }
  return props;
}

// Cone stations in the aircraft frame, in priority order: wingtips, nose, then by size class the tail or the tailplane tips
// (class C), or the tail and both engines (class D and up): 4, 5 and 6 cones. A station lists a few nudges ([df, dl]
// metres) tried in order when a vehicle would cross the first spot.
function coneStations(st, af, sizeClass) {
  const wing = st.span / 2 + CONE_WINGTIP_M, tipF = st.nose - TIP_CHORD_FRACTION * st.length;
  const along = (sign = 1) => [[0, 0], [3, 0], [-3, 0], [0, sign * 4], [0, sign * 8], [3, sign * 4], [-3, sign * 4]];
  const out = (sign, d) => [[0, 0], [0, sign * d], [0, sign * 2 * d], [2, sign * d], [-2, sign * d]];
  const list = [{p: [tipF, wing], alt: along(1)}, {p: [tipF, -wing], alt: along(-1)},
    {p: [st.nose + CONE_NOSE_AHEAD_M, CONE_NOSE_SIDE_M], alt: out(1, 1.5)}];
  const tail = {p: [st.tail - CONE_TAIL_BACK_M, 0], alt: [[0, 0], [-2, 0], [-4, 0], [0, 2], [0, -2]]};
  const tipTail = (st.tailplane.f0 + st.tailplane.f1) / 2, tailHalf = st.tailplane.half + CONE_TAILPLANE_M;
  if (sizeClass === 'B') list.push(tail);
  else if (sizeClass === 'D' || sizeClass === 'E' || sizeClass === 'F') {
    list.push(tail);
    if (af.engines >= 2 && Number.isFinite(af.engineStation) && Number.isFinite(af.engineOffset)) {
      const f = st.nose - af.engineStation * st.length - ENGINE_LENGTH_PER_DIAMETER * af.engineDiameter - CONE_ENGINE_BEHIND_M;
      const l = af.engineOffset + af.engineDiameter / 2 + CONE_ENGINE_BEHIND_M;
      list.push({p: [f, l], alt: along(1)}, {p: [f, -l], alt: along(-1)});
    }
  } else list.push({p: [tipTail, tailHalf], alt: out(1, 1.5)}, {p: [tipTail, -tailHalf], alt: out(-1, 1.5)});
  return list;
}

// Does a vehicle at `pose` cover the world point (x, z) with `margin` metres to spare?
function covers(pose, x, z, margin) {
  const {length, width, shift} = sizeOf(pose.kind, pose.carts), s = Math.sin(pose.heading), c = Math.cos(pose.heading);
  const dx = x - (pose.x + s * shift), dz = z - (pose.z - c * shift);
  return Math.abs(dx * s - dz * c) < length / 2 + margin && Math.abs(dx * c + dz * s) < width / 2 + margin;
}

// Keep, for every station, the first candidate spot that no vehicle passes over (or rests on) between `from` and `to`; a
// station with no free spot loses its cone. The vehicles stand still between moves, so the sampling is 0.5 s while
// something drives plus the edges of each move.
function surviving(plan, stations, from, to) {
  const times = [from, to];
  for (const a of plan.actors) for (const p of a.pieces) {
    if (p.type === 'rest') continue;
    const lo = Math.max(from, p.t0), hi = Math.min(to, p.t1);
    if (hi < lo) continue;
    for (let t = lo; t < hi; t += CHECK_STEP_S) times.push(t);
    times.push(lo, hi);
  }
  const spots = stations.map(s => s.alt.map(([df, dl]) => {
    const [x, z] = plan.frame.world(s.p[0] + df, s.p[1] + dl);
    return {x, z, hit: false};
  })), out = [];
  for (const t of times) {
    sampleTurnaround(plan, t, out, null);
    for (const list of spots) for (const spot of list) {
      if (!spot.hit && out.some(p => covers(p, spot.x, spot.z, CONE_CLEAR_M))) spot.hit = true;
    }
  }
  const cones = [];
  for (const list of spots) {
    const free = list.find(s => !s.hit);
    if (free) cones.push({kind: 'cone', x: free.x, z: free.z, heading: plan.frame.h, from, to});
  }
  return cones;
}

// The work periods of a lifting vehicle, split into the arrival's and the departure's: {arr, dep} of [from, to] or null.
function splitWindows(windows, arrives, departs, fraction) {
  const none = {arr: null, dep: null};
  if (!windows.length) return none;
  if (windows.length >= 2) return {arr: windows[0], dep: windows.at(-1)};
  const w = windows[0];
  if (arrives && departs) { const mid = w[0] + fraction * (w[1] - w[0]); return {arr: [w[0], mid], dep: [mid, w[1]]}; }
  return arrives ? {arr: w, dep: null} : {arr: null, dep: w};
}

// The spot of a crew member beside a vehicle at its service pose, on the side farther from the aircraft, facing it.
function crewSpot(plan, kind, carts, from, to, at) {
  const {frame, st} = plan, pose = servicePose(kind, st, carts);
  if (!pose) return null;
  const [vl, vw] = kind === 'baggage' ? [0, SIZE.cart[1]] : SIZE[kind];
  const T = frame.world(pose.T[0], pose.T[1]), hv = frame.h + pose.yaw, s = Math.sin(hv), c = Math.cos(hv);
  const lat = vw / 2 + CREW_SIDE_M;
  let best = null, bestGap = -1;
  for (const sign of [1, -1]) {
    const p = [T[0] + sign * lat * c, T[1] + sign * lat * s];
    const q = frame.local(p[0], p[1]);
    const gap = Math.min(...obstacleRects(st).slice(0, 3).map(r => gapTo(r, q)));
    if (gap > bestGap) { best = p; bestGap = gap; }
  }
  return {x: best[0], z: best[1], heading: wrap(bearing(T[0] - best[0], T[1] - best[1])), from, to, at};
}

function planPeople(plan, ctx) {
  const {frame, st, S, E, arrives, departs} = ctx, people = emptyPeople();
  if (arrives && !plan.bridge) {
    const [x, z] = frame.world(st.nose + MARSHAL_AHEAD_M, 0);
    people.marshal = {x, z, heading: wrap(frame.h + Math.PI), from: S - MARSHAL_LEAD_S, to: S + CHOCKS_ON_S};
  }
  const stairsServe = plan.actors.find(a => a.kind === 'stairs' && a.windows.length);
  for (const a of plan.actors) {
    const add = (from, to, at) => { const spot = crewSpot(plan, a.kind, a.carts, from, to, at); if (spot) people.crew.push(spot); };
    if (a.kind === 'gpu' && a.events.length >= 2) {
      const [e0, e1] = [a.events[0], a.events.at(-1)];
      add(e0.t + e0.shift, e1.t + e1.shift, 'gpu');
    } else if (a.kind === 'stairs' || a.kind === 'beltloader') {
      for (const w of a.raise) add(w[0], w[1], a.kind);
    } else if (a.kind === 'tug' && a.events.length) add(a.events[0].t + a.events[0].shift, a.pushStart, 'tug');
  }
  // Passengers walk door 1 -> down the stairs -> a point beside the stairs' foot, only at a remote stand with stairs.
  if (stairsServe && !plan.bridge?.docks) {
    const half = st.fuselage / 2, f = st.door1.f;
    const foot = half + STAIRS_GAP_M + SIZE.stairs[0] + STAIRS_FOOT_OUT_M;
    const down = [[f, half + 0.3], [f, half + STAIRS_GAP_M + SIZE.stairs[0] * 0.5], [f, half + STAIRS_GAP_M + SIZE.stairs[0]],
      [f + STAIRS_FOOT_BESIDE_M, foot]].map(p => frame.world(p[0], p[1]));
    const {arr, dep} = splitWindows(stairsServe.raise, arrives, departs, HOLD_S.stairs[0] / (HOLD_S.stairs[0] + HOLD_S.stairs[1]));
    const rise = stairsServe.rise;
    if (arr) people.passengers.push({path: down, from: arr[0] + rise, to: arr[1] - rise, direction: 'off'});
    if (dep) people.passengers.push({path: down.slice().reverse(), from: dep[0] + rise, to: dep[1] - rise, direction: 'on'});
  }
  return people;
}

// The status periods in priority order, and the span in which the stand is being worked.
function planPhases(plan, ctx, tugReady) {
  const {S, E, arrives, departs} = ctx, phases = [], work = [];
  const push = (label, w) => { if (w && w[1] > w[0]) { phases.push({label, from: w[0], to: w[1]}); work.push(w); } };
  if (departs) {
    phases.push({label: 'Pushback', from: E, to: E + plan.pushSeconds});
    phases.push({label: 'Ready for pushback', from: tugReady, to: E});
  }
  const b = plan.bridge;
  let people;
  if (b?.docks) people = splitWindows([[b.dockStart + BRIDGE_DOCK_S, b.undockStart]], arrives, departs,
    HOLD_S.stairs[0] / (HOLD_S.stairs[0] + HOLD_S.stairs[1]));
  else {
    const stairs = plan.actors.find(a => a.kind === 'stairs');
    people = splitWindows(stairs?.raise ?? [], arrives, departs, HOLD_S.stairs[0] / (HOLD_S.stairs[0] + HOLD_S.stairs[1]));
  }
  const belt = plan.actors.find(a => a.kind === 'beltloader');
  const bags = splitWindows(belt?.raise ?? [], arrives, departs, 0.5);
  push('Deplaning', people.arr); push('Boarding', people.dep);
  push('Unloading bags', bags.arr); push('Loading bags', bags.dep);
  const gpu = plan.actors.find(a => a.kind === 'gpu');
  if (gpu?.events.length >= 2) work.push([gpu.events[0].t + gpu.events[0].shift, gpu.events.at(-1).t + gpu.events.at(-1).shift]);
  const order = ['Pushback', 'Ready for pushback', 'Deplaning', 'Boarding', 'Unloading bags', 'Loading bags'];
  phases.sort((x, y) => order.indexOf(x.label) - order.indexOf(y.label));
  const from = work.length ? Math.min(...work.map(w => w[0])) : NaN, to = work.length ? Math.max(...work.map(w => w[1])) : NaN;
  return {phases, servicing: [from, departs ? E : to], occupancyEnd: departs ? E + plan.pushSeconds : E};
}

function decorate(plan, ctx, af) {
  const {S, E, hi, departs} = ctx;
  plan.arrives = ctx.arrives; plan.departs = departs;
  plan.props = []; plan.people = emptyPeople();
  plan.status = {phases: [], servicing: [NaN, NaN], occupancyEnd: NaN};
  if (!plan.active) return;
  const tug = plan.actors.find(a => a.kind === 'tug');
  const tugReady = tug?.events.length ? tug.events[0].t + tug.events[0].shift : E - TUG_READY_S;
  plan.status = planPhases(plan, ctx, tugReady);
  plan.people = planPeople(plan, ctx);
  const chocksFrom = S + CHOCKS_ON_S, chocksTo = departs ? tugReady - CHOCKS_OFF_BEFORE_TUG_S : E;
  if (chocksTo - chocksFrom >= MIN_PROP_S) plan.props.push(...planChocks(plan, af, chocksFrom, chocksTo));
  let leave = hi;
  for (const a of plan.actors) {
    if (a.kind === 'tug') continue;
    const outs = a.events.filter(e => !e.into);
    if (outs.length) leave = Math.min(leave, outs.at(-1).t + outs.at(-1).shift);
  }
  const conesFrom = S + CONES_ON_S, conesTo = leave - CONES_OFF_BEFORE_LEAVE_S;
  if (conesTo - conesFrom >= MIN_PROP_S) {
    plan.props.push(...surviving(plan, coneStations(plan.st, af, ctx.sizeClass), conesFrom, conesTo));
  }
}

// One short label for the flight card, or null outside the occupancy (the aircraft on the stand until `end`, and the pushback).
export function turnaroundStatus(plan, t) {
  const st = plan?.status;
  if (!plan?.active || !st || !(t >= plan.start) || !(t < st.occupancyEnd)) return null;
  for (const p of st.phases) if (t >= p.from && t < p.to) return p.label;
  return t >= st.servicing[0] && t <= st.servicing[1] ? 'Servicing' : 'On stand';
}

// ---------------------------------------------------------------------------------------------- the plan
function emptyPlan(input, reason) {
  return {active: false, reason, start: input.start ?? NaN, end: input.end ?? NaN, stand: input.stand?.id ?? null,
    actors: [], bridge: null, suppressed: [], notes: [], props: [], people: emptyPeople(), arrives: input.arrives !== false,
    departs: input.departs !== false, status: {phases: [], servicing: [NaN, NaN], occupancyEnd: NaN}};
}

// input: {start, end, arrives, departs, pushback: {seconds, length}, type | airframe, sizeClass,
//   stand: {id, stop: [x, z], heading_deg, bridge}, service: {home: {stairs, beltloader, baggage, gpu, tug}, bridge}, seed}
// Times are seconds of the day: `start` the aircraft stops on the stand, `end` its pushback starts. A non-finite
// start or end plans an idle stand (every actor at its home, the bridge as mapped).
export function planTurnaround(input) {
  const stand = input?.stand, service = input?.service;
  if (!stand || !service || input.sizeClass === 'A' || !Array.isArray(stand.stop) || !finite(stand.stop[0], stand.stop[1], stand.heading_deg)) {
    return emptyPlan(input ?? {}, !service ? 'no service record' : input?.sizeClass === 'A' ? 'class A stand' : 'no stand');
  }
  const st = airframeStations(input.airframe ?? input.type);
  const h = stand.heading_deg * radians;
  // The nose-wheel stop is the frame origin: ahead = along the heading, as flight-ground.js poses the aircraft.
  const frame = makeFrame(stand.stop[0], stand.stop[1], h);
  const idle = !finite(input.start, input.end) || !(input.end > input.start);
  const S = input.start, E = input.end;
  const arrives = input.arrives !== false, departs = input.departs !== false;
  const pushSeconds = Number.isFinite(input.pushback?.seconds) ? input.pushback.seconds
    : Number.isFinite(input.pushback?.length) ? input.pushback.length / 1.6 + 8 : PUSHBACK_DEFAULT_S;
  const ctx = {frame, st, S, E, hi: E - HOME_MARGIN_S, arrives, departs, seed: input.seed ?? 0, id: String(stand.id ?? ''),
    sizeClass: typeof input.sizeClass === 'string' ? input.sizeClass : null};
  const homes = service.home ?? {};
  const actors = [], suppressed = [], notes = [];
  let bridge = null;
  if (service.bridge && stand.bridge !== false) {
    bridge = planBridge(idle ? {...ctx, S: 0, hi: 1e9} : ctx, service.bridge);
    if (bridge && idle) bridge.docks = false;
    else if (bridge?.reason) notes.push('bridge: ' + bridge.reason);
  }
  for (const kind of ['gpu', 'stairs', 'beltloader', 'baggage', 'tug']) {
    const record = homes[kind];
    const home = homeOf(record);
    if (!home) continue;
    if (kind === 'stairs' && st.integralStairs) { suppressed.push('stairs'); continue; }
    let actor;
    if (idle) actor = staticActor(kind, home, 'idle');
    else if (kind === 'stairs' && bridge?.docks) actor = staticActor(kind, home, 'jet bridge in use');
    else if (kind === 'tug') actor = departs ? planTug(ctx, record, pushSeconds) : staticActor(kind, home, 'no departure shown');
    else actor = planActor(kind, ctx, record);
    if (!actor) continue;
    if (actor.note && actor.note !== 'idle') notes.push(kind + ': ' + actor.note);
    actors.push(actor);
  }
  const plan = {active: !idle, start: S, end: E, stand: stand.id ?? null, type: st.type, st, frame,
    integralStairs: st.integralStairs, actors, bridge, suppressed, notes, pushSeconds};
  if (!idle) {
    settle(plan);
    for (const a of actors) if (a.note && !notes.some(n => n.startsWith(a.kind + ':'))) notes.push(a.kind + ': ' + a.note);
  }
  decorate(plan, ctx, resolveAirframe(input.airframe ?? input.type));
  return plan;
}

// ---------------------------------------------------------------------------------------------- sampling
const scratch = {};
const craftScratch = {};

// Fill `out` (a reusable array) with one pose per actor: {kind, x, z, heading (radians), carts, moving, beacon,
// raise (0..1, stairs or belt lifted to the door), tow (0..1, the tow bar of a tug that is attached)}, and `out.bridge` with {object, yaw, length, docked, sill} or null.
// `aircraft(t, pose)` is optional: it fills {x, z, heading} with the aircraft's fuselage-centre pose at t, as the
// ground path of the flight service does, and carries the tug through the pushback and fixes where it drives home
// from; without it the aircraft is taken to stay where it parked.
export function sampleTurnaround(plan, t, out = [], aircraft = null) {
  const actors = plan.actors;
  out.length = actors.length;
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i];
    const o = out[i] ?? (out[i] = {kind: a.kind, x: 0, z: 0, heading: 0, carts: 0, moving: false, beacon: false, raise: 0, tow: 0});
    o.kind = a.kind; o.carts = a.kind === 'baggage' ? a.carts : 0; o.raise = 0; o.tow = 0;
    if (a.kind === 'tug' && a.attached && t >= a.pushStart) {
      if (t < a.pushEnd) { tugCarried(plan, a, t, aircraft, o); }
      else {
        pieceState(findPiece(tugOut(plan, a, aircraft), t), t, o);
      }
    } else pieceState(findPiece(a.pieces, t), t, o);
    o.heading = wrap(o.heading);
    if (a.kind === 'tug' && a.attached && a.events.length) {      // the tow bar: out of the tug when it stops at the nose, back in when it lets go
      const e = a.events[0], arrived = e.t + e.shift + e.leg.duration;
      o.tow = ease((t - arrived) / TOW_BAR_S) * (1 - ease((t - a.pushEnd) / TOW_BAR_S));
    }
    if (a.raise.length) {
      let r = 0;
      for (const [t0, t1] of a.raise) r = Math.max(r, ease((t - t0) / a.rise) * (1 - ease((t - (t1 - a.rise)) / a.rise)));
      o.raise = r;
    }
  }
  const b = plan.bridge;
  if (b) {
    const g = bridgeGeometry(b, bridgeProgress(b, t), scratch);
    const o = out.bridge ?? (out.bridge = {object: null, yaw: 0, length: 0, docked: false, sill: 0});
    o.object = b.object; o.yaw = g.yaw; o.length = g.length; o.sill = b.sill;
    o.docked = b.docks && t >= b.dockStart + BRIDGE_DOCK_S && t <= b.undockStart;
  } else out.bridge = null;
  return out;
}

// The aircraft's fuselage-centre pose at `t` from the caller's sampler (its return value is ignored: the flight
// service's sampler returns the movement, not the pose), or the parked pose without one.
function aircraftPose(plan, aircraft, t, pose) {
  if (aircraft) {
    pose.x = pose.z = pose.heading = NaN;
    aircraft(t, pose);
    if (finite(pose.x, pose.z, pose.heading)) return pose;
  }
  const {frame, st} = plan;
  const centre = frame.world(-st.noseOffset, 0);
  pose.x = centre[0]; pose.z = centre[1]; pose.heading = frame.h;
  return pose;
}

// While the pushback runs the tug sits ahead of the nose gear, facing the aircraft, wherever the aircraft is.
function tugCarried(plan, a, t, aircraft, o) {
  const craft = aircraftPose(plan, aircraft, t, craftScratch);
  const [gx, gz] = noseGearWorld(plan.st, craft);
  const h = craft.heading, s = Math.sin(h), c = Math.cos(h);
  o.x = gx + s * a.towFront; o.z = gz - c * a.towFront;
  o.heading = h + Math.PI;
  o.moving = !!aircraft; o.beacon = true;
}
