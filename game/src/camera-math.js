// Pure camera helpers for the camera rig (camera-rig.js, game/README.md). No three.js and no DOM, so
// they run in node tests. Distances are scene metres; angles are radians unless the name says degrees.
//
// Conventions (the same as three.js OrbitControls, so readers of controls.getAzimuthalAngle() keep working):
//   offset = camera - target;  azimuth = atan2(offset.x, offset.z);  polar = angle of offset from +y (0 = top-down).
//   Scene frame: x east, y up, z south.

export const TAU = Math.PI * 2;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Camera offset from the target for (distance, azimuth, polar).
export function offsetFrom(distance, azimuth, polar) {
  const s = Math.sin(polar) * distance;
  return {x: s * Math.sin(azimuth), y: Math.cos(polar) * distance, z: s * Math.cos(azimuth)};
}

// (distance, azimuth, polar) of an offset vector.
export function sphericalOf(offset) {
  const distance = Math.hypot(offset.x, offset.y, offset.z);
  if (!distance) return {distance: 0, azimuth: 0, polar: 0};
  return {distance, azimuth: Math.atan2(offset.x, offset.z), polar: Math.acos(clamp(offset.y / distance, -1, 1))};
}

// Heading (degrees clockwise from north, the direction the camera looks) <-> azimuth of the offset.
// Looking north means the camera sits south of the target: offset (0, +z), azimuth 0.
export const azimuthFromHeading = headingDeg => -headingDeg * Math.PI / 180;
export const headingFromAzimuth = azimuth => ((-azimuth * 180 / Math.PI) % 360 + 360) % 360;

// Tilt follows zoom (game/README.md): close to the horizon at eye level, about 60° from vertical at
// street level, about 35° far out, and top-down in the strategic view. `strategic` is the camera distance at
// which the view is fully top-down; the curve is generic and only that one distance comes from the scene.
export function tiltForDistance(distance, strategic = 12000) {
  const d = Math.max(1, distance);
  const log = Math.log(d);
  // log-linear between anchor points (distance m, polar deg)
  const anchors = [[6, 80], [40, 68], [300, 58], [2500, 38]];
  let polar;
  if (d <= anchors[0][0]) polar = anchors[0][1];
  else if (d >= anchors.at(-1)[0]) polar = anchors.at(-1)[1];
  else {
    for (let i = 1; i < anchors.length; i++) {
      const [d1, p1] = anchors[i];
      if (d > d1) continue;
      const [d0, p0] = anchors[i - 1];
      polar = p0 + (p1 - p0) * (log - Math.log(d0)) / (Math.log(d1) - Math.log(d0));
      break;
    }
  }
  const start = Math.min(anchors.at(-1)[0], strategic / 3);
  const flatten = smoothstep(Math.log(start), Math.log(strategic), log);
  return polar * (1 - flatten) * Math.PI / 180;
}

// Wheel events: trackpad pinch arrives as wheel + ctrlKey; two-finger trackpad scroll as small pixel deltas,
// often with a horizontal part; a mouse wheel as line deltas, multiples of 4.000244140625 (Chromium and
// Safari on macOS) or large integer pixel steps (100 or 120 on Windows and Linux). `preference` 'zoom' or
// 'move' overrides the guess for plain scrolling (the "Scroll: zoom / move" setting).
export function classifyWheel({deltaX = 0, deltaY = 0, deltaMode = 0, ctrlKey = false}, preference = 'auto', previous = null) {
  if (ctrlKey) return 'pinch';
  if (preference === 'zoom') return 'wheel';
  if (preference === 'move') return 'scroll';
  if (deltaMode !== 0) return 'wheel';
  if (deltaX !== 0) return 'scroll';
  const y = Math.abs(deltaY);
  if (y === 0) return previous ?? 'scroll';
  if (y % 4.000244140625 === 0) return 'wheel';
  if (Number.isInteger(deltaY) && y >= 50) return 'wheel';
  // A gesture that started as one kind stays that kind (trackpad momentum can produce integer steps).
  return previous ?? 'scroll';
}

// Zoom factor for a wheel delta: exponential, so each step feels the same at every height.
export function zoomFactor(delta, kind) {
  const rate = kind === 'pinch' ? 0.012 : 0.0022;
  return Math.exp(clamp(delta, -600, 600) * rate);
}

// Frame-rate independent exponential approach: the share of the remaining distance covered in `dt` seconds
// when 95 % is covered in `settle` seconds.
export function approach(dt, settle = 0.2) {
  if (settle <= 0) return 1;
  return 1 - Math.pow(0.05, dt / settle);
}

export function shortestAngle(from, to) {
  let delta = (to - from) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta < -Math.PI) delta += TAU;
  return delta;
}

export const easeInOutCubic = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

// Flight between two poses {target: {x, y, z}, distance, azimuth, polar}. Long hops rise: the distance follows
// a log-space arc that peaks at about 60 % of the hop length, so the destination comes into view before the
// descent (the "zoom out and in" of game/README.md). Returns {duration, at(t)} with t in [0, 1].
export function planFlight(from, to, {min = 0.6, max = 1.5} = {}) {
  const hop = Math.hypot(to.target.x - from.target.x, to.target.z - from.target.z);
  const near = Math.max(1, Math.min(from.distance, to.distance)), far = Math.max(from.distance, to.distance, 1);
  const peak = Math.max(far, hop * 0.6);
  const rise = Math.log(peak) - Math.log(far);
  const zoomSpan = Math.abs(Math.log(far) - Math.log(near));
  const turn = Math.abs(shortestAngle(from.azimuth, to.azimuth));
  const effort = hop / Math.max(near, 50) + zoomSpan + turn;
  const duration = clamp(min + (max - min) * (1 - Math.exp(-effort / 4)), min, max);
  const dAz = shortestAngle(from.azimuth, to.azimuth);
  const l0 = Math.log(Math.max(1e-3, from.distance)), l1 = Math.log(Math.max(1e-3, to.distance));
  return {
    duration,
    at(t) {
      const e = easeInOutCubic(clamp(t, 0, 1));
      // The target travels fastest while the camera is high (time is spent in the air, not on the ground).
      const travel = rise > 0 ? easeInOutCubic(clamp((t - 0.15) / 0.7, 0, 1)) : e;
      return {
        target: {
          x: from.target.x + (to.target.x - from.target.x) * travel,
          y: from.target.y + (to.target.y - from.target.y) * travel,
          z: from.target.z + (to.target.z - from.target.z) * travel,
        },
        distance: Math.exp(l0 + (l1 - l0) * e + (rise > 0 ? rise * Math.sin(Math.PI * clamp(t, 0, 1)) : 0)),
        azimuth: from.azimuth + dAz * e,
        polar: from.polar + (to.polar - from.polar) * e,
      };
    },
  };
}

// Soft bounds for the target: inside the box nothing changes; past an edge the overshoot is compressed so the
// map resists like a rubber band and never leaves the box by more than `margin`.
export function rubberBand(value, low, high, margin) {
  if (value >= low && value <= high) return value;
  const over = value < low ? low - value : value - high;
  const soft = margin * (1 - 1 / (over / margin * 0.55 + 1));
  return value < low ? low - soft : high + soft;
}

export function clampToBounds(point, bounds) {
  if (!bounds) return {x: point.x, z: point.z};
  return {x: clamp(point.x, bounds.minX, bounds.maxX), z: clamp(point.z, bounds.minZ, bounds.maxZ)};
}

// Intersection of a ray with the terrain, by repeated intersection with the horizontal plane at the terrain
// height of the previous estimate (converges in a few steps on gentle terrain). Rays that run near the horizon
// are clamped to `maxDistance` along their horizontal direction, so a grab near the skyline never jumps to
// infinity. Returns {x, y, z, distance, clamped} or null for a ray pointing up with no ground ahead.
export function groundHit(origin, direction, height, {maxDistance = 1e5, startHeight = null, iterations = 4} = {}) {
  let h = startHeight ?? height(origin.x, origin.z);
  let hit = null;
  for (let i = 0; i < iterations; i++) {
    const dy = direction.y;
    let distance = dy < -1e-6 ? (h - origin.y) / dy : Infinity;
    let clamped = false;
    if (!(distance > 0) || distance > maxDistance) {
      if (dy >= -1e-6 && i === 0 && origin.y < h) return null;
      distance = maxDistance;
      clamped = true;
    }
    const x = origin.x + direction.x * distance, z = origin.z + direction.z * distance;
    hit = {x, y: clamped ? h : origin.y + direction.y * distance, z, distance, clamped};
    if (clamped) { hit.y = h; break; }
    const next = height(x, z);
    if (!Number.isFinite(next) || Math.abs(next - h) < 0.01) break;
    h = next;
  }
  return hit;
}

// Intersection of a ray with the horizontal plane y = h (null when parallel or behind).
export function planeHit(origin, direction, h) {
  if (Math.abs(direction.y) < 1e-9) return null;
  const distance = (h - origin.y) / direction.y;
  if (!(distance > 0)) return null;
  return {x: origin.x + direction.x * distance, y: h, z: origin.z + direction.z * distance, distance};
}
