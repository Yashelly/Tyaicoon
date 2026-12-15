// Signal priority for transit in the bubble (carBubble + transitFollow + bubblePriority, traffic/knot-corrections; a
// count, not yet a game feature). The timetable vehicle's path is known, so at a signalled junction the phase that
// serves its approach is called before it arrives: from its arrival minus the time the queue standing on its lane
// needs to discharge (at most `cap` seconds), until it has cleared the stop line. Conflicting approaches of that
// controller are red meanwhile. One call per controller at a time, first come first served.
// install(net) wraps net.lamp; the drawn signal heads (signalHeadAspect) do not see the calls yet.
import {pointAlong} from './transit-service.js';

export function createTransitPriority(net, {cap = 30, horizonSeconds = 45, stepMetres = 5, dischargePerCar = 2, startLoss = 3} = {}) {
  const base = net.lamp, windows = new Map(), stats = {calls: 0, lost: new Map(), elapsed: 0, active: 0};
  const seen = new Set();
  function lamp(lane, time) {
    const aspect = base(lane, time);
    const signal = lane?.signal; if (!signal) return aspect;
    const w = windows.get(signal.id);
    if (!w || time < w.start || time > w.end) return aspect;
    if (aspect == null) return aspect;                       // off or flashing
    const served = lane.signalRoots ? lane.signalRoots.has(w.approach) : lane.approach?.id === w.approach;
    return served ? 'green' : 'red';
  }
  // Per step: calls from the moving transit vehicles' paths (states from transit-follow-traffic.js), queues from rows.
  function update(t, states, rows, step) {
    for (const [id, w] of windows) if (w.end < t) windows.delete(id);
    for (const [busId, s] of states) {
      const st = s.st, speed = st?.speed ?? 0;
      if (!st || speed < .5 || st.layover === 'slot') continue;
      let previous = null, crossing = null;
      for (let d = 0; d <= Math.min(400, speed * horizonSeconds); d += stepMetres) {
        const xy = pointAlong(st.shape, st.meter + d, st.offset ?? 0), hit = net.snap(xy, xy[2], 3);
        const lane = hit?.lane ?? null;
        if (previous && lane !== previous && previous.signal && previous.approach) { crossing = {lane: previous, d}; break; }
        if (lane) previous = lane;
      }
      if (!crossing) continue;
      const {lane, d} = crossing, signal = lane.signal, key = busId + '/' + signal.id;
      const arrival = t + d / speed, queue = (rows.get(lane.id) ?? []).filter(r => r.history && r.speed < .5).length;
      const start = arrival - Math.min(cap, startLoss + dischargePerCar * queue), end = arrival + (s.spec?.length ?? 12) / speed + 3;
      const w = windows.get(signal.id);
      if (w && w.approach !== lane.approach.id && w.end >= start) continue;   // another call holds this controller
      if (!seen.has(key)) { seen.add(key); stats.calls++; }
      windows.set(signal.id, {approach: lane.approach.id, start: Math.min(w?.approach === lane.approach.id ? w.start : start, start), end: Math.max(w?.end ?? end, end), signal});
    }
    // Green the conflicting approaches lose: seconds per controller where an approach's own plan shows green and the
    // call shows red.
    stats.elapsed += step;
    for (const w of windows.values()) {
      if (t < w.start || t > w.end) continue;
      stats.active += step;
      for (const a of w.signal.approaches ?? []) {
        if (a.id === w.approach || !a.lanes?.length) continue;
        if (base(a.lanes[0], t) === 'green') stats.lost.set(w.signal.id, (stats.lost.get(w.signal.id) ?? 0) + step);
      }
    }
  }
  function report(minutes = Math.max(1e-6, stats.elapsed / 60)) {
    const worst = [...stats.lost].sort((a, b) => b[1] - a[1])[0];
    return {callsPerMin: +(stats.calls / minutes).toFixed(1), lostGreenSPerMin: +([...stats.lost.values()].reduce((a, b) => a + b, 0) / minutes).toFixed(1),
      worstController: worst ? {id: String(worst[0]).slice(0, 40), lostShare: +(worst[1] / stats.elapsed).toFixed(2)} : null};
  }
  return {lamp, update, report, install() { net.lamp = lamp; }, windows};
}
