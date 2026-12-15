// Bubble density from the far-traffic table (docs/MUNICIPAL.md, F1b; traffic/knot-corrections, carBubble): each
// network lane is matched to its table link (same OSM way, nearest piece of the link's polyline, same direction), and
// the bubble seeds and feeds it from that link's density and speed for the hour, read linearly between slots. The
// table is directional by link and hour (inbound roads load in the morning, outbound in the evening); laneDemand is
// one city-wide curve. A lane with no link falls back to laneDemand; how many do is counted (unmatched).
import {sampleLane} from './traffic-network.js';

const DENSITY_FULL = 153;           // vehicles per lane-km at stored 255, on a square-root scale
const METRES_LON_EQUATOR = 111320, METRES_LAT = 111132;

export function decodeFarTable(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'VTFT') throw new Error('Not a far-traffic table');
  if (view.getUint16(4, true) !== 1) throw new Error('Unsupported far-traffic table version');
  const hours = view.getUint16(6, true), L = view.getUint32(8, true), S = view.getUint32(12, true), P = view.getUint32(16, true);
  const headerLength = view.getUint32(20, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(24, 24 + headerLength)));
  let o = 24 + headerLength;
  const ways = new Uint32Array(S); for (let i = 0; i < S; i++, o += 4) ways[i] = view.getUint32(o, true);
  const starts = new Uint32Array(S + 1); for (let i = 0; i <= S; i++, o += 4) starts[i] = view.getUint32(o, true);
  const x = new Float64Array(P), z = new Float64Array(P);
  for (let i = 0; i < P; i++, o += 2) x[i] = view.getInt16(o, true);
  for (let i = 0; i < P; i++, o += 2) z[i] = view.getInt16(o, true);
  for (let s = 0; s < S; s++) for (let i = starts[s] + 1; i < starts[s + 1]; i++) { x[i] += x[i - 1]; z[i] += z[i - 1]; }
  const segment = new Uint32Array(L); for (let i = 0; i < L; i++, o += 4) segment[i] = view.getUint32(o, true);
  const kind = bytes.slice(o, o + L); o += L;
  const lanes = bytes.slice(o, o + L); o += L;
  const free = bytes.slice(o, o + L); o += L;
  o += (4 - (3 * L) % 4) % 4;
  const planes = {};
  for (const field of header.fields) { planes[field] = bytes.slice(o, o + hours * L); o += hours * L; }
  return {header, hours, links: L, ways, starts, x, z, segment, kind, lanes, free, planes};
}

export function createFarDemand(table, net) {
  const [lon0, lat0] = table.header.origin, mx = METRES_LON_EQUATOR * Math.cos(lat0 * Math.PI / 180);
  const toTable = ([lon, lat]) => [(lon - lon0) * mx, (lat0 - lat) * METRES_LAT];
  // Links by OSM way: [link, reversed] per segment.
  const byWay = new Map();
  for (let k = 0; k < table.links; k++) {
    const s = table.segment[k] & 0x7fffffff, reversed = table.segment[k] >>> 31 === 1, way = table.ways[s];
    (byWay.get(way) ?? byWay.set(way, []).get(way)).push({k, s, reversed});
  }
  // Pieces of every link polyline in a 50 m grid, for lanes whose way the table does not carry (the table and the
  // lane network split and number OSM ways differently in places): matched by geometry alone.
  const CELL = 50, grid = new Map();
  for (const [, list] of byWay) for (const {k, s, reversed} of list) for (let i = table.starts[s] + 1; i < table.starts[s + 1]; i++) {
    const key = Math.floor((table.x[i - 1] + table.x[i]) / 2 / CELL) + ',' + Math.floor((table.z[i - 1] + table.z[i]) / 2 / CELL);
    (grid.get(key) ?? grid.set(key, []).get(key)).push({k, s, i, reversed});
  }
  const linkOf = new Map();
  let byGeometry = 0;
  let matched = 0, unmatched = 0;
  function match(lane) {
    if (linkOf.has(lane)) return linkOf.get(lane);
    const way = Number(String(lane.id).split(':')[0]);
    const p = sampleLane(lane, lane.length / 2), [px, pz] = toTable(net.unproject(p.x, p.z));
    let best = null, bestD = 30;
    for (const {k, s, reversed} of byWay.get(way) ?? []) {
      for (let i = table.starts[s] + 1; i < table.starts[s + 1]; i++) {
        const ax = table.x[i - 1], az = table.z[i - 1], sx = table.x[i] - ax, sz = table.z[i] - az, l2 = sx * sx + sz * sz;
        if (!l2) continue;
        const f = Math.max(0, Math.min(1, ((px - ax) * sx + (pz - az) * sz) / l2)), d = Math.hypot(ax + f * sx - px, az + f * sz - pz);
        const along = (sx * p.dx + sz * p.dz) / Math.sqrt(l2) * (reversed ? -1 : 1);
        if (d < bestD && along > .3) { bestD = d; best = k; }
      }
    }
    if (best == null) {
      const cx = Math.floor(px / CELL), cz = Math.floor(pz / CELL); bestD = 8;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const {k, i, reversed} of grid.get((cx + a) + ',' + (cz + b)) ?? []) {
        const ax = table.x[i - 1], az = table.z[i - 1], sx = table.x[i] - ax, sz = table.z[i] - az, l2 = sx * sx + sz * sz;
        if (!l2) continue;
        const f = Math.max(0, Math.min(1, ((px - ax) * sx + (pz - az) * sz) / l2)), d = Math.hypot(ax + f * sx - px, az + f * sz - pz);
        const along = (sx * p.dx + sz * p.dz) / Math.sqrt(l2) * (reversed ? -1 : 1);
        if (d < bestD && along > .8) { bestD = d; best = k; }
      }
      if (best != null) byGeometry++;
    }
    linkOf.set(lane, best);
    if (best == null) unmatched++; else matched++;
    return best;
  }
  // Density (vehicles per metre of this lane) and speed (m/s) of the lane's link at time t, linear between slots.
  function read(lane, t) {
    const k = match(lane); if (k == null) return null;
    const hour = ((t / 3600) % 24 + 24) % 24, h = Math.floor(hour), f = hour - h, h2 = (h + 1) % 24, L = table.links;
    const density = u => DENSITY_FULL * (u / 255) ** 2 / 1000;
    const perMetre = density(table.planes.density[h * L + k]) * (1 - f) + density(table.planes.density[h2 * L + k]) * f;
    const ratio = (table.planes.speedRatio[h * L + k] * (1 - f) + table.planes.speedRatio[h2 * L + k] * f) / 255;
    const speed = Math.max(.5, ratio * Math.max(5, table.free[k]) / 3.6);
    // Same queue density as the far model, in vehicles per lane-metre.
    // Split each hour before interpolation so full queues do not turn
    // into moving cars at the boundary between two hours.
    const moving = i => {
      const q = (table.planes.queue?.[i] ?? 0) / 255;
      return q < 1 ? Math.max(0, (density(table.planes.density[i]) - q * .12) / (1 - q)) : 0;
    };
    const movingPerMetre = moving(h * L + k) * (1 - f) + moving(h2 * L + k) * f;
    return {perMetre, movingPerMetre, speed, flow: perMetre * speed, link: k};
  }
  return {read, match, get matched() { return matched; }, get byGeometry() { return byGeometry; }, get unmatched() { return unmatched; }};
}
