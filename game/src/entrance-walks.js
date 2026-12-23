// SPDX-License-Identifier: GPL-3.0-or-later

// Each estimate belongs to a supplied door. Drawing it from the door callback
// keeps it on the building's tile even when the street belongs to a neighbour.
export function entranceWalksFor(feature, elevation, roadLift, face, courtyards, detailed) {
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
      draw(depth, landingHalf = 0) {
        const start = Math.max(0, depth - .025);
        const end = length + .06;
        const sections = Math.ceil((end + Math.abs(skew)) / 2.5);
        const u = width / 1.5;
        profiles.push({door, order, nx, ny, end, skew, half, level, roadLift, feature, landingHalf, detailed});
        // Keep the kerbs inside the verified path footprint. The last course
        // falls flush with the street, leaving no lip across the entrance.
        const kerb = detailed && depth && width >= 1.5 && end - Math.abs(skew) - start > 1;
        const inset = kerb ? .085 : 0;
        function border(side, t, last) {
          const height = last ? 0 : .032;
          return (side > 0 ? [half,half-inset] : [inset-half,-half]).map(offset => {
            const d = t ? t * (end + skew * offset / half) : start;
            const [x,y,z] = point(d, offset);
            return [x,y + height,z];
          });
        }
        let a = point(start, half - inset), b = point(start, inset - half);
        let l = kerb && border(1, 0, false);
        let r = kerb && border(-1, 0, false);
        let av = start / 1.5, bv = av;
        for (let i = 1; i <= sections; i++) {
          const t = i / sections;
          if (t * (end - Math.abs(skew)) <= start) continue;
          const left = t * (end + skew * (half - inset)/half);
          const right = t * (end - skew * (half - inset)/half);
          const c = point(left, half - inset), d = point(right, inset - half);
          face('pavement', feature, [a, b, c, b, d, c],
            [0, av, u, bv, 0, left/1.5, u, bv, u, right/1.5, 0, left/1.5]);
          const below = ([x,y,z]) => [x,elevation(x,z) + level - .065,z];
          if (kerb) {
            const m = border(1, t, i === sections);
            const n = border(-1, t, i === sections);
            face('pavement', feature, [
              l[0],l[1],m[0], l[1],m[1],m[0], r[0],r[1],n[0], r[1],n[1],n[0],
              l[1],a,m[1], r[0],n[0],b,
              ...(i < sections ? [a,c,m[1], b,n[0],d] : []),
              l[0],m[0],below(l[0]), below(l[0]),m[0],below(m[0]),
              r[1],below(r[1]),n[1], below(r[1]),below(n[1]),n[1],
            ]);
            l = m;
            r = n;
          } else {
            face('pavement', feature, [a,c,below(a), below(a),c,below(c),
              b,below(b),d, below(b),below(d),d]);
          }
          a = c;
          b = d;
          av = left / 1.5;
          bv = right / 1.5;
        }
      },
    };
  };
}

// The parcel raster is coarser than a path edge. Only borrow an interior
// sample from a mapped lawn, leaving labelled paving and other parcels alone.
export function courtyardCover(tile, {project, unproject}, inside) {
  const parcels = [];
  const buildings = [];
  function index(geometry, cover, list = parcels) {
    if (!geometry) return;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    for (const rings of polygons) {
      if (!rings.length) continue;
      let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
      for (const [x,z] of rings[0]) {
        west = Math.min(west, x);
        east = Math.max(east, x);
        south = Math.min(south, z);
        north = Math.max(north, z);
      }
      list.push({rings, cover, west, east, south, north});
    }
  }
  for (const f of tile.land_cover ?? []) index(f.geometry, f.properties.cover);
  for (const shore of tile.shorelines ?? []) index(shore, 'water');
  for (const f of tile.buildings ?? []) index(f.geometry, 'building', buildings);
  function at(list, lon, lat) {
    for (let i = list.length - 1; i >= 0; i--) {
      const {rings,cover,west,east,south,north} = list[i];
      if (lon < west || lon > east || lat < south || lat > north) continue;
      if (inside(lon,lat,rings[0]) && !rings.some((ring,j) => j && inside(lon,lat,ring))) return cover;
    }
  }
  const cover = (x,z,checkBuilding = false) => {
    const [lon,lat] = unproject(x,z);
    return (checkBuilding && at(buildings, lon, lat)) || at(parcels, lon, lat);
  };
  // Test the whole strip once. A small trunk can fit between two samples.
  cover.hasTrunk = ([ax,az], [bx,bz]) => {
    const dx = bx-ax, dz = bz-az, length = Math.hypot(dx,dz);
    for (const f of tile.vegetation ?? []) {
      if (f.geometry?.type !== 'Point') continue;
      const [x,z] = project(f.geometry.coordinates);
      const radius = (f.properties.trunk_diameter_m ?? .24)/2;
      const d = ((x-ax)*dx + (z-az)*dz)/length;
      if (d < -radius || d > length + radius) continue;
      if (Math.abs((x-ax)*dz - (z-az)*dx)/length < .34 + radius) return true;
    }
    return false;
  };
  return cover;
}

// A narrow concrete apron protects the base of a straight wall. Stop at
// the porch returns, and omit it where another path or a recess intervenes.
function foundation(left, right, elevation, cover, occupied, face) {
  if (!left.landingHalf || !right.landingHalf || left.level !== right.level) return;
  const endpoints = [left,right].map((p,i) => {
    const width = Math.max(p.landingHalf, p.half + .18) * (i ? -1 : 1);
    return [p.door.x + width*p.ny, -p.door.y + width*p.nx];
  });
  const [[ax,az],[bx,bz]] = endpoints;
  const span = Math.hypot(ax-bx,az-bz);
  if (span < 2 || Math.abs((bx-ax)*left.nx - (bz-az)*left.ny) > .12) return;
  const at = (t, d) => [ax+t*(bx-ax) + d*left.nx, az+t*(bz-az) - d*left.ny];
  if (cover.hasTrunk(at(0,.31),at(1,.31))) return;
  for (let i = 0, n = Math.ceil(span / .5); i <= n; i++) {
    const [x,z] = at(i/n,.38);
    const parcel = cover(x,z,true);
    if (occupied(x,z) || (parcel && parcel !== 'lawn')) return;
  }
  const edge = (t,d,h) => {
    const [x,z] = at(t,d);
    return [x,elevation(x,z) + left.roadLift + h,z];
  };
  const vertices = [];
  let a = edge(0,0,.005), b = edge(0,.62,-.016);
  const low = ([x,y,z]) => [x,y-.065,z];
  for (let i = 1, n = Math.ceil(span / 2.5); i <= n; i++) {
    const c = edge(i/n,0,.005), d = edge(i/n,.62,-.016);
    vertices.push(a,c,b, c,d,b, b,d,low(b), low(b),d,low(d));
    a = c;
    b = d;
  }
  face('pavement',left.feature,vertices);
}

// Keep the verge level between consecutive entrances along one frontage.
// Isolated edges taper back into the original terrain. Do not span a missing
// door, a corner or a change to a different street alignment.
export function courtyardGround(profiles, elevation, vertices, cover, occupied, face) {
  function edge(p, side, extra, level) {
    const {door, nx, ny, half, end, skew} = p;
    const x = door.x - ny * side * (half + extra), z = -door.y - nx * side * (half + extra);
    const length = end + skew * side;
    return t => [x + nx * length * t, z - ny * length * t, level];
  }
  function strip(a, b, span, length, lawn = false) {
    const cols = Math.ceil(span / 3), rows = Math.ceil(length / 2.5);
    function row(t) {
      const [ax, az, ah] = a(t), [bx, bz, bh] = b(t);
      const points = [];
      for (let i = 0; i <= cols; i++) {
        const s = i / cols, x = ax + s * (bx - ax), z = az + s * (bz - az);
        const point = [x, elevation(x, z) + ah + s * (bh - ah), z];
        if (lawn && (!i || i === cols || !t || t === 1)) {
          const current = cover(x,z);
          if (!current || current === 'lawn') {
            // A driveway's painted shoulder can be wider than a parcel
            // texel. Pull the corners of a short continuous lawn further
            // inward, away from the adjacent approach and road together.
            const u = s + (i === 0 ? 1 : i === cols ? -1 : 0) * Math.min(.23, 1.8/span);
            const v = t === 0 ? Math.min(.34, 1.45/length)
              : t === 1 ? 1 - Math.min(.42, 2.25/length) : t;
            const [px,pz] = a(v), [qx,qz] = b(v);
            const sx = px + u*(qx-px), sz = pz + u*(qz-pz);
            if (cover(sx,sz) === 'lawn' && !occupied(sx,sz)
                && !occupied((sx+x)/2,(sz+z)/2)) point.push(sx,sz);
          }
        }
        points.push(point);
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
    const short = a.detailed && distance >= 5 && Math.max(a.end,b.end) <= 8.5;
    strip(left.right, right.left, distance, Math.max(a.end, b.end), short);
    if (short) foundation(left, right, elevation, cover, occupied, face);
    left.right = right.left = null;
  }
  for (const p of profiles) {
    if (p.left) strip(edge(p, 1, 3.2, -.06), p.left, 3.2, p.end);
    if (p.right) strip(p.right, edge(p, -1, 3.2, -.06), 3.2, p.end);
  }
}
