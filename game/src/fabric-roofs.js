import * as THREE from 'three';

// All operations take place in the footprint plane. Triangulation preserves interior rings.
function clip(poly, distance) {
  const result = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[(i + poly.length - 1) % poly.length], b = poly[i];
    const da = distance(a), db = distance(b);
    if ((da < 0) !== (db < 0)) result.push(a.clone().lerp(b, da / (da - db)));
    if (db >= 0) result.push(b);
  }
  return result;
}

function strips(poly, coordinate, cuts) {
  const pieces = [];
  for (const cut of cuts) {
    const left = clip(poly, p => cut - coordinate(p));
    if (left.length >= 3) pieces.push(left);
    poly = clip(poly, p => coordinate(p) - cut);
    if (poly.length < 3) return pieces;
  }
  pieces.push(poly);
  return pieces;
}

const crossSections = {
  gabled: [[-1, 0], [0, 1], [1, 0]],
  shed: [[-1, 0], [1, 1]],
  gambrel: [[-1, 0], [-0.66, 0.72], [0, 1], [0.66, 0.72], [1, 0]],
  saltbox: [[-1, 0], [-0.32, 1], [1, 0]],
  'double saltbox': [[-1, 0], [-0.55, 1], [0, 0.28], [0.45, 1], [1, 0]],
  butterfly: [[-1, 1], [0, 0], [1, 1]],
  round: Array.from({length: 13}, (_, i) => [i / 6 - 1, Math.sqrt(1 - (i / 6 - 1) ** 2)]),
};

function roofFrame(ring) {
  const axis = new THREE.Vector2();
  for (let i = 0; i < ring.length; i++) {
    const edge = ring[(i + 1) % ring.length].clone().sub(ring[i]);
    if (edge.lengthSq() > axis.lengthSq()) axis.copy(edge);
  }
  axis.normalize();
  const across = new THREE.Vector2(-axis.y, axis.x);
  const bounds = new THREE.Box2().setFromPoints(ring.map(p => new THREE.Vector2(p.dot(axis), p.dot(across))));
  const c = bounds.getCenter(new THREE.Vector2()), size = bounds.getSize(new THREE.Vector2());
  return {
    along: p => (p.dot(axis) - c.x) / Math.max(0.01, size.x / 2),
    across: p => (p.dot(across) - c.y) / Math.max(0.01, size.y / 2),
    length: size.x, width: size.y, axis,
  };
}

function roofProfile(name, frame) {
  const {along, across, length, width} = frame;
  if (['hipped', 'pyramidal', 'half-hipped', 'mansard'].includes(name)) {
    const end = name === 'pyramidal' ? 1 : Math.max(1, length / Math.max(0.01, width));
    const lift = name === 'half-hipped' ? 0.45 : 0;
    const planes = [p => 1 + across(p), p => 1 - across(p),
      p => lift + end * (1 + along(p)), p => lift + end * (1 - along(p))];
    if (name === 'mansard') {
      const steep = planes.map(fn => p => 2 * fn(p));
      return envelope([...steep, ...planes.map(fn => p => 0.64 + 0.36 * fn(p))]);
    }
    return envelope(planes);
  }
  if (['dome', 'onion', 'conical'].includes(name)) {
    const cuts = [-0.8, -0.55, -0.3, 0, 0.3, 0.55, 0.8];
    return {
      faces: tri => strips(tri, across, cuts).flatMap(piece => strips(piece, along, cuts)),
      level(p) {
        const r = Math.min(1, Math.hypot(along(p), across(p)));
        if (name === 'conical') return 1 - r;
        if (name === 'onion') return (1 - r) ** 1.5;
        return Math.sqrt(1 - r * r);
      },
    };
  }
  const section = crossSections[name];
  if (!section) return {faces: tri => [tri], level: () => 0};
  return {
    faces: tri => strips(tri, across, section.slice(1, -1).map(([v]) => v)),
    level(p) {
      const x = THREE.MathUtils.clamp(across(p), -1, 1);
      const i = section.findIndex(([v], index) => index > 0 && v >= x);
      const [a, h] = section[i - 1], [b, k] = section[i];
      return h + (k - h) * (x - a) / (b - a);
    },
  };
}

function envelope(planes) {
  return {
    faces(triangle) {
      return planes.map(plane => {
        let face = triangle;
        for (const other of planes) {
          if (other !== plane) face = clip(face, p => other(p) - plane(p));
        }
        return face;
      }).filter(face => face.length >= 3);
    },
    level(p) {
      let lowest = Infinity;
      for (const fn of planes) lowest = Math.min(lowest, fn(p));
      return Math.max(0, lowest);
    },
  };
}

// Lossless merge of coplanar irregular-hip cells (REPORT.md sections 24 and 26, docs/FIELDWORK.md). The grid
// cuts each slope band and the plateau into many triangles that lie on one plane and carry one normal; height,
// planar UV and colour are linear there too, so a plane's cells can be drawn as one polygon without changing the
// picture. Triangles whose three vertex samples share a normal and a plane are grouped; each group's boundary
// (edges used by one triangle only) is walked into loops and triangulated again with every boundary vertex kept,
// so the edges the neighbouring groups see are unchanged and no crack opens. A group whose boundary cannot be walked
// into closed loops, or whose new triangles do not cover the same area, keeps its cells.
const signedArea = (a, b, c) => ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
function insidePolygon(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
// group: face indices; ids[3f + i]: the vertex id of corner i of face f; points[id]: its point. Returns new faces
// as triples of vertex ids, or null to keep the cells.
function mergeGroup(group, faces, ids, points, sign) {
  const edges = new Map();                     // directed edge a→b, numbered a * n + b
  const n = points.length;
  let area = 0;
  for (const f of group) {
    for (let i = 0; i < 3; i++) edges.set(ids[3 * f + i] * n + ids[3 * f + (i + 1) % 3], true);
    area += Math.abs(signedArea(...faces[f]));
  }
  const next = new Map();                      // vertex id → outgoing boundary targets
  for (const code of edges.keys()) {
    const a = Math.floor(code / n), b = code - a * n;
    if (a === b || edges.has(b * n + a)) continue;
    const out = next.get(a);
    if (out) out.push(b); else next.set(a, [b]);
  }
  // Walk the boundary into loops. Where the region touches itself at a vertex (cells meeting corner to corner
  // along a stepped edge), the loop takes the outgoing edge that keeps the region's corner closed: the first one
  // turning from the reversed incoming edge against the winding. The loops then touch only at such vertices.
  const angle = (from, to) => Math.atan2(points[to].y - points[from].y, points[to].x - points[from].x);
  const used = new Set();
  const loops = [];
  for (const [startId, targets] of next) {
    for (const firstTarget of targets) {
      if (used.has(startId * n + firstTarget)) continue;
      const loop = [];
      let from = startId, to = firstTarget, closed = false;
      for (let guard = 0; guard <= edges.size; guard++) {
        used.add(from * n + to);
        loop.push(from);
        if (to === startId) { closed = true; break; }
        const options = next.get(to)?.filter(id => !used.has(to * n + id));
        if (!options?.length) return null;
        let choice = options[0];
        if (options.length > 1) {
          const back = angle(to, from);
          const turn = id => {
            let t = sign * (back - angle(to, id));
            while (t <= 0) t += 2 * Math.PI;
            while (t > 2 * Math.PI) t -= 2 * Math.PI;
            return t;
          };
          for (const id of options) if (turn(id) < turn(choice)) choice = id;
        }
        from = to;
        to = choice;
      }
      if (!closed || loop.length < 3) return null;
      loops.push(loop);
    }
  }
  const ringArea = loop => loop.reduce((sum, id, i) => {
    const p = points[id], q = points[loop[(i + 1) % loop.length]];
    return sum + p.x * q.y - q.x * p.y;
  }, 0) / 2;
  const outers = loops.filter(loop => Math.sign(ringArea(loop)) === sign);
  const holes = loops.filter(loop => Math.sign(ringArea(loop)) !== sign);
  const owned = outers.map(() => []);
  for (const hole of holes) {
    const ring = loop => loop.map(id => points[id]);
    const owner = outers.findIndex(outer => insidePolygon(points[hole[0]], ring(outer)) ||
      insidePolygon(points[hole[Math.floor(hole.length / 2)]], ring(outer)));
    if (owner < 0) return null;
    owned[owner].push(hole);
  }
  const out = [];
  let merged = 0;
  outers.forEach((outer, k) => {
    const all = [outer, ...owned[k]].flat();
    const contour = outer.map(id => points[id].clone()), holeRings = owned[k].map(loop => loop.map(id => points[id].clone()));
    for (const tri of THREE.ShapeUtils.triangulateShape(contour, holeRings)) {
      let corners = tri.map(i => all[i]);
      const a = signedArea(...corners.map(id => points[id]));
      if (Math.abs(a) < 1e-12) continue;
      if (Math.sign(a) !== sign) corners = [corners[0], corners[2], corners[1]];
      merged += Math.abs(a);
      out.push(corners);
    }
  });
  if (Math.abs(merged - area) > 1e-6 * Math.max(1, area) || out.length >= group.length) return null;
  return out;
}
export function mergeCoplanarCells(faces, samples) {
  if (!faces.length) return {faces, samples};
  const sign = Math.sign(signedArea(...faces[0])) || 1;
  // Vertex ids by coordinates (rounded to 1 µm): grid cuts make a new point object for every face at a vertex.
  const idOf = new Map(), points = [], sampleOf = [];
  const ids = new Int32Array(faces.length * 3);
  faces.forEach((face, f) => face.forEach((p, i) => {
    const key = Math.round(p.x * 1e6) * 1e9 + Math.round(p.y * 1e6);
    let id = idOf.get(key);
    if (id === undefined) { id = points.length; idOf.set(key, id); points.push(p); sampleOf.push(samples[3 * f + i]); }
    ids[3 * f + i] = id;
  }));
  const groups = new Map(), keep = [];
  const r = (v, scale) => Math.round(v * scale);
  faces.forEach((face, f) => {
    const s0 = samples[3 * f], s1 = samples[3 * f + 1], s2 = samples[3 * f + 2], m = s0.normal;
    // Equal up to rounding (1e-9): the samples of one plane differ by ~1e-14 where the nearest-edge offset is not exact.
    const near = o => Math.abs(o.x - m.x) < 1e-9 && Math.abs(o.y - m.y) < 1e-9 && Math.abs(o.z - m.z) < 1e-9;
    if (!near(s1.normal) || !near(s2.normal) || Math.sign(signedArea(...face)) !== sign) { keep.push(f); return; }
    // The plane of the three lifted vertices: height = gx·x + gy·y + c. Cells of one plane share gx, gy and c.
    const [a, b, c] = face;
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const gx = ((s1.height - s0.height) * (c.y - a.y) - (s2.height - s0.height) * (b.y - a.y)) / det;
    const gy = ((s2.height - s0.height) * (b.x - a.x) - (s1.height - s0.height) * (c.x - a.x)) / det;
    const key = `${r(m.x, 1e6)},${r(m.y, 1e6)},${r(m.z, 1e6)},${r(gx, 1e6)},${r(gy, 1e6)},${r(s0.height - gx * a.x - gy * a.y, 1e4)}`;
    const group = groups.get(key);
    if (group) group.push(f); else groups.set(key, [f]);
  });
  const outFaces = [], outSamples = [];
  const pushFace = f => { outFaces.push(faces[f]); outSamples.push(samples[3 * f], samples[3 * f + 1], samples[3 * f + 2]); };
  for (const f of keep) pushFace(f);
  for (const group of groups.values()) {
    const merged = group.length > 1 ? mergeGroup(group, faces, ids, points, sign) : null;
    if (!merged) { for (const f of group) pushFace(f); continue; }
    for (const corners of merged) {
      outFaces.push(corners.map(id => points[id]));
      outSamples.push(sampleOf[corners[0]], sampleOf[corners[1]], sampleOf[corners[2]]);
    }
  }
  return {faces: outFaces, samples: outSamples};
}

// minGrid (metres): the smallest cell irregular hips are cut on; far HLOD parents pass a coarser one (hlod.js roofGrid).
// mergeCells (on by default): merge coplanar cells (mergeCoplanarCells), lossless; off only to compare.
export function fabricRoof(shape, name, height, {minGrid = 0, mergeCells = true} = {}) {
  const contour = shape.extractPoints(1);
  const rings = [contour.shape, ...contour.holes];
  const indices = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
  const points = rings.flat();
  const frame = roofFrame(rings[0]);
  const rise = name === 'flat' ? 0 : Math.min(height * 0.36, Math.min(frame.width, frame.length) * 0.37, 7.5);
  const profile = roofProfile(name, frame);
  const faces = [], ends = [];
  const edgeKey = (a, b) => a < b ? a + ':' + b : b + ':' + a;
  const boundary = new Set(), edges = [];
  let start = 0;
  for (const ring of rings) {
    ring.forEach((p, i) => {
      const j = (i + 1) % ring.length;
      boundary.add(edgeKey(start + i, start + j));
      edges.push([p, ring[j]]);
    });
    start += ring.length;
  }
  const area = Math.abs(THREE.ShapeUtils.area(rings[0]));
  const irregularHip = name === 'hipped' && (rings.length > 1 || area < 0.74 * frame.length * frame.width);
  // faceSamples (irregular hips only): the hip sample ({height, normal}) of every face vertex, in face order.
  const faceSamples = irregularHip ? [] : null;
  // On bent wings, use distance to the nearest courtyard or street eave.
  // Clip to one common metre grid so neighbouring triangles share the same slopes.
  const grid = Math.max(0.95, minGrid, Math.max(frame.width, frame.length) / 85);
  const hipRun = Math.max(1.5, Math.min(7, frame.width * 0.45, frame.length * 0.45));
  function gridStrips(poly, coordinate, span) {
    const values = poly.map(coordinate), step = 2 * grid / span;
    const cuts = [];
    for (let k = Math.floor(Math.min(...values) / step) + 1; k * step < Math.max(...values); k++) {
      cuts.push(k * step);
    }
    return strips(poly, coordinate, cuts);
  }
  // Edge table for hipSample, 9 numbers per eave edge: start, direction, squared length as divided by
  // (0 -> 1) and bounding box.
  const EDGE = 9;
  const edgeData = irregularHip ? new Float64Array(edges.length * EDGE) : null;
  if (irregularHip) {
    edges.forEach(([a, b], k) => {
      const dx = b.x - a.x, dy = b.y - a.y, o = k * EDGE;
      edgeData[o] = a.x; edgeData[o + 1] = a.y; edgeData[o + 2] = dx; edgeData[o + 3] = dy;
      edgeData[o + 4] = dx * dx + dy * dy || 1;
      edgeData[o + 5] = Math.min(a.x, b.x); edgeData[o + 6] = Math.max(a.x, b.x);
      edgeData[o + 7] = Math.min(a.y, b.y); edgeData[o + 8] = Math.max(a.y, b.y);
    });
  }
  // The nearest edge of the previous sample: neighbouring samples usually share it, and its distance
  // bounds the search below.
  let hint = 0;
  // Nearest eave: the first edge (in ring order) with the smallest squared distance. An edge is skipped
  // when the squared distance to its bounding box, shrunk by 1 um per axis, already exceeds a distance
  // that some edge reaches; its exact distance is then larger than the minimum (rounding errors are
  // ~1e-11 m), so it could neither win nor tie and the result is unchanged.
  function hipSample(px, py) {
    let o = hint * EDGE;
    let rx = px - edgeData[o], ry = py - edgeData[o + 1], dx = edgeData[o + 2], dy = edgeData[o + 3];
    let t = Math.max(0, Math.min(1, (rx * dx + ry * dy) / edgeData[o + 4]));
    let x = rx - t * dx, y = ry - t * dy;
    const bound = x * x + y * y;
    let d = Infinity, nx = 0, ny = 0, best = hint;
    for (let k = 0; k * EDGE < edgeData.length; k++) {
      o = k * EDGE;
      const gx = Math.max(edgeData[o + 5] - px, px - edgeData[o + 6]) - 1e-6;
      const gy = Math.max(edgeData[o + 7] - py, py - edgeData[o + 8]) - 1e-6;
      const gap = (gx > 0 ? gx * gx : 0) + (gy > 0 ? gy * gy : 0);
      if (gap > bound || gap > d) continue;
      rx = px - edgeData[o]; ry = py - edgeData[o + 1]; dx = edgeData[o + 2]; dy = edgeData[o + 3];
      t = Math.max(0, Math.min(1, (rx * dx + ry * dy) / edgeData[o + 4]));
      x = rx - t * dx; y = ry - t * dy;
      const squared = x * x + y * y;
      if (squared < d) {
        d = squared;
        nx = x;
        ny = y;
        best = k;
      }
    }
    hint = best;
    const dist = Math.sqrt(d);
    const slope = dist > 0.001 && dist < hipRun ? rise / (dist * hipRun) : 0;
    return {height: rise * Math.min(1, dist / hipRun), normal: new THREE.Vector3(-nx * slope, 1, ny * slope).normalize()};
  }
  // Memo by exact coordinates: grid cuts create a new point object for every triangle sharing a vertex.
  // A zero coordinate is not memoised, since -0 and 0 are one Map key but can give normals of opposite zero sign.
  const samples = new Map();
  function sample(p) {
    const {x, y} = p;
    if (x === 0 || y === 0) return hipSample(x, y);
    let row = samples.get(x);
    if (!row) samples.set(x, row = new Map());
    let value = row.get(y);
    if (!value) row.set(y, value = hipSample(x, y));
    return value;
  }
  const aboveEave = irregularHip ? p => sample(p).height : p => rise * profile.level(p);
  const surfaceNormal = irregularHip ? p => sample(p).normal : null;
  let interior = null;
  let clearance = 0;
  for (const ids of indices) {
    const tri = ids.map(i => points[i]);
    const [a, b, c] = tri;
    const ab = a.distanceTo(b), bc = b.distanceTo(c), ca = c.distanceTo(a);
    const perimeter = ab + bc + ca;
    const radius = Math.abs((b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x)) / perimeter;
    if (radius > clearance) {
      clearance = radius;
      interior = a.clone().multiplyScalar(bc).addScaledVector(b, ca).addScaledVector(c, ab).divideScalar(perimeter);
    }
    const pieces = irregularHip
      ? gridStrips(tri, frame.across, frame.width).flatMap(piece => gridStrips(piece, frame.along, frame.length))
      : profile.faces(tri);
    for (const face of pieces) {
      if (irregularHip) {
        const values = face.map(sample);
        for (let i = 2; i < face.length; i++) {
          faces.push([face[0], face[i - 1], face[i]]);
          faceSamples.push(values[0], values[i - 1], values[i]);
        }
        continue;
      }
      for (let i = 2; i < face.length; i++) faces.push([face[0], face[i - 1], face[i]]);
      if (!rise) continue;
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        if (!boundary.has(edgeKey(ids[i], ids[j]))) continue;
        const a = tri[i], b = tri[j];
        const onEdge = p => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) < 1e-6;
        face.forEach((p, k) => {
          const q = face[(k + 1) % face.length];
          if (onEdge(p) && onEdge(q) && p.distanceToSquared(q) > 1e-10) ends.push([p, q]);
        });
      }
    }
  }
  if (irregularHip && mergeCells) {
    const merged = mergeCoplanarCells(faces, faceSamples);
    faces.length = 0;
    for (const face of merged.faces) faces.push(face);
    faceSamples.length = 0;
    for (const value of merged.samples) faceSamples.push(value);
  }
  return {rings, faces, faceSamples, ends, rise, axis: frame.axis, aboveEave, surfaceNormal, interior, clearance};
}
