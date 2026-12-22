// Main-thread side of the traffic worker protocol (docs/MUNICIPAL.md, "Traffic worker protocol"). The worker
// publishes packed snapshots of the whole lane network at simulation ticks (traffic-drivers.js pack()), running up
// to a second ahead of the clock; this module keeps the last few of one generation and answers, for any display
// time and on every frame, from the two snapshots around it:
//  - carsAt(t): every car, interpolated between the two snapshots, or extrapolated along its lane for up to
//    `extrapolateSeconds` past the newest one (then held), never an empty street while snapshots exist;
//  - transitPose(id, t): the trip's elapsed delay (and hidden / holding state), interpolated the same way. The
//    position itself comes from the trip's own plan at t - delay (transit-service.js), so a vehicle has one timeline.
// A snapshot of a new generation (the worker re-seeded or restored a checkpoint after a seek) replaces both.
import {sampleLane} from './traffic-network.js';
import {CAR_FIELDS, TRANSIT_FIELDS} from './traffic-drivers.js';

// recycle(buffers): hands the ArrayBuffers of a snapshot that is no longer kept back to the worker for reuse.
export function createTrafficFrames(net, {extrapolateSeconds = .1, catchUp = 1, recycle = null, bubbleTransit = false} = {}) {
  const lanes = [...net.lanes.values()];
  const names = new Map(), numbers = new Map();  // worker id number <-> string id
  const keep = 12;
  let history = [], cur = null, prev = null, revision = 0, received = 0;
  const offsets = (array, stride, length) => {
    const map = new Map();
    for (let k = 0; k < length; k += stride) map.set(array[k], k);
    return map;
  };
  // Within one generation the worker's cars keep their order and new ones are appended with new numbers, so a
  // snapshot's car numbers ascend and the car of the snapshot before is found by merging, without a map per
  // snapshot. A snapshot that does not ascend gets a map when first needed.
  const ascending = (array, length) => {
    for (let k = CAR_FIELDS; k < length; k += CAR_FIELDS) if (array[k] <= array[k - CAR_FIELDS]) return false;
    return true;
  };
  const carMap = frame => frame.carAt ??= offsets(frame.cars, CAR_FIELDS, frame.carsLength);
  function drop(frames) {
    if (!recycle || !frames.length) return;
    const buffers = [];
    for (const f of frames) for (const array of [f.cars, f.transit]) if (array.buffer.byteLength) buffers.push(array.buffer);
    if (buffers.length) recycle(buffers);
  }
  let seekId = 0;
  function receive(message, moving = false) {
    // The worker sends each new name only once, even if its first snapshot
    // was still in flight when the clock jumped forward or backward.
    for (const [n, id] of message.names) { names.set(n, id); numbers.set(id, n); }
    if ((message.seekId ?? 0) !== seekId) { drop([message]); return; }
    const carsLength = message.carsLength ?? message.cars.length, transitLength = message.transitLength ?? message.transit.length;
    const frame = {time: message.time, generation: message.generation, street:message.street, cars: message.cars, transit: message.transit,
      carsLength, transitLength, ascending: ascending(message.cars, carsLength), carAt: null,
      tripAt: offsets(message.transit, TRANSIT_FIELDS, transitLength)};
    const last = history.at(-1);
    // A camera refill republishes the worker's leading tick. Surviving
    // cars keep their ids and timeline. Keep the samples bracketing the
    // moving clock instead of snapping to that future tick. When paused,
    // show the refreshed area immediately. Seeks never set refill.
    if (moving && message.refill && last && last.time === frame.time) {
      drop([history.pop()]);
      if (shownGeneration === last.generation) shownGeneration = frame.generation;
    } else if (last && (last.generation !== frame.generation || frame.time <= last.time)) { drop(history); history = []; }
    history.push(frame);
    // Keep the snapshot just before the shown time (and all after it): dropping by count alone moved the oldest
    // snapshot past the shown time while the worker caught up, and the shown time jumped forward to it.
    while (history.length > 2 && (history.length > keep || (shown !== null && history[1].time <= shown))) drop([history.shift()]);
    revision++;
    if (++received % 64 === 0) prune();
  }
  // Forget the names of vehicles in no kept snapshot (ids are never reused).
  function prune() {
    const present = new Set();
    for (const f of history) {
      for (let k = 0; k < f.carsLength; k += CAR_FIELDS) present.add(f.cars[k]);
      for (const n of f.tripAt.keys()) present.add(n);
    }
    for (const [n, id] of names) {
      if (present.has(n)) continue;
      names.delete(n); numbers.delete(id); carPool.delete(n); tripPool.delete(id);
    }
  }
  // The time shown for clock time t, moved once per frame by advance(t) (traffic-sim.js request). It follows the
  // clock but stays continuous: after a seek or in a new generation it is placed at once; otherwise it advances with
  // the clock (plus up to `catchUp` times the wall time while it is behind) and never more than extrapolateSeconds
  // past the newest snapshot. A late worker makes vehicles slow down for a moment instead of jumping when the late
  // snapshot corrects an extrapolation.
  let shown = null, shownFor = NaN, shownAt = 0, shownGeneration = null;
  function advance(t) {
    if (!history.length) return shown;
    const first = history[0], last = history.at(-1), ceiling = last.time + extrapolateSeconds;
    const now = performance.now();
    // A paused clock (same t) still lets a lagging shown time catch up.
    if (t === shownFor && shown !== null && shown >= Math.min(t, ceiling)) return shown;
    if (shown === null || shownGeneration !== last.generation || t < shown - 1 || t > shown + 30) shown = t;
    else {
      // Behind (startup, after fast playback, or a late worker): close the gap exponentially, about half of it
      // every 1/(2 catchUp) s of wall time, and land exactly on the clock.
      const step = Math.max(0, t - shownFor), behind = t - shown - step;
      shown += step + (behind > 0 ? behind * Math.min(1, 2 * catchUp * (now - shownAt) / 1000) : 0);
      if (t - shown < 1e-3) shown = t;
    }
    shown = Math.max(first.time, Math.min(shown, ceiling));
    shownFor = t; shownAt = now; shownGeneration = last.generation;
    return shown;
  }
  // After a seek the snapshots of the old time are no use: show nothing until the worker's new ones arrive.
  function seek() {
    seekId++;
    drop(history); history = []; cur = prev = null; shown = null; shownFor = NaN; carsRevision = -1; rosterRevision = -1;
    revision++;
  }
  // The shown time for a lookup at t: the shown time for the current clock time, otherwise t clamped to what the
  // snapshots cover (callers may pass the shown time itself). Sets `prev` and `cur` to the snapshots around it
  // (`prev` null: nothing to interpolate from). Never moves the shown time.
  function displayTime(t) {
    if (!history.length) return null;
    const first = history[0], last = history.at(-1);
    const td = t === shownFor && shown !== null ? Math.max(first.time, Math.min(shown, last.time + extrapolateSeconds))
      : Math.max(first.time, Math.min(t, last.time + extrapolateSeconds));
    let i = history.length - 1;
    while (i > 0 && history[i - 1].time >= td) i--;
    cur = history[i];
    prev = i > 0 && td < cur.time ? history[i - 1] : null;
    return td;
  }
  // The time shown for t without moving it (inspection only).
  const peekTime = () => shown;
  const carPool = new Map();
  let carsTime = NaN, carsRevision = -1, carsList = [];
  function carsAt(t) {
    if (!history.length) return [];
    const td = displayTime(t);
    if (td === carsTime && revision === carsRevision) return carsList;
    carsTime = td; carsRevision = revision; carsList = [];
    const a = cur.cars, b = prev?.cars;
    const u = prev && td < cur.time ? (td - prev.time) / (cur.time - prev.time) : null;
    const ahead = td > cur.time ? td - cur.time : 0;
    const merge = u !== null && cur.ascending && prev.ascending, map = u !== null && !merge ? carMap(prev) : null;
    let p = 0;  // merge position in the snapshot before
    for (let k = 0; k < cur.carsLength; k += CAR_FIELDS) {
      const n = a[k];
      let x = a[k + 1], z = a[k + 2], dx = a[k + 3], dz = a[k + 4];
      const speed = a[k + 5], flags = a[k + 6], lane = lanes[a[k + 7]], m = a[k + 8];
      let j;
      if (merge) {
        while (p < prev.carsLength && b[p] < n) p += CAR_FIELDS;
        if (p < prev.carsLength && b[p] === n) j = p;
      } else if (map) j = map.get(n);
      if (j !== undefined) {
        x = b[j + 1] + (x - b[j + 1]) * u; z = b[j + 2] + (z - b[j + 2]) * u;
        const hx = b[j + 3] + (dx - b[j + 3]) * u, hz = b[j + 4] + (dz - b[j + 4]) * u, h = Math.hypot(hx, hz);
        if (h > 1e-6) { dx = hx / h; dz = hz / h; }
      } else if (ahead > 0 && speed > 0 && lane) {
        // Along the lane from where the car is drawn, and straight on past its end (at most speed × 0.1 s): the next
        // lane is not known here, and holding the car at the end made it jump when the next snapshot arrived.
        const travel = speed * ahead, d = Math.min(travel, Math.max(0, lane.length - .001 - m));
        const p0 = sampleLane(lane, m), p1 = sampleLane(lane, m + d), beyond = travel - d;
        x += p1.x - p0.x + p1.dx * beyond; z += p1.z - p0.z + p1.dz * beyond;
        if (!(flags & 2)) { dx = p1.dx; dz = p1.dz; }
      }
      let car = carPool.get(n);
      if (!car) { car = {id: names.get(n) ?? String(n), number: n}; carPool.set(n, car); }
      car.x = x; car.z = z; car.dx = dx; car.dz = dz; car.speed = speed;
      car.braking = Boolean(flags & 1); car.changingLane = Boolean(flags & 2);
      car.indicator = flags & 4 ? 'left' : flags & 8 ? 'right' : null;
      car.lane = lane?.id; car.m = m; car.length = a[k + 9]; car.width = a[k + 10];
      car.deck = lane?.deck ?? lane?.deck_outline_id;
      carsList.push(car);
    }
    return carsList;
  }

  // Elapsed delay and state of a scheduled trip at display time t, or null for a trip the worker does not run.
  const tripPool = new Map();
  function transitPose(id, t) {
    if (!history.length) return null;
    const td = displayTime(t);
    const n = numbers.get(id), k = n === undefined ? undefined : cur.tripAt.get(n);
    if (k === undefined) return null;
    const a = cur.transit, flags = a[k + 8];
    let delay = a[k + 7];
    const j = prev && td < cur.time ? prev.tripAt.get(n) : undefined;
    if (j !== undefined) {
      const u = (td - prev.time) / (cur.time - prev.time), before = prev.transit[j + 7];
      delay = before + (delay - before) * u;
    } else if (td > cur.time && flags & 2) delay += td - cur.time;  // a held vehicle stays where it is
    let pose = tripPool.get(id);
    if (!pose) { pose = {}; tripPool.set(id, pose); }
    pose.elapsedDelay = Math.max(0, delay);
    pose.hidden = Boolean(flags & 1);
    pose.holding = Boolean(flags & 2);
    // Standing only while held in both snapshots around the shown time: a vehicle released in between is moving.
    const heldBefore = j === undefined || Boolean(prev.transit[j + 8] & 2);
    if (pose.holding && heldBefore) { pose.speed = 0; pose.braking = true; } else { delete pose.speed; delete pose.braking; }
    if (bubbleTransit) {
      const current = a[k + 4];
      const u = j === undefined ? 1 : (td - prev.time) / (cur.time - prev.time);
      // A between-trip drive has its own metre origin. Interpolate the
      // physical pose too so its position survives a queue at the terminal.
      const xy=pose.xy??=[0,0,0];
      for(let i=0;i<3;i++){
        const end=a[k+1+i], start=j===undefined?end:prev.transit[j+1+i];
        const d=end-start;
        xy[i]=start+(i===2?Math.atan2(Math.sin(d),Math.cos(d)):d)*u;
      }
      pose.meter = j === undefined ? current : prev.transit[j + 4] + (current - prev.transit[j + 4]) * u;
      pose.speed = j === undefined ? a[k + 6] : prev.transit[j + 6] + (a[k + 6] - prev.transit[j + 6]) * u;
    }
    return pose;
  }
  // All trips the worker runs, as {time, poses} at display time t (transitRosterWithTraffic finds late trips here).
  let rosterTime = NaN, rosterRevision = -1, roster = {time: null, poses: new Map()};
  function transitFrame(t) {
    if (!history.length) return null;
    const td = displayTime(t);
    if (td === rosterTime && revision === rosterRevision) return roster;
    rosterTime = td; rosterRevision = revision;
    const poses = new Map();
    for (let k = 0; k < cur.transitLength; k += TRANSIT_FIELDS) {
      const id = names.get(cur.transit[k]);
      if (id !== undefined) poses.set(id, transitPose(id, td));
    }
    roster = {time: td, poses};
    return roster;
  }
  // For checks: which kept snapshots hold a vehicle, under which number.
  function inspect(id) {
    const n = numbers.get(id);
    return {number: n, snapshots: history.map(f => [f.time, f.generation, f.tripAt.has(n) || carMap(f).has(n)])};
  }
  // Signal phases are discrete. Never show the following tick's green early.
  function street(t){
    if(displayTime(t)===null)return null;
    return (prev??cur).street;
  }
  return {receive, advance, seek, displayTime, street, peekTime, carsAt, transitPose, transitFrame, inspect,
    get seekId() { return seekId; },
    get ready() { return history.length > 0; }, get revision() { return revision; }, get time() { return history.at(-1)?.time; },
    get generation() { return history.at(-1)?.generation; }};
}
