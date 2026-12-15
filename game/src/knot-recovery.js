// knotRecovery (traffic/knot-corrections, R; design in the branch report): bounded recovery of a bus-car knot without
// any real overlap. A pair is in a knot when the transit vehicle's own step is failed by the car's body and the car's
// own limiter is that vehicle, both stood. After RECOVERY_TRIGGER_S of that mutual hold the pair is recovered in
// phases: the transit vehicle may move with the padding toward the car released (real overlap still forbidden); then
// the car; then the car reverses at most REVERSE_MAX_M and waits until the vehicle has moved on. A pair is held off
// for HOLDOFF_S after a recovery and recovered at most CAP times in CAP_WINDOW_S. This module is the state machine
// only; traffic-drivers.js measures and moves.

export const RECOVERY_TRIGGER_S = 45;
export const PHASE_S = 15;
export const RELEASE_MAX_S = 60;
export const HOLDOFF_S = 120;
export const CAP = 3;
export const CAP_WINDOW_S = 600;
export const REVERSE_MAX_M = 1;
export const REVERSE_STEP_M = .25;
export const HOLD_AFTER_REVERSE_S = 60;
export const MOVED_M = .5;
export const SEPARATION_M = 2;

export function createKnotRecovery() {
  const since = new Map(), active = new Map(), history = new Map();
  const stats = {triggered: 0, releasedBy: {transit: 0, car: 0}, reverses: 0, reverseMetres: 0, unresolved: 0, capped: 0,
    longestHoldS: 0, ended: {separated: 0, timeout: 0, reversed: 0, gone: 0}};
  const end = (key, t, outcome) => {
    active.delete(key);
    const list = (history.get(key) ?? []).filter(x => x > t - CAP_WINDOW_S);
    list.push(t); history.set(key, list);
    stats.ended[outcome] = (stats.ended[outcome] ?? 0) + 1;
  };
  return {
    stats,
    active,
    // mutual: Map key -> {bus, car} of the pairs in mutual hold this step (both stood).
    observe(t, mutual) {
      for (const key of [...since.keys()]) if (!mutual.has(key)) since.delete(key);
      for (const [key, pair] of mutual) {
        const from = since.get(key) ?? t;
        since.set(key, from);
        if (active.has(key) || t - from < RECOVERY_TRIGGER_S) continue;
        const past = (history.get(key) ?? []).filter(x => x > t - CAP_WINDOW_S);
        if (past.length && t - past.at(-1) < HOLDOFF_S) continue;
        if (past.length >= CAP) { if (!history.get(key).capped) { history.get(key).capped = true; stats.capped++; } continue; }
        active.set(key, {...pair, key, phase: 'transit', start: t, phaseStart: t, heldS: t - from, reverseLeft: 0, reversed: 0});
        stats.triggered++; stats.longestHoldS = Math.max(stats.longestHoldS, t - from);
      }
    },
    // The partner whose padding a transit vehicle may ignore this step.
    transitRelease() {
      const out = new Map();
      for (const r of active.values()) if (r.phase === 'transit') out.set(r.bus, r.car);
      return out;
    },
    forCar(carId) {
      for (const r of active.values()) if (r.car === carId) return r;
      return null;
    },
    // Advance one recovery after the step. m: {gone, separated, transitMoved, carMoved, reverseStuck, partnerMovedLength}.
    advance(key, t, m) {
      const r = active.get(key);
      if (!r) return;
      if (m.gone) return end(key, t, 'gone');
      if (r.phase === 'transit' || r.phase === 'car') {
        if (m.separated) { stats.releasedBy[r.phase]++; return end(key, t, 'separated'); }
        const moved = r.phase === 'transit' ? m.transitMoved : m.carMoved;
        if (t - r.start >= RELEASE_MAX_S && (moved || r.moved)) { stats.unresolved++; return end(key, t, 'timeout'); }
        if (moved) { r.moved = true; return; }
        if (t - r.phaseStart >= PHASE_S) {
          if (r.phase === 'transit') { r.phase = 'car'; r.phaseStart = t; r.moved = false; }
          else { r.phase = 'reverse'; r.phaseStart = t; r.reverseLeft = REVERSE_MAX_M; }
        }
        return;
      }
      if (r.phase === 'reverse') {
        if (m.separated || r.reverseLeft <= 1e-9 || m.reverseStuck) {
          if (r.reversed > 0) { stats.reverses++; stats.reverseMetres += r.reversed; r.phase = 'hold'; r.phaseStart = t; }
          else { stats.unresolved++; end(key, t, 'timeout'); }
        }
        return;
      }
      if (r.phase === 'hold' && (m.partnerMovedLength || t - r.phaseStart >= HOLD_AFTER_REVERSE_S)) end(key, t, 'reversed');
    },
  };
}
