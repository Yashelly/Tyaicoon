import {packFollowPair, unpackFollowPair} from './transit-follow-snapshot.js';

// The lane solver follows only the trips in its area, including any delays
// caused by cars. The timetable display follows every trip independently.
// They can share lane geometry, but must never share mutable queue state.
export function serveFollowPairs(port, follow, index) {
  function close() {
    port.onmessage = null;
    port.close();
  }
  port.onmessage = ({data}) => {
    if (data === null) return close();
    try {
      port.postMessage(packFollowPair(follow.preparePair(data), index));
    } catch (error) {
      port.postMessage({error: String(error)});
      close();
    }
  };
  return close;
}

// One request in flight and at most one prepared second beyond the
// displayed pair. Camera moves never send the timetable or request a tick.
export function followStream(port, index, speed, {lanes, timeout = 10000} = {}) {
  let current, upcoming, pending, sent, waiting, closed = false;
  let warmTrips, cursor = 0;
  // The local replay used to prime these caches as a side effect. Avoid
  // compiling all active lane sequences in the first visible frame.
  function warmRoutes(k) {
    if (!lanes || current) return;
    const deadline = performance.now() + 2;
    warmTrips ??= index.active(k);
    while (cursor < warmTrips.length && performance.now() < deadline) {
      const trip = warmTrips[cursor++];
      const state = index.state(trip, k);
      if (state?.shape?.length) lanes.pathFor(String(index.data.patterns[trip[4]].shape), state.shape);
    }
  }
  const stats = {received: 0, discarded: 0, waits: 0, fallback: null};
  function close(reason) {
    if (closed) return;
    closed = true;
    stats.fallback = reason;
    port.onmessage = port.onmessageerror = port.onerror = null;
    current = upcoming = warmTrips = null;
    if (port.terminate) { port.terminate(); return; }
    port.postMessage(null);
    port.close();
  }
  port.onmessageerror = () => close('message error');
  port.onerror = () => close('worker failure');
  port.onmessage = ({data}) => {
    if (closed) return;
    if (pending === undefined || data?.error || data?.a?.t !== pending || data?.b?.t !== pending + 1) {
      return close(data?.error ?? 'invalid timetable response');
    }
    try {
      upcoming = unpackFollowPair(data, index);
      stats.received++;
      pending = undefined;
    } catch (error) {
      close(String(error));
    }
  };
  function request(k) {
    if (pending !== undefined) return;
    pending = k;
    sent = performance.now();
    port.postMessage(k);
  }
  function read(k) {
    if (closed) return;
    if (speed() > 1) return close('accelerated playback');
    const now = performance.now();
    if (pending !== undefined && now - sent >= timeout) return close('timeout');
    if (upcoming && upcoming.a.t === k) {
      current = upcoming;
      upcoming = warmTrips = null;
    }
    if (upcoming && (current?.a.t !== k || upcoming.a.t !== k + 1)) {
      stats.discarded++;
      upcoming = null;
    }
    if (!current || current.a.t !== k) {
      // Repeated late answers must not keep both fleets waiting forever.
      waiting ??= now;
      if (now - waiting >= timeout) return close('timeout');
      request(k);
      warmRoutes(k);
      stats.waits++;
      return null;
    }
    waiting = undefined;
    if (speed() > 0 && !upcoming) request(k + 1);
    return current;
  }
  return {read, close, stats};
}
