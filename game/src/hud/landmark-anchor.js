// Where a landmark's name belongs: on its own building. The landmark's point (the point its curated camera looks at, else
// its coordinates) is matched to the footprint that holds it, or that is within `reach` metres of it; the name goes at
// the roof centre, at the height of the building's tallest part (the mapped height, or the highest part of a modelled
// building). A landmark that is no building (a bridge, a square) keeps its estimate. Pure functions over the tile's
// features, so they run in node tests.

const area2 = ring => { let a = 0; for (let i = 0, n = ring.length - 1; i < n; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]; return a; };

export function inRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function edgeDistance(x, z, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[i + 1];
    const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
  }
  return best;
}

// The roof centre of a footprint: the centroid when it lies inside, else the point inside that is farthest from the edges.
export function roofCentre(ring) {
  const a = area2(ring);
  if (Math.abs(a) > 1e-6) {
    let cx = 0, cz = 0;
    for (let i = 0, n = ring.length - 1; i < n; i++) {
      const f = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
      cx += (ring[i][0] + ring[i + 1][0]) * f;
      cz += (ring[i][1] + ring[i + 1][1]) * f;
    }
    cx /= 3 * a; cz /= 3 * a;
    if (inRing(cx, cz, ring)) return [cx, cz];
  }
  const xs = ring.map(p => p[0]), zs = ring.map(p => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  let best = [ring[0][0], ring[0][1]], bestDistance = -1;
  for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
    const x = x0 + (x1 - x0) * i / 12, z = z0 + (z1 - z0) * j / 12;
    if (!inRing(x, z, ring)) continue;
    const d = edgeDistance(x, z, ring);
    if (d > bestDistance) { bestDistance = d; best = [x, z]; }
  }
  return best;
}

// Footprints of a tile's building features, in scene metres: [{id, ring, height, area}]. `project([lon, lat]) -> [x, z]`.
export function footprintsOf(features, project) {
  const found = [];
  for (const feature of features ?? []) {
    const geometry = feature?.geometry;
    const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
    for (const polygon of polygons) {
      const ring = polygon[0]?.map(project);
      if (!ring || ring.length < 4) continue;
      found.push({id: feature.id, ring, height: Number(feature.properties?.height_m) || 0, area: Math.abs(area2(ring)) / 2});
    }
  }
  return found;
}

// The highest point of a modelled building's parts above its base, from the architecture records of the tile.
export function tallestPart(records, id) {
  let top = 0;
  for (const record of records ?? []) {
    if (record.target !== id) continue;
    for (const part of record.parts ?? []) {
      const rise = part.height ?? part.size?.[1] ?? 0;
      top = Math.max(top, (part.center?.[1] ?? 0) + rise / 2);
    }
  }
  return top;
}

// The footprint for a landmark point: one that holds it (the tallest if several), else the nearest within `reach`.
export function matchFootprint([x, z], footprints, reach = 20) {
  let best = null;
  for (const footprint of footprints) {
    const holds = inRing(x, z, footprint.ring);
    const distance = holds ? 0 : edgeDistance(x, z, footprint.ring);
    if (distance > reach) continue;
    if (!best || distance < best.distance || (distance === best.distance && footprint.height > best.footprint.height)) best = {footprint, distance};
  }
  return best;
}

// Anchor for a landmark: {x, z, top (metres above the building's base), distance, footprint} or null.
export function anchorFor(point, footprints, records, reach) {
  const match = matchFootprint(point, footprints, reach);
  if (!match) return null;
  const [x, z] = roofCentre(match.footprint.ring);
  return {x, z, top: Math.max(match.footprint.height, tallestPart(records, match.footprint.id)), distance: match.distance, footprint: match.footprint};
}
