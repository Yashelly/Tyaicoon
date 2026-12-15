// Private trip planning for the optional lane simulation. The timetable supplies
// arrival/departure times. These distances and clearance times are estimates,
// not mapped access restrictions. A driver already on a link may finish it.
export function terminalWindows(data, layovers, paths) {
  const windows = new Map(), inbound = new Map(), outbound = new Map();
  function approach(trip, arrival) {
    const pattern = data.patterns[trip[4]], cache = arrival ? inbound : outbound;
    if (cache.has(pattern)) return cache.get(pattern);
    const lanes = new Set();
    cache.set(pattern, lanes);
    const stop = pattern.matches.at(arrival ? -1 : 0)?.[0];
    const shape = data.shapes[pattern.shape];
    if (!Number.isFinite(stop) || !shape?.length) return lanes;
    const path = paths.pathFor(String(pattern.shape), shape);
    if (!path) return lanes;
    // Allow room for the line of buses upstream. Close to the platform a
    // turning bus or its articulated rear can also occupy the adjacent lane.
    const from = arrival ? stop : Math.max(0, stop - 180);
    const to = arrival ? Math.max(0, stop - 240) : Math.min(stop + 45, shape.at(-1)[2]);
    for (let m = from; arrival ? m >= to : m <= to; m += arrival ? -5 : 5) {
      const lane = path.pathAt(m).lane;
      if (!lane) continue;
      lanes.add(lane);
      if (Math.abs(m - stop) <= 55) for (const other of lane.siblings) lanes.add(other);
    }
    return lanes;
  }
  function book(lanes, start, end) {
    for (const lane of lanes) {
      if (!windows.has(lane)) windows.set(lane, []);
      windows.get(lane).push([start, end]);
    }
  }
  for (const {from, to, start, end} of layovers) {
    if (end - start < 60) continue;
    book(approach(from, true), start - 90, end);
    book(approach(to, false), end - 90, end + 30);
  }
  // Many routes share a stand. Store just the transitions between open and
  // reserved so a seek needs no earlier driver state.
  for (const [lane, spans] of windows) {
    const edges = [];
    for (const [a, b] of spans.sort((a, b) => a[0] - b[0])) {
      if (!edges.length || a > edges.at(-1)) edges.push(a, b);
      else edges[edges.length - 1] = Math.max(edges.at(-1), b);
    }
    windows.set(lane, edges);
  }
  return windows;
}

export function terminalRouting(windows) {
  let previous, since = Infinity, until = -Infinity;
  const reserved = new Set();
  function update(lanes, time) {
    if (lanes === previous && time >= since && time < until) return false;
    const hadQueue = reserved.size > 0;
    previous = lanes;
    since = time;
    until = Infinity;
    reserved.clear();
    for (const [lane, edges] of windows) {
      if (!lanes.has(lane)) continue;
      const i = edges.findIndex(t => t > time);
      if (i < 0) continue;
      until = Math.min(until, edges[i]);
      if (i % 2) reserved.add(lane);
    }
    // A forced continuation is part of the same queue. Stop at a choice
    // of public streets. A driveway is not an alternative through route.
    for (const lane of reserved) for (const prev of lane.incoming) {
      if (!lanes.has(prev) || reserved.has(prev) || prev.accessOnly) continue;
      if (!prev.next.some(({lane: next}) =>
          next.privateTraffic && !next.accessOnly && !reserved.has(next))) reserved.add(prev);
    }
    return hadQueue || reserved.size > 0;
  }
  return {reserved, update};
}
