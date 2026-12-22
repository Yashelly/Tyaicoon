// SPDX-License-Identifier: GPL-3.0-or-later

// Each estimate belongs to a supplied door. Drawing it from the door callback
// keeps it on the building's tile even when the street belongs to a neighbour.
export function entranceWalksFor(feature, elevation, roadLift, face, courtyards) {
  const {entrance_walks: rows, apartment_entrances, panel_entrances} = feature.properties.fabric;
  const doors = apartment_entrances ?? panel_entrances;
  if (!Array.isArray(rows) || !Array.isArray(doors) || rows.length > doors.length || rows.length > 16) return;
  const walks = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6) return;
    const [index, dx, dy, width, skew, target] = row;
    if (!Number.isInteger(index) || index < 0 || index >= doors.length || walks.has(index)
        || ![dx, dy, width, skew].every(Number.isFinite)
        || width < 1.2 || width > 2.2 || Math.abs(skew) > .55
        || (target !== 'road' && target !== 'path')) return;
    const length = Math.hypot(dx, dy);
    if (length < 2.4 || length > 12) return;
    walks.set(index, {nx: dx / length, ny: dy / length, length, width, skew,
      lift: roadLift + (target === 'path' ? .09 : 0)});
  }
  const profiles = [];
  courtyards.push(profiles);
  return (index, door, out, order) => {
    if (!walks.has(index)) return;
    const {nx, ny, length, width, skew, lift} = walks.get(index);
    if (nx * out.x + ny * out.y < .995) return;
    const half = width / 2;
    // Streets use a display offset above the terrain. Apply it to the whole
    // approach, including the doorway, so it never becomes a fictitious grade.
    const level = lift - .015;
    function point(d, side) {
      const x = door.x + d * nx - side * ny;
      const z = -door.y - d * ny - side * nx;
      return [x, elevation(x, z) + level, z];
    }
    const peak = d => Math.max(point(d, half)[1], point(d, -half)[1]);
    const height = point(0, 0)[1], high = peak(0);
    return {height, peak: high, slope: Math.max(0, peak(1.5) - high) / 1.5, run: length - Math.abs(skew),
      draw(depth) {
        const start = Math.max(0, depth - .025);
        const end = length + .06;
        const sections = Math.ceil((end + Math.abs(skew)) / 2.5);
        const u = width / 1.5;
        profiles.push({door, order, nx, ny, end, skew, half, level, roadLift});
        let a = point(start, half), b = point(start, -half);
        let av = start / 1.5, bv = av;
        for (let i = 1; i <= sections; i++) {
          const t = i / sections;
          const left = t * (end + skew), right = t * (end - skew);
          if (Math.min(left, right) <= start) continue;
          const c = point(left, half), d = point(right, -half);
          face('pavement', feature, [a, b, c, b, d, c],
            [0, av, u, bv, 0, left/1.5, u, bv, u, right/1.5, 0, left/1.5]);
          // Only the thin edge of the paving is exposed above the lawn.
          const below = ([x,y,z]) => [x,y-.065,z];
          face('pavement', feature, [a, c, below(a), below(a), c, below(c),
            b, below(b), d, below(b), below(d), d]);
          a = c;
          b = d;
          av = left / 1.5;
          bv = right / 1.5;
        }
      },
    };
  };
}

// Keep the verge level between consecutive entrances along one frontage.
// Isolated edges taper back into the original terrain. Do not span a missing
// door, a corner or a change to a different street alignment.
export function courtyardGround(profiles, elevation, vertices) {
  function edge(p, side, extra, level) {
    const {door, nx, ny, half, end, skew} = p;
    const x = door.x - ny * side * (half + extra), z = -door.y - nx * side * (half + extra);
    const length = end + skew * side;
    return t => [x + nx * length * t, z - ny * length * t, level];
  }
  function strip(a, b, span, length) {
    const cols = Math.ceil(span / 3), rows = Math.ceil(length / 2.5);
    function row(t) {
      const [ax, az, ah] = a(t), [bx, bz, bh] = b(t);
      const points = [];
      for (let i = 0; i <= cols; i++) {
        const s = i / cols, x = ax + s * (bx - ax), z = az + s * (bz - az);
        points.push([x, elevation(x, z) + ah + s * (bh - ah), z]);
      }
      return points;
    }
    let prev = row(0);
    for (let j = 1; j <= rows; j++) {
      const next = row(j / rows);
      for (let k = 1; k <= cols; k++) {
        vertices.push(prev[k-1], prev[k], next[k-1], prev[k], next[k], next[k-1]);
      }
      prev = next;
    }
  }
  for (const p of profiles) {
    const left = edge(p, 1, 0, p.level - .035), right = edge(p, -1, 0, p.level - .035);
    strip(left, right, p.half * 2, p.end);
    // A footway sits above a driveway. Keep the extra height within a
    // narrow margin so a nearby driveway cannot disappear under the grass.
    if (p.level > p.roadLift) {
      p.left = edge(p, 1, .16, p.roadLift - .05);
      p.right = edge(p, -1, .16, p.roadLift - .05);
      strip(p.left, left, .16, p.end);
      strip(right, p.right, .16, p.end);
    } else {
      p.left = left;
      p.right = right;
    }
  }
  for (let i = 1; i < profiles.length; i++) {
    const a = profiles[i-1], b = profiles[i];
    const x = b.door.x - a.door.x, y = b.door.y - a.door.y;
    const distance = Math.hypot(x, y);
    if (b.order !== a.order + 1 || distance > 26 || Math.abs(a.end - b.end) > 2
        || a.nx * b.nx + a.ny * b.ny < .999 || Math.abs(x * a.nx + y * a.ny) > .3) continue;
    const [left, right] = x * a.ny - y * a.nx > 0 ? [a, b] : [b, a];
    if (!left.right || !right.left || distance < a.half + b.half + .32) continue;
    strip(left.right, right.left, distance, Math.max(a.end, b.end));
    left.right = right.left = null;
  }
  for (const p of profiles) {
    if (p.left) strip(edge(p, 1, 3.2, -.06), p.left, 3.2, p.end);
    if (p.right) strip(p.right, edge(p, -1, 3.2, -.06), 3.2, p.end);
  }
}
