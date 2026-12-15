// Coordinates stay in WGS84. Local metre distances use the latitude of each segment.
export function metres(a, b) {
  const scale = 111320 * Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  return Math.hypot((a[0] - b[0]) * scale, (a[1] - b[1]) * 111132);
}

class MinQueue {
  items = [];
  push(item) {
    let i = this.items.length;
    this.items.push(item);
    while (i) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].priority <= item.priority) break;
      this.items[i] = this.items[parent];
      i = parent;
    }
    this.items[i] = item;
  }
  pop() {
    const first = this.items[0],
      last = this.items.pop();
    if (!this.items.length) return first;
    let i = 0;
    while (2 * i + 1 < this.items.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.items.length && this.items[child + 1].priority < this.items[child].priority)
        child++;
      if (this.items[child].priority >= last.priority) break;
      this.items[i] = this.items[child];
      i = child;
    }
    this.items[i] = last;
    return first;
  }
}

export function network(data) {
  const points = new Map(data.vertices),
    adjacency = new Map(),
    barriers = new Map(data.barriers);
  const rules = new Map(),
    prefixWays = new Set();
  let maxHistory = 1;
  for (const rule of data.turns) {
    const prefix = rule.ways.slice(0, -1);
    const key = prefix.at(-1);
    if (!rules.has(key)) rules.set(key, []);
    rules.get(key).push(rule);
    for (const way of prefix) prefixWays.add(way);
    maxHistory = Math.max(maxHistory, prefix.length);
  }
  const cells = new Map();
  const cell = ([x, y]) => [Math.floor(x / 0.002), Math.floor(y / 0.001)];
  for (const [way, forward, backward, refs] of data.ways) {
    for (let i = 1; i < refs.length; i++) {
      const a = refs[i - 1],
        b = refs[i];
      if (a === b || !(forward | backward)) continue;
      const start = points.get(a),
        end = points.get(b),
        length = metres(start, end);
      if (!length) continue;
      const segment = {a, b, way, forward, backward, length};
      const [x0, y0] = cell(start),
        [x1, y1] = cell(end);
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
          const key = x + ',' + y;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(segment);
        }
      }
      for (const [from, to, mask] of [
        [a, b, forward],
        [b, a, backward],
      ]) {
        if (!adjacency.has(from)) adjacency.set(from, []);
        if (mask) adjacency.get(from).push({to, way, mask, length});
      }
    }
  }
  function snap(xy, mode, wayId) {
    const [cx, cy] = cell(xy),
      scale = Math.cos((xy[1] * Math.PI) / 180);
    let distance = 55,
      best = null;
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (const s of cells.get(x + ',' + y) ?? []) {
          if (!((s.forward | s.backward) & mode) || (wayId && s.way !== wayId)) continue;
          const a = points.get(s.a),
            b = points.get(s.b);
          const dx = (b[0] - a[0]) * scale,
            dy = b[1] - a[1];
          const t = Math.max(
            0,
            Math.min(1, ((xy[0] - a[0]) * scale * dx + (xy[1] - a[1]) * dy) / (dx * dx + dy * dy)),
          );
          const p = [a[0] + t * (b[0] - a[0]), a[1] + t * dy];
          const d = metres(xy, p);
          if (d < distance) {
            distance = d;
            best = {segment: s, t, p};
          }
        }
      }
    return best;
  }
  function legal(state, edge, mode) {
    const applicable = rules.get(state.history.at(-1));
    if (!applicable) return true;
    const only = new Map();
    for (const rule of applicable) {
      if (!(rule.modes & mode) || (rule.via != null && rule.via !== state.node)) continue;
      const prefix = rule.ways.slice(0, -1);
      if (prefix.some((w, i) => w !== state.history.at(i - prefix.length))) continue;
      if (rule.via == null && edge.way === prefix.at(-1)) continue;
      let match = edge.way === rule.ways.at(-1);
      if (match && rule.ways[0] === edge.way && rule.rule.endsWith('u_turn'))
        match = state.previous === edge.to;
      if (match && rule.ways[0] === edge.way && rule.rule.endsWith('straight_on'))
        match = state.previous !== edge.to;
      if (rule.rule.startsWith('no_') && match) return false;
      if (rule.rule.startsWith('only_')) only.set(rule.id, only.get(rule.id) || match);
    }
    return [...only.values()].every(Boolean);
  }
  function route(from, to, mode, sourceWay, targetWay) {
    const start = snap(from, mode, sourceWay),
      end = snap(to, mode, targetWay);
    if (!start || !end) throw Error('No accessible street within 55 m of an endpoint.');
    const extra = new Map(),
      localPoints = new Map();
    const position = (id) => localPoints.get(id) ?? points.get(id);
    const grouped = new Map();
    function endpoint(snap, label) {
      const s = snap.segment;
      if (snap.t < 1e-8) return s.a;
      if (snap.t > 1 - 1e-8) return s.b;
      localPoints.set(label, snap.p);
      if (!grouped.has(s))
        grouped.set(s, [
          [0, s.a],
          [1, s.b],
        ]);
      grouped.get(s).push([snap.t, label]);
      return label;
    }
    const origin = endpoint(start, 'origin'),
      goal = endpoint(end, 'goal');
    if (!((barriers.get(origin) ?? 7) & mode)) throw Error('Origin is restricted for this travel mode.');
    for (const [s, entries] of grouped) {
      entries.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < entries.length; i++) {
        const [t0, a] = entries[i - 1],
          [t1, b] = entries[i];
        for (const [u, v, mask] of [
          [a, b, s.forward],
          [b, a, s.backward],
        ]) {
          if (!extra.has(u)) extra.set(u, []);
          extra.get(u).push({to: v, way: s.way, mask, length: (t1 - t0) * s.length});
        }
      }
    }
    const heap = new MinQueue(),
      best = new Map();
    heap.push({node: origin, history: [], distance: 0, priority: 0, key: '', parent: null});
    while (heap.items.length) {
      const state = heap.pop();
      if (state.distance > (best.get(state.key) ?? Infinity)) continue;
      if (state.node === goal) {
        const path = [];
        for (let p = state; p; p = p.parent) path.push(position(p.node));
        return {
          coordinates: path.reverse(),
          distance: state.distance,
          origin,
          goal,
          offsets: [metres(from, position(origin)), metres(to, position(goal))],
        };
      }
      for (const edge of [...(adjacency.get(state.node) ?? []), ...(extra.get(state.node) ?? [])]) {
        if (!(edge.mask & mode) || !((barriers.get(edge.to) ?? 7) & mode) || !legal(state, edge, mode))
          continue;
        const history = !prefixWays.has(edge.way)
          ? []
          : state.history.at(-1) === edge.way
            ? state.history
            : [...state.history, edge.way].slice(-maxHistory);
        const key = edge.to + '/' + history.join(',') + '/' + (rules.has(edge.way) ? state.node : '');
        const distance = state.distance + edge.length;
        if (distance >= (best.get(key) ?? Infinity)) continue;
        best.set(key, distance);
        heap.push({
          node: edge.to,
          previous: state.node,
          history,
          distance,
          key,
          parent: state,
          priority: distance + metres(position(edge.to), position(goal)) * 0.99,
        });
      }
    }
    throw Error('No connected route for this travel mode.');
  }
  return {route};
}

// Binary adjacency layout (harness/routing_binary.py, docs/MUNICIPAL.md): typed-array views over the
// file without copying; segment lengths are computed once with the same metres() as the JSON reader. The
// search below is the JSON reader's route() over indices, with the same edge, cell and heap order, so both
// return identical routes. Nodes N and N + 1 are the snapped origin and goal.
export function readGraphBinary(buffer) {
  const magic = new Uint8Array(buffer, 0, 4);
  if (String.fromCharCode(...magic) !== 'VTRG') throw Error('Not a routing graph.');
  const [version, headerLength] = new Uint32Array(buffer, 4, 2);
  if (version !== 1) throw Error('Unsupported routing graph version ' + version + '.');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, headerLength)));
  const base = Math.ceil((12 + headerLength) / 8) * 8;
  const types = {f64: Float64Array, u32: Uint32Array, i32: Int32Array, u8: Uint8Array};
  const view = {};
  for (const [name, [offset, count, type]] of Object.entries(header.sections))
    view[name] = new types[type](buffer, base + offset, count);
  return {header, view};
}

export function binaryNetwork(buffer) {
  const {header, view} = readGraphBinary(buffer);
  const {node_id: nodeId, barrier, seg_a: segA, seg_b: segB, seg_way: segWayIndex, way_id: wayId,
    seg_forward: segForward, seg_backward: segBackward, edge_offset: edgeOffset, edge_ref: edgeRef,
    cell_x: cellX, cell_y: cellY, cell_offset: cellOffset, cell_segment: cellSegment} = view;
  const scale = header.coordinate_scale;
  const raw = view.node_xy;
  const N = header.nodes, S = header.segments;
  const lon = i => scale ? raw[2 * i] / scale : raw[2 * i];
  const lat = i => scale ? raw[2 * i + 1] / scale : raw[2 * i + 1];
  const pointOf = i => [lon(i), lat(i)];
  const segLength = new Float64Array(S);
  for (let s = 0; s < S; s++) segLength[s] = metres(pointOf(segA[s]), pointOf(segB[s]));
  const segWay = s => wayId[segWayIndex[s]];
  const rules = new Map(),
    prefixWays = new Set();
  let maxHistory = 1;
  for (const rule of header.turns) {
    const prefix = rule.ways.slice(0, -1);
    const key = prefix.at(-1);
    if (!rules.has(key)) rules.set(key, []);
    rules.get(key).push(rule);
    for (const way of prefix) prefixWays.add(way);
    maxHistory = Math.max(maxHistory, prefix.length);
  }
  const [cellW, cellH] = header.cell;
  // Cells are sorted by (x, y): binary search.
  function cellRange(x, y) {
    let lo = 0,
      hi = cellX.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = cellX[mid] - x || cellY[mid] - y;
      if (c === 0) return [cellOffset[mid], cellOffset[mid + 1]];
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }
  function snap(xy, mode, wayIdWanted) {
    const cx = Math.floor(xy[0] / cellW),
      cy = Math.floor(xy[1] / cellH),
      cosine = Math.cos((xy[1] * Math.PI) / 180);
    let distance = 55,
      best = null;
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++) {
        const range = cellRange(x, y);
        if (!range) continue;
        for (let k = range[0]; k < range[1]; k++) {
          const s = cellSegment[k];
          if (!((segForward[s] | segBackward[s]) & mode) || (wayIdWanted && segWay(s) !== wayIdWanted)) continue;
          const a = pointOf(segA[s]),
            b = pointOf(segB[s]);
          const dx = (b[0] - a[0]) * cosine,
            dy = b[1] - a[1];
          const t = Math.max(
            0,
            Math.min(1, ((xy[0] - a[0]) * cosine * dx + (xy[1] - a[1]) * dy) / (dx * dx + dy * dy)),
          );
          const p = [a[0] + t * (b[0] - a[0]), a[1] + t * dy];
          const d = metres(xy, p);
          if (d < distance) {
            distance = d;
            best = {segment: s, t, p};
          }
        }
      }
    return best;
  }
  const label = i => (i === N ? 'origin' : i === N + 1 ? 'goal' : nodeId[i]);
  function legal(state, edge, mode) {
    const applicable = rules.get(state.history.at(-1));
    if (!applicable) return true;
    const only = new Map();
    for (const rule of applicable) {
      if (!(rule.modes & mode) || (rule.via != null && rule.via !== label(state.node))) continue;
      const prefix = rule.ways.slice(0, -1);
      if (prefix.some((w, i) => w !== state.history.at(i - prefix.length))) continue;
      if (rule.via == null && edge.way === prefix.at(-1)) continue;
      let match = edge.way === rule.ways.at(-1);
      if (match && rule.ways[0] === edge.way && rule.rule.endsWith('u_turn'))
        match = state.previous === edge.to;
      if (match && rule.ways[0] === edge.way && rule.rule.endsWith('straight_on'))
        match = state.previous !== edge.to;
      if (rule.rule.startsWith('no_') && match) return false;
      if (rule.rule.startsWith('only_')) only.set(rule.id, only.get(rule.id) || match);
    }
    return [...only.values()].every(Boolean);
  }
  const allowed = i => (i < N ? barrier[i] : 7);
  function route(from, to, mode, sourceWay, targetWay) {
    const start = snap(from, mode, sourceWay),
      end = snap(to, mode, targetWay);
    if (!start || !end) throw Error('No accessible street within 55 m of an endpoint.');
    const extra = new Map(),
      localPoints = new Map();
    const position = (i) => localPoints.get(i) ?? pointOf(i);
    const grouped = new Map();
    function endpoint(snapped, virtual) {
      const s = snapped.segment;
      if (snapped.t < 1e-8) return segA[s];
      if (snapped.t > 1 - 1e-8) return segB[s];
      localPoints.set(virtual, snapped.p);
      if (!grouped.has(s))
        grouped.set(s, [
          [0, segA[s]],
          [1, segB[s]],
        ]);
      grouped.get(s).push([snapped.t, virtual]);
      return virtual;
    }
    const origin = endpoint(start, N),
      goal = endpoint(end, N + 1);
    if (!(allowed(origin) & mode)) throw Error('Origin is restricted for this travel mode.');
    for (const [s, entries] of grouped) {
      entries.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < entries.length; i++) {
        const [t0, a] = entries[i - 1],
          [t1, b] = entries[i];
        for (const [u, v, mask] of [
          [a, b, segForward[s]],
          [b, a, segBackward[s]],
        ]) {
          if (!extra.has(u)) extra.set(u, []);
          extra.get(u).push({to: v, way: segWay(s), mask, length: (t1 - t0) * segLength[s]});
        }
      }
    }
    const edgesOf = (node) => {
      const list = [];
      if (node < N) {
        for (let k = edgeOffset[node]; k < edgeOffset[node + 1]; k++) {
          const ref = edgeRef[k],
            s = ref >> 1,
            back = ref & 1;
          list.push({to: back ? segA[s] : segB[s], way: segWay(s), mask: back ? segBackward[s] : segForward[s], length: segLength[s]});
        }
      }
      for (const edge of extra.get(node) ?? []) list.push(edge);
      return list;
    };
    const heap = new MinQueue(),
      best = new Map();
    heap.push({node: origin, history: [], distance: 0, priority: 0, key: '', parent: null});
    const goalPoint = position(goal);
    while (heap.items.length) {
      const state = heap.pop();
      if (state.distance > (best.get(state.key) ?? Infinity)) continue;
      if (state.node === goal) {
        const path = [];
        for (let p = state; p; p = p.parent) path.push(position(p.node));
        return {
          coordinates: path.reverse(),
          distance: state.distance,
          origin: label(origin),
          goal: label(goal),
          offsets: [metres(from, position(origin)), metres(to, position(goal))],
        };
      }
      for (const edge of edgesOf(state.node)) {
        if (!(edge.mask & mode) || !(allowed(edge.to) & mode) || !legal(state, edge, mode)) continue;
        const history = !prefixWays.has(edge.way)
          ? []
          : state.history.at(-1) === edge.way
            ? state.history
            : [...state.history, edge.way].slice(-maxHistory);
        const key = edge.to + '/' + history.join(',') + '/' + (rules.has(edge.way) ? state.node : '');
        const distance = state.distance + edge.length;
        if (distance >= (best.get(key) ?? Infinity)) continue;
        best.set(key, distance);
        heap.push({
          node: edge.to,
          previous: state.node,
          history,
          distance,
          key,
          parent: state,
          priority: distance + metres(position(edge.to), goalPoint) * 0.99,
        });
      }
    }
    throw Error('No connected route for this travel mode.');
  }
  return {route, nodes: N, segments: S};
}
