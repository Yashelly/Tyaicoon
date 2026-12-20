// SPDX-License-Identifier: GPL-3.0-or-later
// The airfield network of the scene (harness/airfield_network.py, docs/SCENES.md "Airfield network"): routing over the taxi
// graph of an airfield, its stands, holding positions and runway exits, and the pose of an aircraft along a route.
//
// The rules are those of `Network` in the harness, and tests/fixtures/airfield-network-vectors.json (read by both test suites)
// keeps the two equal. Positions are the scene frame (x east, z south, metres), headings degrees clockwise from north.
//
// - Shortest path by length over directed edges, with a turn limit at a node (a Y junction taken backwards is not driven) and
//   two penalties: a runway edge costs RUNWAY_PENALTY_M more, so a runway is a taxi route only where nothing else connects (the
//   route is then flagged `backtrack`), and another stand's lead-in costs LEAD_IN_PENALTY_M more.
// - No allocation per search beyond the result: the work arrays are made once. Routes are cached by their two nodes.
// - `poseAt` takes the heading from the chord 2 x HEADING_WINDOW_M long around the distance, so it turns smoothly through the
//   sharp corners the paint has (a stand lead-in off a taxilane) and follows the tangent through the arcs.
//
// The debug view (airfield-network-debug.js) is the only importer besides tests: the normal entry never loads this file.

export const RUNWAY_PENALTY_M = 100000;
export const LEAD_IN_PENALTY_M = 10000;
export const MAX_TURN_DEG = 135;
export const TURN_CHORD_M = 3;
export const HEADING_WINDOW_M = 10;

const KIND_RUNWAY = 1, KIND_LEAD_IN = 2;
const bearing = (dx, dz) => (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
const angleBetween = (a, b) => Math.abs((a - b + 540) % 360 - 180);

// Heading of a polyline (flat x,z pairs) at its start (or end) over TURN_CHORD_M, in the direction of travel.
function chordHeading(flat, atStart) {
  const n = flat.length / 2;
  const at = atStart ? i => i : i => n - 1 - i;
  let run = 0;
  const ox = flat[2 * at(0)], oz = flat[2 * at(0) + 1];
  let tx = flat[2 * at(n - 1)], tz = flat[2 * at(n - 1) + 1];
  for (let i = 0; i < n - 1; i++) {
    const px = flat[2 * at(i)], pz = flat[2 * at(i) + 1], qx = flat[2 * at(i + 1)], qz = flat[2 * at(i + 1) + 1];
    const step = Math.hypot(qx - px, qz - pz);
    if (run + step >= TURN_CHORD_M && step > 0) {
      const t = (TURN_CHORD_M - run) / step;
      tx = px + (qx - px) * t; tz = pz + (qz - pz) * t;
      break;
    }
    run += step;
  }
  let dx = tx - ox, dz = tz - oz;
  if (!atStart) { dx = -dx; dz = -dz; }
  return dx || dz ? bearing(dx, dz) : 0;
}

// Cumulative distance of a flat polyline (Float64Array of n entries).
function cumulative(points) {
  const n = points.length / 2, cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(points[2 * i] - points[2 * i - 2], points[2 * i + 1] - points[2 * i - 1]);
  return cum;
}

// Position at distance d (clamped), into out[0], out[1]. First index i >= 1 with cum[i] >= d, as the harness.
function positionAt(points, cum, d, out) {
  const n = cum.length;
  if (n === 1) { out[0] = points[0]; out[1] = points[1]; return; }
  d = Math.min(Math.max(d, 0), cum[n - 1]);
  let lo = 1, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] >= d) hi = mid; else lo = mid + 1; }
  const span = cum[lo] - cum[lo - 1], t = span === 0 ? 0 : (d - cum[lo - 1]) / span;
  out[0] = points[2 * lo - 2] + (points[2 * lo] - points[2 * lo - 2]) * t;
  out[1] = points[2 * lo - 1] + (points[2 * lo + 1] - points[2 * lo - 1]) * t;
}

const scratchA = [0, 0], scratchB = [0, 0];

// Position and heading at `distance` metres along a route (or a push-back path): {x, z, heading}, written into `out`.
export function poseAt(route, distance, out = {x: 0, z: 0, heading: 0}) {
  const {points, cum} = route;
  const total = cum[cum.length - 1];
  const d = Math.min(Math.max(distance, 0), total);
  positionAt(points, cum, d, scratchA);
  out.x = scratchA[0]; out.z = scratchA[1];
  positionAt(points, cum, d - HEADING_WINDOW_M, scratchA);
  positionAt(points, cum, d + HEADING_WINDOW_M, scratchB);
  const dx = scratchB[0] - scratchA[0], dz = scratchB[1] - scratchA[1];
  out.heading = dx || dz ? bearing(dx, dz) : 0;
  return out;
}

function makePath(flat) {
  const points = Float32Array.from(flat);
  return {points, cum: cumulative(points)};
}

export function createAirfieldNetwork(block, options = {}) {
  const fields = block?.airfields ?? [];
  const data = options.airfield ? fields.find(f => f.id === options.airfield) : fields[0];
  if (!data) throw new Error(`airfield network: no airfield${options.airfield ? ` ${options.airfield}` : ''} in the block`);
  const nodes = data.nodes, edges = data.edges, N = nodes.length;
  const standById = new Map(data.stands.map(s => [s.id, s]));
  const holdById = new Map(data.holds.map(h => [h.id, h]));
  const exitById = new Map(data.exits.map(x => [x.id, x]));

  // Directed arcs: edge i forwards (a to b), and backwards unless one-way. Shapes include the two nodes.
  const shapes = edges.map(e => {
    const flat = [nodes[e[0]][0], nodes[e[0]][1], ...e[6], nodes[e[1]][0], nodes[e[1]][1]];
    return flat;
  });
  const reversed = flat => { const out = new Array(flat.length); const n = flat.length / 2; for (let i = 0; i < n; i++) { out[2 * i] = flat[2 * (n - 1 - i)]; out[2 * i + 1] = flat[2 * (n - 1 - i) + 1]; } return out; };
  const arcEdge = [], arcDir = [], arcFrom = [], arcTo = [], arcLen = [], arcKind = [], hStart = [], hEnd = [];
  edges.forEach((e, i) => {
    for (const dir of e[5] ? [0] : [0, 1]) {
      const flat = dir === 0 ? shapes[i] : reversed(shapes[i]);
      arcEdge.push(i); arcDir.push(dir);
      arcFrom.push(dir === 0 ? e[0] : e[1]); arcTo.push(dir === 0 ? e[1] : e[0]);
      arcLen.push(e[4]); arcKind.push(e[2] === 'runway' ? KIND_RUNWAY : e[2] === 'lead_in' ? KIND_LEAD_IN : 0);
      hStart.push(chordHeading(flat, true)); hEnd.push(chordHeading(flat, false));
    }
  });
  const A = arcEdge.length;
  const outStart = new Int32Array(N + 1), outList = new Int32Array(A);
  for (let a = 0; a < A; a++) outStart[arcFrom[a] + 1]++;
  for (let n = 0; n < N; n++) outStart[n + 1] += outStart[n];
  const fill = outStart.slice(0, N);
  for (let a = 0; a < A; a++) outList[fill[arcFrom[a]]++] = a;
  // Parts of the network, for the reason of a failed route.
  const comp = new Int32Array(N);
  for (let n = 0; n < N; n++) comp[n] = n;
  const find = i => { while (comp[i] !== i) { comp[i] = comp[comp[i]]; i = comp[i]; } return i; };
  for (const e of edges) { const ra = find(e[0]), rb = find(e[1]); if (ra !== rb) comp[Math.max(ra, rb)] = Math.min(ra, rb); }
  for (let n = 0; n < N; n++) comp[n] = find(n);

  // Work arrays, made once.
  const best = new Float64Array(A), prev = new Int32Array(A);
  let heapCost = new Float64Array(Math.max(64, 4 * A)), heapArc = new Int32Array(Math.max(64, 4 * A)), heapSize = 0;
  const less = (i, j) => heapCost[i] < heapCost[j] || (heapCost[i] === heapCost[j] && heapArc[i] < heapArc[j]);
  const swap = (i, j) => {
    const c = heapCost[i], a = heapArc[i];
    heapCost[i] = heapCost[j]; heapArc[i] = heapArc[j]; heapCost[j] = c; heapArc[j] = a;
  };
  function push(cost, arc) {
    if (heapSize === heapCost.length) {
      const c = new Float64Array(heapSize * 2), a = new Int32Array(heapSize * 2);
      c.set(heapCost); a.set(heapArc); heapCost = c; heapArc = a;
    }
    let i = heapSize++;
    heapCost[i] = cost; heapArc[i] = arc;
    while (i > 0) { const p = (i - 1) >> 1; if (!less(i, p)) break; swap(i, p); i = p; }
  }
  function pop() {
    const cost = heapCost[0], arc = heapArc[0];
    heapSize--;
    if (heapSize > 0) {
      heapCost[0] = heapCost[heapSize]; heapArc[0] = heapArc[heapSize];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heapSize && less(l, m)) m = l;
        if (r < heapSize && less(r, m)) m = r;
        if (m === i) break;
        swap(i, m); i = m;
      }
    }
    popped.cost = cost; popped.arc = arc;
  }
  const popped = {cost: 0, arc: 0};

  const cache = new Map();
  const network = {
    id: data.id, data, nodes, edges, reason: '',
    stand: id => standById.get(id) ?? null,
    hold: id => holdById.get(id) ?? null,
    exit: id => exitById.get(id) ?? null,
  };

  // A node from a stand id, a number, or {stand|hold|exit|node}; sets network.reason and returns -1 when it cannot.
  function nodeOf(spec) {
    if (typeof spec === 'string') spec = {stand: spec};
    else if (Number.isInteger(spec)) spec = {node: spec};
    if (!spec || typeof spec !== 'object') return fail(`cannot read ${JSON.stringify(spec)} as a stand, hold, exit or node`);
    if ('stand' in spec) {
      const s = standById.get(spec.stand);
      return s ? s.node : fail(`unknown stand ${JSON.stringify(spec.stand)}`);
    }
    for (const [key, rows, byId] of [['hold', data.holds, holdById], ['exit', data.exits, exitById]]) {
      if (!(key in spec)) continue;
      let v = spec[key];
      if (v && typeof v === 'object') return v.node === undefined ? fail(`${key} has no node`) : v.node;
      if (typeof v === 'string') { const found = byId.get(v); return found ? found.node : fail(`unknown ${key} ${JSON.stringify(v)}`); }
      return Number.isInteger(v) && v >= 0 && v < rows.length ? rows[v].node : fail(`unknown ${key} ${JSON.stringify(v)}`);
    }
    if ('node' in spec) return Number.isInteger(spec.node) && spec.node >= 0 && spec.node < N ? spec.node : fail(`unknown node ${JSON.stringify(spec.node)}`);
    return fail(`cannot read ${JSON.stringify(spec)} as a stand, hold, exit or node`);
  }
  function fail(reason) { network.reason = reason; return -1; }

  const costOf = (a, source, goal) => {
    let c = arcLen[a];
    if (arcKind[a] === KIND_RUNWAY) c += RUNWAY_PENALTY_M;
    else if (arcKind[a] === KIND_LEAD_IN && arcFrom[a] !== source && arcFrom[a] !== goal && arcTo[a] !== source && arcTo[a] !== goal) c += LEAD_IN_PENALTY_M;
    return c;
  };

  function search(source, goal) {
    if (source === goal) {
      network.reason = '';
      return {points: Float32Array.of(nodes[source][0], nodes[source][1]), cum: Float64Array.of(0), length: 0, edges: new Int32Array(0), nodes: Int32Array.of(source), backtrack: false};
    }
    if (comp[source] !== comp[goal]) { network.reason = `no route: node ${source} and node ${goal} are in separate parts of the network`; return null; }
    best.fill(Infinity); prev.fill(-2); heapSize = 0;
    for (let k = outStart[source]; k < outStart[source + 1]; k++) {
      const a = outList[k], c = costOf(a, source, goal);
      best[a] = c; prev[a] = -1; push(c, a);
    }
    let found = -1;
    while (heapSize > 0) {
      pop();
      const cost = popped.cost, a = popped.arc;
      if (cost > best[a]) continue;
      if (arcTo[a] === goal) { found = a; break; }
      const at = arcTo[a];
      for (let k = outStart[at]; k < outStart[at + 1]; k++) {
        const b = outList[k];
        if (arcEdge[b] === arcEdge[a] && arcDir[b] === 1 - arcDir[a]) continue;
        if (angleBetween(hEnd[a], hStart[b]) > MAX_TURN_DEG) continue;
        const total = cost + costOf(b, source, goal);
        if (total < best[b]) { best[b] = total; prev[b] = a; push(total, b); }
      }
    }
    if (found < 0) { network.reason = `no route: node ${goal} cannot be reached from node ${source} within the turn limit of ${MAX_TURN_DEG} degrees`; return null; }
    const chain = [];
    for (let a = found; a !== -1; a = prev[a]) chain.push(a);
    chain.reverse();
    network.reason = '';
    const flat = [];
    const edgeList = new Int32Array(chain.length), nodeList = new Int32Array(chain.length + 1);
    nodeList[0] = source;
    let length = 0, backtrack = false;
    chain.forEach((a, k) => {
      const shape = arcDir[a] === 0 ? shapes[arcEdge[a]] : reversed(shapes[arcEdge[a]]);
      for (let i = k === 0 ? 0 : 2; i < shape.length; i++) flat.push(shape[i]);
      length += edges[arcEdge[a]][4];
      edgeList[k] = arcEdge[a]; nodeList[k + 1] = arcTo[a];
      if (arcKind[a] === KIND_RUNWAY) backtrack = true;
    });
    const path = makePath(flat);
    return {...path, length: Math.round(length * 100) / 100, edges: edgeList, nodes: nodeList, backtrack};
  }

  // The shortest taxi route: {points: Float32Array of x,z pairs, length, edges, nodes, backtrack, cum}, or null with the reason in
  // `network.reason`. The same query gives the same (cached) object.
  network.route = (from, to) => {
    const source = nodeOf(from);
    if (source < 0) return null;
    const goal = nodeOf(to);
    if (goal < 0) return null;
    const key = source * N + goal;
    if (cache.has(key)) {
      const hit = cache.get(key);
      network.reason = hit ? '' : 'no path';
      return hit;
    }
    const result = search(source, goal);
    if (cache.size > 2048) cache.clear();
    cache.set(key, result);
    return result;
  };

  const endOf = (runwayId, end) => {
    const runway = data.runways.find(r => r.id === runwayId);
    if (!runway) return null;
    const found = runway.ends.find((e, i) => end === e.designator || end === i);
    return found ? found.designator : null;
  };

  // The exits of a landing on `end` (a designator or 0, 1) of a runway, nearest the threshold first; unusable ones with all.
  network.exitsFor = (runwayId, end, {all = false} = {}) => {
    const designator = endOf(runwayId, end);
    return designator === null ? [] : data.exits.filter(x => x.runway === runwayId && x.end === designator && (all || x.usable));
  };

  // The holding position for a departure from `end`: of those that protect it, the one with the shortest route from the stand,
  // else the nearest the threshold. null (with a reason) when there is none.
  network.holdFor = (runwayId, end, fromStandId) => {
    const designator = endOf(runwayId, end);
    if (designator === null) { network.reason = `unknown runway end ${JSON.stringify(runwayId)} ${JSON.stringify(end)}`; return null; }
    const holds = data.holds.filter(h => h.runway === runwayId && h.end === designator);
    if (!holds.length) { network.reason = `no holding position for runway ${designator} (${runwayId})`; return null; }
    if (fromStandId !== undefined && fromStandId !== null) {
      let pick = null;
      for (const h of holds) {
        const r = network.route({stand: fromStandId}, {hold: h});
        if (!r) continue;
        if (!pick || r.length < pick.length || (r.length === pick.length && (h.distance_m < pick.hold.distance_m || (h.distance_m === pick.hold.distance_m && h.id < pick.hold.id)))) pick = {length: r.length, hold: h};
      }
      if (pick) return pick.hold;
    }
    return holds.reduce((a, b) => (b.distance_m < a.distance_m || (b.distance_m === a.distance_m && b.id < a.id) ? b : a));
  };

  // Push-back of a stand (Synthetic: the map has none): the straight reverse path from the stop point along its lead-in to the taxi
  // line, the nose heading kept, then `headingAfter` toward the first leg of the route to `to`. {points, cum, length, headingStart,
  // headingAfter, node, status, route}. Light aircraft (class A) taxi out under their own power: null with a reason.
  network.pushback = (standId, to) => {
    const stand = standById.get(standId);
    if (!stand) { network.reason = `unknown stand ${JSON.stringify(standId)}`; return null; }
    if (stand.size_class === 'A') { network.reason = 'light aircraft taxi out under their own power'; return null; }
    let lead = -1;
    for (let k = outStart[stand.node]; k < outStart[stand.node + 1]; k++) if (arcKind[outList[k]] === KIND_LEAD_IN) { lead = outList[k]; break; }
    if (lead < 0) { network.reason = `stand ${JSON.stringify(stand.ref)} has no lead-in edge`; return null; }
    const flat = arcDir[lead] === 0 ? shapes[arcEdge[lead]] : reversed(shapes[arcEdge[lead]]);
    const node = arcTo[lead];
    let route = null;
    if (to !== undefined && to !== null) {
      route = network.route({node}, to);
      if (!route) return null;
    }
    const headingAfter = route && route.length > 0 ? chordHeading(route.points, true) : (stand.heading_deg + 180) % 360;
    return {...makePath(flat), length: edges[arcEdge[lead]][4], headingStart: stand.heading_deg, headingAfter: Math.round(headingAfter * 10) / 10,
      node, status: 'Synthetic', route};
  };

  network.poseAt = poseAt;
  return network;
}
