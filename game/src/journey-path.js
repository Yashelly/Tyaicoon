// SPDX-License-Identifier: GPL-3.0-or-later
import {flightAirframe, flightSpeeds} from './flight-speeds.js';
import {angleDelta, clamp, lineupRoute, mappedGeometry, radians, runwayAxis, smooth, taxiMotion} from './flight-taxi-motion.js';

const speeds = flightSpeeds('A320');
const frame = flightAirframe('A320');
const pivot = (frame.mainGear - .5) * frame.length;
const tau = 2 * Math.PI;
const slope = Math.tan(3 * radians);
const bankLimit = 19 * radians;
const headingOf = a => (a % tau + tau) % tau;
const progress = x => clamp(x, 0, 1);
const vector = heading => [Math.sin(heading), -Math.cos(heading)];
const mix = (a, b, t) => a + (b - a) * t;

function rayEdge(x, z, dx, dz, bounds) {
  if (!bounds) return Infinity;
  const [west, north, east, south] = bounds;
  const xDistance = Math.abs(dx) < 1e-8 ? Infinity : ((dx > 0 ? east : west) - x) / dx;
  const zDistance = Math.abs(dz) < 1e-8 ? Infinity : ((dz > 0 ? south : north) - z) / dz;
  return Math.max(0, Math.min(xDistance, zDistance));
}

// Construct both legs outward, then fly the arrival in reverse. Integrating a
// smooth heading change keeps the turn tangent to both straight segments.
function corridor(origin, heading, bearing, straightLength, bounds) {
  const turn = angleDelta(bearing - heading);
  const [dx, dz] = vector(heading), [bx, bz] = vector(bearing);
  const available = rayEdge(origin.x, origin.z, dx, dz, bounds);
  const straight = Math.min(straightLength, available * .5);
  const x = origin.x + dx * straight, z = origin.z + dz * straight;
  const count = 64;
  const points = [{x, z}];
  for (let i = 0; i < count; i++) {
    const [ux, uz] = vector(heading + turn * smooth((i + .5) / count));
    const previous = points[i];
    points.push({x: previous.x + ux / count, z: previous.z + uz / count});
  }
  let turnLength = Math.abs(turn) * 1450;
  if (bounds) {
    // Limit the curve before it reaches any side of the loaded map.
    for (const point of points)
      turnLength = Math.min(turnLength, rayEdge(x, z, point.x - x, point.z - z, bounds) * .96);
  }
  const last = points.at(-1), turnEnd = straight + turnLength;
  const endX = x + (last.x - x) * turnLength, endZ = z + (last.z - z) * turnLength;
  const beyond = bounds ? rayEdge(endX, endZ, bx, bz, bounds) : Math.max(700, 6500 - turnEnd);
  return {length: turnEnd + beyond, straight, turnEnd, sample(distance) {
    if (distance <= straight) return {x: origin.x + dx * distance, z: origin.z + dz * distance, heading, bank: 0};
    if (distance >= turnEnd) {
      return {x: endX + bx * (distance - turnEnd), z: endZ + bz * (distance - turnEnd), heading: bearing, bank: 0};
    }
    const u = (distance - straight) / turnLength;
    const i = Math.floor(u * count), w = u * count - i;
    const curvature = turn * 6 * u * (1 - u) / turnLength;
    return {
      x: x + (mix(points[i].x, points[i + 1].x, w) - x) * turnLength,
      z: z + (mix(points[i].z, points[i + 1].z, w) - z) * turnLength,
      heading: heading + turn * smooth(u),
      bank: bankLimit * Math.tanh(speeds.initialClimb ** 2 * curvature / (9.81 * bankLimit))
    };
  }};
}

function runwayCandidates(network, direction, bearing) {
  const outward = direction === 'arrival' ? Math.PI : 0;
  return (network.runways ?? []).flatMap(runway => runway.ends.map(end => {
    const heading = runwayAxis(runway, end);
    return {runway, end, heading, rank: Math.abs(angleDelta(bearing - heading - outward))};
  })).filter(({runway, end, heading}) => runway.width_m >= 30 &&
    runway.length_m - (end.displaced_m ?? 0) >= 1800 &&
    end.threshold?.length === 2 && end.threshold.every(Number.isFinite) && Number.isFinite(heading))
    .sort((a, b) => a.rank - b.rank || b.runway.length_m - a.runway.length_m);
}

function runwayGeometry(network, {runway, end, heading}) {
  const [cx, cz] = end.threshold;
  const [dx, dz] = vector(heading);
  const other = runway.ends.find(row => row !== end);
  const elevation = ({threshold: [x, z], elevation_m}) =>
    Number.isFinite(elevation_m) ? elevation_m : network.terrainHeight?.(x, z) ?? network.elevation_m ?? 0;
  const start = elevation(end), length = runway.length_m - (end.displaced_m ?? 0);
  const grade = other ? (elevation(other) - start) / length : 0;
  return {length, grade, ground: s => start + grade * clamp(s, 0, length),
    project: (x, z) => (x - cx) * dx + (z - cz) * dz,
    line: s => ({x: cx + dx * s, z: cz + dz * s, heading, bank: 0})};
}

function lineup(network, candidate, geometry) {
  const {runway, end, heading} = candidate;
  if (typeof network.poseAt === 'function') {
    const holds = (network.holds ?? []).filter(h => h.runway === runway.id && h.end === end.designator)
      .sort((a, b) => a.distance_m - b.distance_m);
    for (const hold of holds) {
      const entry = lineupRoute(network, runway, end, hold);
      if (!entry || entry.s > geometry.length - 1250) continue;
      const shape = mappedGeometry(network, entry.route, 0, entry.length, null, {...geometry.line(entry.s), heading});
      const motion = taxiMotion(shape, 0, entry.length, {speedLimit: 5, endSpeed: 4.5});
      return {s: entry.s, endSpeed: motion.endSpeed, sample: u => motion.sample(u * motion.duration, {})};
    }
  }
  const s = 48, endSpeed = 4.5;
  return {s, endSpeed, sample: u => ({...geometry.line(s * u ** 2), speed: endSpeed * u})};
}

function renderPose(p, ground, altitude, pitch, speed, phase, gear, out) {
  // Rotate around the main-wheel contact point, matching the normal flight path.
  const shift = pivot * (1 - Math.cos(pitch));
  const [dx, dz] = vector(p.heading);
  return Object.assign(out, {x: p.x - dx * shift, y: ground + altitude + pivot * Math.sin(pitch),
    z: p.z - dz * shift, heading: headingOf(p.heading), pitch, bank: p.bank ?? 0, speed, phase, gear,
    ground, beacon: true, nav: true, landing: phase !== 'outbound', strobe: phase !== 'lineup'});
}

// Elapsed-time compression starts at the displayed lift/flare speed and
// accelerates through the longer transits toward the edge of the city.
function airDistance(length, u, startRate) {
  const firstRate = Math.min(startRate, length);
  return firstRate * u + (length - firstRate) * u ** 2 * (2 - u);
}

function timeAtDistance(length, distance, startRate) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (airDistance(length, mid, startRate) < distance) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function departure(network, candidate, geometry, bearing, bounds) {
  const taxi = lineup(network, candidate, geometry);
  const rotate = speeds.rotation;
  const rotationTime = 2;
  const acceleration = Math.max(2, (rotate ** 2 - taxi.endSpeed ** 2) /
    (2 * (geometry.length - taxi.s - rotationTime * rotate - 50)));
  const rollTime = (rotate - taxi.endSpeed) / acceleration;
  const rollDistance = (taxi.endSpeed + rotate) * rollTime / 2;
  const liftS = taxi.s + rollDistance + rotationTime * rotate;
  const air = corridor(geometry.line(liftS), candidate.heading, bearing, 675, bounds);
  const duration = 9, roll = 2.55, lift = 5.45, airTime = duration - lift;
  const scale = (rollTime + rotationTime) / (lift - roll);
  const rotation = roll + rollTime / scale;
  const startRate = rotate * scale * airTime;
  const turn = lift + airTime * timeAtDistance(air.length, air.straight, startRate);
  const outbound = lift + airTime * timeAtDistance(air.length, air.turnEnd, startRate);
  return {duration, timeline: {lineup: 0, 'takeoff-roll': roll, rotation, climb: lift, turn, outbound},
    sample(time, out) {
      if (time < roll) {
        const p = taxi.sample(time / roll);
        return renderPose(p, geometry.ground(geometry.project(p.x, p.z)), 0, 0, p.speed, 'lineup', 1, out);
      }
      if (time < rotation) {
        const t = (time - roll) * scale, speed = taxi.endSpeed + acceleration * t;
        const s = taxi.s + (taxi.endSpeed + speed) * t / 2;
        return renderPose(geometry.line(s), geometry.ground(s), 0, 0, speed, 'takeoff-roll', 1, out);
      }
      if (time < lift) {
        const t = (time - rotation) * scale;
        const s = taxi.s + rollDistance + rotate * t;
        return renderPose(geometry.line(s), geometry.ground(s), 0, 7 * radians * smooth(t / rotationTime),
          rotate, 'rotation', 1, out);
      }
      const d = airDistance(air.length, (time - lift) / airTime, startRate);
      const p = air.sample(d);
      const altitude = 650 * (1 - Math.exp(-d / 5800)) * (1 - Math.exp(-d / 170));
      const pitch = radians * (7 + 4 * smooth(progress(d / 440)) - 8 * smooth(progress((d - 700) / 4200)));
      const phase = d <= air.straight ? 'climb' : d < air.turnEnd ? 'turn' : 'outbound';
      return renderPose(p, geometry.ground(geometry.project(p.x, p.z)), altitude, pitch,
        mix(rotate, speeds.climb, smooth(progress(d / 4100))), phase, 1 - smooth(progress((d - 150) / 400)), out);
    }};
}

function arrival(candidate, geometry, bearing, bounds) {
  const touchS = Math.min(290, geometry.length * .2);
  const flareDistance = 330, flareS = touchS - flareDistance;
  const rolloutDistance = Math.min(1060, (geometry.length - touchS) * .82);
  const air = corridor(geometry.line(flareS), candidate.heading + Math.PI, bearing, 880, bounds);
  const duration = 9, touchdown = 5.7, exitSpeed = 7;
  const scale = 2 * rolloutDistance / ((speeds.touchdown + exitSpeed) * (duration - touchdown));
  const flareSeconds = 2 * flareDistance / (speeds.approach + speeds.touchdown);
  const flare = touchdown - flareSeconds / scale;
  const startRate = flare * scale * speeds.approach;
  const turn = flare * (1 - timeAtDistance(air.length, air.turnEnd, startRate));
  const final = flare * (1 - timeAtDistance(air.length, air.straight, startRate));
  return {duration, timeline: {inbound: 0, approach: turn, final, flare, rollout: touchdown},
    sample(time, out) {
      if (time < flare) {
        const d = airDistance(air.length, 1 - time / flare, startRate);
        const p = air.sample(d);
        p.heading += Math.PI;
        p.bank *= -1;
        const phase = d <= air.straight ? 'final' : d < air.turnEnd ? 'approach' : 'inbound';
        const altitude = slope * (flareDistance + Math.min(d, air.straight) +
          6500 * (1 - Math.exp(-Math.max(0, d - air.straight) / 6500)));
        return renderPose(p, geometry.ground(geometry.project(p.x, p.z)), altitude, radians,
          speeds.approach, phase, 1 - smooth(progress((d - 1200) / 1200)), out);
      }
      if (time < touchdown) {
        const t = (time - flare) * scale;
        const speed = mix(speeds.approach, speeds.touchdown, t / flareSeconds);
        const distance = (speeds.approach + speed) * t / 2;
        const u = distance / flareDistance;
        const s = flareS + distance;
        const altitude = flareDistance * slope * (1 - u) ** 2 * (1 + u);
        return renderPose(geometry.line(s), geometry.ground(s), altitude, radians * (1 + 4 * smooth(u)),
          speed, 'flare', 1, out);
      }
      const u = (time - touchdown) / (duration - touchdown);
      const speed = mix(speeds.touchdown, exitSpeed, u);
      const s = touchS + (speeds.touchdown + speed) * (time - touchdown) * scale / 2;
      return renderPose(geometry.line(s), geometry.ground(s), 0, 5 * radians * (1 - smooth(progress(u * 3.9))),
        speed, 'rollout', 1, out);
    }};
}

// Times are cinematic seconds, while the returned pose follows the normal
// aircraft renderer convention (world metres, radians, fractional gear).
export function journeyPath(network, direction, bearing, options = {}) {
  if (!['departure', 'arrival'].includes(direction) || !Number.isFinite(bearing))
    throw new Error('Invalid journey direction or bearing');
  const bounds = options.bounds;
  const course = bearing * radians;
  const candidate = runwayCandidates(network, direction, course)[0];
  if (!candidate) throw new Error('Journey requires a usable runway');
  const geometry = runwayGeometry(network, candidate);
  const path = direction === 'departure'
    ? departure(network, candidate, geometry, course, bounds) : arrival(candidate, geometry, course, bounds);
  return {runway: candidate.end.designator, duration: path.duration, timeline: path.timeline,
    sample(elapsed, out = {}) {
      out.grade = geometry.grade;
      return path.sample(clamp(elapsed, 0, path.duration), out);
    }};
}
