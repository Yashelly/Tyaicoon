// SPDX-License-Identifier: GPL-3.0-or-later
// Estimated motion model. Speeds are representative still-air values in m/s,
// not aircraft performance data. All positions use scene metres, Y up.
const rad = Math.PI / 180;
const tau = 2 * Math.PI;
const slope = Math.tan(3 * rad);
// Synthetic eye is 14 m forward and 4.4 m above the model origin.
// Align the eye with the 1 m high PAPI at the aiming point during final.
const eyeOffset = 14 + (4.4-1)/slope;
const speeds = {
  A319: [72, 65, 72, 110], A320: [75, 68, 75, 115], A321: [77, 70, 78, 115],
  A319S: [72, 65, 72, 110], A320S: [75, 68, 75, 115], A321S: [77, 70, 78, 115],
  B738: [75, 68, 75, 115], B38M: [75, 68, 75, 115], BCS3: [72, 65, 72, 110],
  E190: [69, 62, 69, 105], E195: [71, 64, 71, 105], CRJ9: [70, 63, 70, 105],
  AT76: [58, 52, 58, 85], DH8D: [60, 54, 60, 90], A333: [82, 75, 84, 125],
  C25C: [65, 59, 65, 105], C172: [32, 28, 32, 48]
};
// [approach, touchdown, rotation, climb]. Rotorcraft require a separate helipad model.
export const flightSpeedStatus = 'Estimated';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = t => t * t * (3 - 2 * t);
const smoother = t => t * t * t * (10 + t * (-15 + t * 6));
const angleDelta = a => Math.atan2(Math.sin(a), Math.cos(a));

// Curves are parameterised by distance using a small table built once. The
// derivatives remain analytic, so heading and bank do not depend on frame rate.
function distanceCurve(evaluate) {
  const count = 256, lengths = new Float64Array(count + 1), p = {};
  evaluate(0, p);
  let x = p.x, z = p.z;
  for (let i = 1; i <= count; i++) {
    evaluate(i / count, p);
    lengths[i] = lengths[i - 1] + Math.hypot(p.x - x, p.z - z);
    x = p.x;
    z = p.z;
  }
  const length = lengths[count];
  return {length, at(distance, out) {
    const s = clamp(distance, 0, length);
    let lo = 0, hi = count;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] <= s) lo = mid;
      else hi = mid;
    }
    const step = lengths[hi] - lengths[lo];
    evaluate((lo + (step ? (s - lengths[lo]) / step : 0)) / count, out);
  }};
}

function radialCurve(cx, cz, r0, r1, a0, a1) {
  const da = angleDelta(a1 - a0), dr = r1 - r0;
  return distanceCurve((u, p) => {
    const a = a0 + da * smoother(u), r = r0 + dr * u;
    const d = da * 30 * u * u * (1 - u) * (1 - u);
    const dd = da * 60 * u * (1 - u) * (1 - 2 * u);
    const sn = Math.sin(a), cs = Math.cos(a);
    p.x = cx + r * sn;
    p.z = cz - r * cs;
    p.dx = dr * sn + r * cs * d;
    p.dz = -dr * cs + r * sn * d;
    p.ddx = 2 * dr * cs * d + r * (-sn * d * d + cs * dd);
    p.ddz = 2 * dr * sn * d + r * (cs * d * d + sn * dd);
  });
}

function cubicCurve(x0, z0, x1, z1, x2, z2, x3, z3) {
  return distanceCurve((u, p) => {
    const v = 1 - u;
    p.x = v*v*v*x0 + 3*v*v*u*x1 + 3*v*u*u*x2 + u*u*u*x3;
    p.z = v*v*v*z0 + 3*v*v*u*z1 + 3*v*u*u*z2 + u*u*u*z3;
    p.dx = 3*v*v*(x1-x0) + 6*v*u*(x2-x1) + 3*u*u*(x3-x2);
    p.dz = 3*v*v*(z1-z0) + 6*v*u*(z2-z1) + 3*u*u*(z3-z2);
    p.ddx = 6*v*(x2-2*x1+x0) + 6*u*(x3-2*x2+x1);
    p.ddz = 6*v*(z2-2*z1+z0) + 6*u*(z3-2*z2+z1);
  });
}

export function createFlightPath(movement, field) {
  const {direction, time, end, runway, exit, hold} = movement;
  if (!['arrival', 'departure'].includes(direction) || !Number.isFinite(time))
    throw new Error('Invalid flight direction or time');
  const [cx, cz] = end.threshold;
  const heading = end.heading_deg * rad, dx = Math.sin(heading), dz = -Math.cos(heading);
  const otherEnd = runway.ends?.find(e => e.designator !== end.designator);
  const elevation = Number.isFinite(end.elevation_m) ? end.elevation_m : 0;
  const runwayLength = runway.length_m;
  const grade = Number.isFinite(otherEnd?.elevation_m) && runwayLength > 0
    ? (otherEnd.elevation_m - elevation) / runwayLength : 0;
  const ground = s => elevation + grade * clamp(s, 0, runwayLength);
  const [app, touchdown, rotate, climb] = Object.hasOwn(speeds, movement.type)
    ? speeds[movement.type] : speeds.A320;
  const bearing = Number.isFinite(movement.otherBearing) ? movement.otherBearing * rad
    : heading + (direction === 'arrival' ? Math.PI : 0);
  const scratch = {};
  const segments = [];
  let duration = 0;
  function add(seconds, fn) {
    if (seconds > 0) {
      segments.push({from: duration, to: duration + seconds, fn});
      duration += seconds;
    }
  }
  function line(s) {
    scratch.x = cx + dx*s; scratch.z = cz + dz*s;
    scratch.dx = dx; scratch.dz = dz; scratch.ddx = 0; scratch.ddz = 0;
  }
  function pose(out, y, pitch, speed, phase, gear, landing, strobe) {
    const p = scratch, norm2 = p.dx*p.dx + p.dz*p.dz;
    out.x = p.x; out.y = y; out.z = p.z;
    out.ground=ground((p.x-cx)*dx+(p.z-cz)*dz);
    out.grade=grade;
    out.heading = (Math.atan2(p.dx, -p.dz) + tau) % tau;
    const curvature = norm2 > 1e-12 ? (p.dx*p.ddz - p.dz*p.ddx) / Math.pow(norm2, 1.5) : 0;
    out.bank = phase === 'approach' || phase === 'turn'
      ? clamp(Math.atan(speed*speed*curvature/9.81), -25*rad, 25*rad) : 0;
    out.pitch = pitch;
    out.speed = speed;
    out.phase = phase;
    out.gear = gear;
    out.beacon = true;
    out.landing = landing;
    out.strobe = strobe;
    out.nav = true;
  }
  if (direction === 'arrival') {
    const node = field.nodes[exit.node];
    if (!node) throw new Error('Arrival requires an exit node');
    const exitS = (node[0]-cx)*dx + (node[1]-cz)*dz;
    if (exitS <= 0) throw new Error('Exit must be beyond the arrival threshold');
    const touchS = Math.min(300, exitS * .45);
    const flareS = touchS - 400;
    const finalStart = -10000;
    const arc = radialCurve(cx, cz, 35000, 10000, bearing, heading + Math.PI);
    add(arc.length/app, (t, out) => {
      arc.at(t*app, scratch);
      const s = (scratch.x-cx)*dx+(scratch.z-cz)*dz;
      const agl = (touchS+Math.hypot(scratch.x-cx, scratch.z-cz)-eyeOffset)*slope;
      pose(out, ground(s)+Math.max(0, agl), rad, app, 'approach', true, true, true);
    });
    const finalHeight = (touchS-flareS-eyeOffset)*slope;
    add((flareS-finalStart)/app, (t, out) => {
      const s = finalStart + t*app;
      line(s);
      pose(out, ground(s)+(touchS-s-eyeOffset)*slope, rad, app, 'final', true, true, true);
    });
    const flareTime = 2*(touchS-flareS)/(app+touchdown);
    add(flareTime, (t, out) => {
      const speed = app + (touchdown-app)*t/flareTime;
      const s = flareS + app*t + .5*(touchdown-app)*t*t/flareTime;
      const u = clamp((s-flareS)/(touchS-flareS), 0, 1);
      const h = (2*u*u*u-3*u*u+1)*finalHeight
        + (u*u*u-2*u*u+u)*(-slope)*(touchS-flareS);
      line(s);
      pose(out, ground(s)+Math.max(0,h), (1+4*smooth(u))*rad, speed, 'flare', true, true, true);
    });
    const endDX = node[0] - (cx+dx*exitS), endDZ = node[1] - (cz+dz*exitS);
    const lateral=endDX* -dz + endDZ*dx;
    // Ignore round-off on nominally collinear exit nodes. Diverge only near the exit.
    const side = Math.abs(lateral)<.01 ? 0 : Math.sign(lateral);
    const ex = dx*.82 - dz*side*.57, ez = dz*.82 + dx*side*.57;
    const control = Math.min(60, Math.max(5, (exitS-touchS)*.28));
    const roll = cubicCurve(cx+dx*touchS, cz+dz*touchS,
      cx+dx*(touchS+control), cz+dz*(touchS+control),
      node[0]-ex*control, node[1]-ez*control, node[0], node[1]);
    const rollTime = 2*roll.length/(touchdown+5);
    add(rollTime, (t, out) => {
      const speed = touchdown+(5-touchdown)*t/rollTime;
      roll.at(touchdown*t+.5*(5-touchdown)*t*t/rollTime, scratch);
      const s = (scratch.x-cx)*dx+(scratch.z-cz)*dz;
      pose(out, ground(s), (5*(1-smooth(clamp(t/3,0,1))))*rad,
        speed, t > rollTime*.8 ? 'exit' : 'rollout', true, true, t < rollTime*.8);
    });
    const endTime = time + rollTime;
    const startTime = endTime - duration;
    return makeSampler(startTime, endTime, segments);
  }
  const node = field.nodes[hold.node];
  if (!node) throw new Error('Departure requires a hold node');
  const holdS = (node[0]-cx)*dx + (node[1]-cz)*dz;
  const rollS = clamp(holdS+40, 0, runwayLength*.2);
  const rx = cx+dx*rollS, rz = cz+dz*rollS;
  const lineDistance = Math.hypot(rx-node[0], rz-node[1]);
  const handle = lineDistance*.3;
  const lx = lineDistance ? (rx-node[0])/lineDistance : dx;
  const lz = lineDistance ? (rz-node[1])/lineDistance : dz;
  const lineup = cubicCurve(node[0], node[1], node[0]+lx*handle, node[1]+lz*handle,
    rx-dx*handle, rz-dz*handle, rx, rz);
  const lineupTime = lineup.length/4.5;
  add(lineupTime, (t, out) => {
    lineup.at(4.5*t, scratch);
    const s = (scratch.x-cx)*dx+(scratch.z-cz)*dz;
    pose(out, ground(s), 0, 4.5, 'lineup', true, true, false);
  });
  const a = 2, rollTime = (rotate-4.5)/a;
  const rotationTime = 2, rollDistance = (rotate*rotate-4.5*4.5)/(2*a);
  const liftS = rollS+rollDistance+rotate*rotationTime;
  if (liftS > runwayLength) throw new Error('Runway too short for estimated takeoff');
  add(rollTime, (t, out) => {
    line(rollS+4.5*t+.5*a*t*t);
    pose(out, ground(rollS+4.5*t+.5*a*t*t), 0, 4.5+a*t, 'takeoff-roll', true, true, true);
  });
  add(rotationTime, (t, out) => {
    const s = rollS+rollDistance+rotate*t;
    line(s);
    pose(out, ground(s), 8*smooth(t/rotationTime)*rad, rotate, 'rotation', true, true, true);
  });
  const straightEnd = Math.max(liftS+1500, 6000);
  const climbA = (climb-rotate)/20;
  const accelDistance = (rotate+climb)*10;
  const straightDistance = straightEnd-liftS;
  const climbTime = straightDistance < accelDistance
    ? (Math.sqrt(rotate*rotate+2*climbA*straightDistance)-rotate)/climbA
    : 20+(straightDistance-accelDistance)/climb;
  const climbSlope = Math.tan(8*rad);
  const climbHeight = d => climbSlope*(d-350*(1-Math.exp(-d/350)));
  add(climbTime, (t, out) => {
    const u = Math.min(t, 20), d = rotate*u+.5*climbA*u*u + Math.max(0,t-20)*climb;
    const s = liftS+d, speed = rotate+climbA*u;
    line(s);
    pose(out, ground(s)+climbHeight(d), (8+3*smooth(clamp(t/5,0,1)))*rad,
      speed, 'climb', t < 25, true, true);
  });
  const arc = radialCurve(cx, cz, straightEnd, 35000, heading, bearing);
  const startHeight = ground(straightEnd)+climbHeight(straightDistance);
  const arcTime = arc.length/climb;
  add(arcTime, (t, out) => {
    arc.at(t*climb, scratch);
    const d = t*climb;
    pose(out, startHeight+climbSlope*d, 11*rad, climb, 'turn', false,
      startHeight+climbSlope*d-elevation < 3048, true);
  });
  const startTime = time-lineupTime;
  return makeSampler(startTime, startTime+duration, segments);
}

function makeSampler(start, end, segments) {
  return {start, end, sample(absoluteSeconds, out) {
    const t = clamp(absoluteSeconds-start, 0, end-start);
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (t <= segment.to || i === segments.length-1) {
        segment.fn(clamp(t-segment.from, 0, segment.to-segment.from), out);
        return out;
      }
    }
    return out;
  }};
}
